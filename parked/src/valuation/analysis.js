// Valuation workspace: dataset → history → assumptions (with provenance) → DCF, reverse DCF, sensitivities, peers,
// acquisition pitch and earnings quality. Pure: the same function runs on the server and in tests.
import { buildDataset, owcAt, totalDebtAt, CONCEPTS } from './dataset.js';
import { runDcf, reverseDcf, sensitivities, grid, waccFrom, weeklyBeta, LABELS, SENSITIVITY } from './model.js';
import { earningsQuality } from './earningsQuality.js';
import { walkAway } from './acquisition.js';

const SEPARATE = new Set(['bank', 'reit', 'insurer']);
/** SEC entity names are often upper-case with state suffixes ("NORTHROP GRUMMAN CORP /DE/"); make them readable. */
export function displayName(n) {
  let s = String(n || '').replace(/\s*\/[A-Z]{2}\/?\s*$/, '').trim();
  if (s === s.toUpperCase()) s = s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
  return s.replace(/,?\s+(Inc\.?|Corp\.?|Corporation|Co\.?|Llc|Ltd\.?)$/i, '').replace(/^Aerovironment\b/, 'AeroVironment').trim();
}
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const median = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };

/** Highest-ranked qualifying Dividends company that is an operating company with three fiscal years of data. */
export function selectSubject(state, snaps, cfg) {
  const div = state?.rankings?.dividend;
  if (!div?.table) return { ticker: null, reason: 'No Dividends ranking yet.' };
  const skipped = [];
  for (const r of div.table.filter((x) => x.qualifies).sort((a, b) => a.rank - b.rank)) {
    const s = snaps?.[r.ticker];
    if (SEPARATE.has(s?.type)) { skipped.push(`${r.ticker}: ${s.type}s need different valuation methods`); continue; }
    const years = (s?.financials?.annual || []).filter((a) => a.revenue != null).length;
    if (years < 3) { skipped.push(`${r.ticker}: fewer than three fiscal years of SEC statements`); continue; }
    return { ticker: r.ticker, name: r.name, ranking: { category: 'Dividends', rank: r.rank, score: r.score, date: div.marketDate || div.asOf, of: div.table.length },
      configured: !!cfg?.valuation?.subjects?.[r.ticker], skipped,
      rule: 'Highest-ranked qualifying company in the Dividends view; banks, insurers and REITs excluded; needs three fiscal years of SEC financial statements.' };
  }
  return { ticker: null, reason: 'No qualifying operating company with three fiscal years of data.', skipped };
}

/** Rebuild a company's dataset from the bundle and attach the document verification of every figure. */
function companyDataset(c, asOf) {
  const subs = { filings: { recent: null } };
  const ds = buildDataset(c.cf, subs, { cik: c.cik, company: c.name, ticker: c.ticker, asOf });
  // filing index saved in the bundle (already indexed)
  ds.filings = c.subs?.filings || {};
  for (const i of ds.inputs) {
    if (i.status !== 'ok') continue;
    const f = ds.filings[i.source.accn];
    if (f) { i.source.url = f.url; i.source.title = f.title; i.source.indexUrl = f.indexUrl; }
    const v = c.verification?.[`${i.source.accn}|${i.concept}|${i.period.start || ''}|${i.period.end}`];
    i.verification = v || { status: c.docs?.[i.source.accn]?.status && c.docs[i.source.accn].status !== 'ok' ? 'document-unavailable' : 'not-checked' };
  }
  for (const part of Object.values(ds.ttm?.parts || {})) {
    const comps = ds.inputs.filter((i) => i.status === 'ok' && i.key === part.baseKey && ((i.period.type === 'FY' && i.period.end === ds.calendar.lastFyEnd) || i.period.type === 'YTD'));
    part.verification = { status: comps.length && comps.every((x) => x.verification.status === 'verified') ? 'components-verified' : 'components-partly-verified' };
  }
  return ds;
}

const val = (r) => (r?.status === 'ok' ? r.value : null);

/** History, base year and history-derived default assumptions for one company. */
function fundamentals(ds, price) {
  const ys = ds.calendar.fyEnds;
  const H = ys.map((end) => {
    const a = ds.annual[end], b = ds.balance[end];
    const rev = val(a.revenue), ebit = val(a.operatingIncome), da = val(a.da), capex = val(a.capex), owc = owcAt(b);
    const tax = val(a.tax), pretax = val(a.pretax);
    return { end, revenue: rev, ebit, da, capex, owc, tax, pretax, netIncome: val(a.netIncome), ocf: val(a.ocf), interest: val(a.interestExpense),
      margin: rev && ebit != null ? ebit / rev : null, daPct: rev && da != null ? da / rev : null, capexPct: rev && capex != null ? capex / rev : null,
      owcPct: rev && owc != null ? owc / rev : null, taxRate: pretax > 0 && tax != null ? tax / pretax : null, debt: totalDebtAt(b), cash: val(b.cash) };
  });
  const prior = ds.calendar.priorFyEnd ? owcAt(ds.balance[ds.calendar.priorFyEnd]) : null;
  H.forEach((h, i) => { const p = i ? H[i - 1].owc : prior; h.dOwc = h.owc != null && p != null ? h.owc - p : null; h.ufcf = h.ebit != null && h.taxRate != null && h.da != null && h.capex != null && h.dOwc != null ? h.ebit * (1 - h.taxRate) + h.da - h.capex - h.dOwc : null; });
  const T = ds.ttm?.parts || {}, tEnd = ds.ttm?.end || ds.calendar.lastFyEnd, bT = ds.balance[tEnd] || ds.balance[ds.calendar.lastFyEnd];
  const ttm = { end: tEnd, revenue: T.revenue?.value ?? H.at(-1).revenue, ebit: T.operatingIncome?.value ?? H.at(-1).ebit, da: T.da?.value ?? H.at(-1).da, capex: T.capex?.value ?? H.at(-1).capex, interest: T.interestExpense?.value ?? H.at(-1).interest, netIncome: T.netIncome?.value ?? null, ocf: T.ocf?.value ?? null };
  const owcBase = owcAt(bT);
  const taxRate = mean(H.map((h) => h.taxRate).filter((x) => x != null));
  const pension = val(bT.pensionLiability) || 0, nci = val(bT.nci) || 0;
  const g = H[0].revenue && H.at(-1).revenue ? (H.at(-1).revenue / H[0].revenue) ** (1 / (H.length - 1)) - 1 : null;
  const shares = ds.shares?.value;
  return {
    history: H, ttm, base: { baseEnd: tEnd, revenue: ttm.revenue, owc: owcBase, cash: (val(bT.cash) || 0) + (val(bT.shortTermInvestments) || 0), debt: totalDebtAt(bT), pension, nci, shares, price: price?.close ?? null },
    defaults: {
      revenueGrowth: g, ebitMargin: mean(H.map((h) => h.margin).filter((x) => x != null)), taxRate,
      daPct: mean(H.map((h) => h.daPct).filter((x) => x != null)), capexPct: mean(H.map((h) => h.capexPct).filter((x) => x != null)),
      owcPct: ttm.revenue ? owcBase / ttm.revenue : null,
    },
    ttmGrowth: H.at(-1).revenue && ds.ttm ? ttm.revenue / H.at(-1).revenue - 1 : null,
    marketCap: price?.close && shares ? price.close * shares : null,
  };
}

function betaFor(c, bench, asOf) {
  const b = weeklyBeta(c.history || [], bench, { weeks: 104, asOf });
  if (!b) return null;
  return { raw: b.beta, adjusted: 0.67 * b.beta + 0.33, n: b.n, from: b.from, to: b.to };
}

export function analyze(bundle, { config, state } = {}) {
  const asOf = bundle.asOf;
  const vc = config?.valuation || {};
  const A = vc.assumptions || {};
  const subjT = bundle.set.subject;
  const subjCfg = vc.subjects?.[subjT] || {};
  const bench = bundle.benchmark?.history || [];
  // one price date for every company: the latest close available for all of them (and the benchmark) on or before asOf
  const lastBars = Object.values(bundle.companies).filter((c) => c.status === 'ok' && c.history?.length).map((c) => c.history.filter((b) => b.d <= asOf).at(-1)?.d).filter(Boolean);
  const priceDate = lastBars.sort()[0] || null;
  const priceOn = (c) => { const bar = (c.history || []).filter((b) => b.d <= priceDate).at(-1); return bar && c.price ? { ...c.price, close: bar.c, date: bar.d } : c.price; };
  const comp = {};
  for (const [t, c0] of Object.entries(bundle.companies)) {
    const c = c0.status === 'ok' ? { ...c0, price: priceOn(c0) } : c0;
    if (c.status !== 'ok') { comp[t] = { ticker: t, role: c.role, status: 'unavailable', errors: c.errors }; continue; }
    const ds = companyDataset(c, asOf);
    const f = fundamentals(ds, c.price);
    comp[t] = { ticker: t, role: c.role, name: state?.watchlist?.find((w) => w.ticker === t)?.name || displayName(c.name), cik: c.cik, status: 'ok', ds, f, price: c.price, beta: betaFor(c, bench, asOf), errors: c.errors || [], evidence: c.evidence || [], mdna: c.mdna || {}, docs: c.docs || {} };
  }
  const S = comp[subjT];
  const rf = bundle.riskFree;
  // ----- bottom-up beta: peer median unlevered beta, relevered at the subject's market debt/equity
  const unlever = (x) => (x.beta && x.f.marketCap ? x.beta.adjusted / (1 + (1 - (x.f.defaults.taxRate ?? 0.21)) * x.f.base.debt / x.f.marketCap) : null);
  const peerRows = (subjCfg.peers || []).map((t) => comp[t]).filter((x) => x?.status === 'ok');
  const unlevered = [S, ...peerRows].map((x) => ({ ticker: x.ticker, raw: x.beta?.raw ?? null, adjusted: x.beta?.adjusted ?? null, debtToEquity: x.f.marketCap ? x.f.base.debt / x.f.marketCap : null, unlevered: unlever(x) }));
  const uMed = median(unlevered.map((x) => x.unlevered));
  const relever = (x) => (uMed != null && x.f.marketCap ? uMed * (1 + (1 - (x.f.defaults.taxRate ?? 0.21)) * x.f.base.debt / x.f.marketCap) : null);
  const kdOwn = (x) => (x.f.ttm.interest && x.f.base.debt ? x.f.ttm.interest / x.f.base.debt : null);
  const kdMedian = median([S, ...peerRows].map(kdOwn));
  const waccOf = (x) => {
    const beta = A.betaMethod === 'own' ? x.beta?.adjusted : relever(x) ?? x.beta?.adjusted;
    const kd = kdOwn(x) ?? kdMedian; // fallback: median of the comparable companies that report interest expense
    if (beta == null || !rf || kd == null || !x.f.marketCap) return null;
    return { ...waccFrom({ riskFree: rf.value, beta, erp: A.equityRiskPremium ?? 0.05, preTaxCostOfDebt: kd, taxRate: x.f.defaults.taxRate, marketCap: x.f.marketCap, debt: x.f.base.debt }), beta, riskFree: rf.value, erp: A.equityRiskPremium ?? 0.05, preTaxCostOfDebt: kd, costOfDebtBasis: kdOwn(x) != null ? 'TTM interest expense ÷ total debt (calculated)' : 'median of comparable companies (interest expense not reported separately — assumption)' };
  };
  const tg = A.terminalGrowth ?? 0.025;
  const baseFor = (x) => ({ valuationDate: asOf, baseEnd: x.f.base.baseEnd, revenue: x.f.base.revenue, owc: x.f.base.owc, cash: x.f.base.cash, debt: x.f.base.debt,
    otherClaims: x.f.base.pension * (A.pensionTreatment === 'pre-tax' ? 1 : 1 - x.f.defaults.taxRate) + x.f.base.nci, shares: x.f.base.shares, price: x.f.base.price });
  const assumptionsFor = (x) => { const w = waccOf(x); return w ? { ...x.f.defaults, wacc: w.wacc, terminalGrowth: tg } : null; };

  // ----- subject valuation
  const sw = waccOf(S), sa = assumptionsFor(S), sb = baseFor(S);
  const dcf = sa ? runDcf(sb, sa) : { error: 'WACC inputs missing' };
  const rev = sa ? reverseDcf(sb, sa) : null;
  const sens = sa ? sensitivities(sb, sa) : [];
  const waccs = sa ? [-0.01, -0.005, 0, 0.005, 0.01].map((d) => sa.wacc + d) : [], tgs = [-0.005, -0.0025, 0, 0.0025, 0.005].map((d) => tg + d);
  // provenance of each assumption
  const H = S.f.history, yl = (h) => `FY${h.end.slice(0, 4)}`;
  const hist = (k) => Object.fromEntries(H.map((h) => [yl(h), h[k]]));
  const provenance = sa ? {
    revenueGrowth: { kind: 'assumption', basis: `Set equal to the ${H.length - 1}-year historical revenue CAGR (${yl(H[0])}–${yl(H.at(-1))}). TTM revenue is ${((S.f.ttmGrowth ?? 0) * 100).toFixed(1)}% above ${yl(H.at(-1))}.`, history: Object.fromEntries(H.slice(1).map((h, i) => [yl(h), h.revenue / H[i].revenue - 1])) },
    ebitMargin: { kind: 'assumption', basis: `Three-year average operating margin. TTM margin: ${((S.f.ttm.ebit / S.f.ttm.revenue) * 100).toFixed(1)}%.`, history: hist('margin') },
    taxRate: { kind: 'assumption', basis: 'Three-year average effective tax rate (income tax expense ÷ pre-tax income). Applied to operating income for NOPAT and to the pension claim.', history: hist('taxRate') },
    daPct: { kind: 'assumption', basis: 'Three-year average depreciation & amortization as % of revenue.', history: hist('daPct') },
    capexPct: { kind: 'assumption', basis: 'Three-year average capital expenditures as % of revenue; capex stays above D&A, consistent with history.', history: hist('capexPct') },
    owcPct: { kind: 'assumption', basis: `Held at the latest ratio (operating working capital at ${S.f.base.baseEnd} ÷ TTM revenue), so working capital grows with revenue. Fiscal-year-end ratios swing with contract billing timing.`, history: hist('owcPct') },
    wacc: { kind: 'assumption', basis: `CAPM cost of equity ${(sw.costOfEquity * 100).toFixed(2)}% (risk-free ${(rf.value * 100).toFixed(2)}% on ${rf.date} + beta ${sw.beta.toFixed(2)} × ERP ${(sw.erp * 100).toFixed(1)}%) and after-tax cost of debt ${(sw.afterTaxCostOfDebt * 100).toFixed(2)}%, weighted ${(sw.weightEquity * 100).toFixed(0)}% / ${(sw.weightDebt * 100).toFixed(0)}% at market value.`, history: {} },
    terminalGrowth: { kind: 'assumption', basis: A.terminalGrowthNote || 'Analyst assumption.', history: {} },
  } : {};
  // peers: implied growth with the same method and each company's own history
  const peers = peerRows.map((x) => {
    const a = assumptionsFor(x), b = baseFor(x);
    const r = a ? reverseDcf(b, a) : null;
    const h = x.f.history;
    return { ticker: x.ticker, name: x.name, price: x.price, marketCap: x.f.marketCap, wacc: a?.wacc ?? null, ebitMargin: a?.ebitMargin ?? null,
      historicalCagr: a?.revenueGrowth ?? null, years: `${h[0].end.slice(0, 4)}–${h.at(-1).end.slice(0, 4)}`, ttmGrowth: x.f.ttmGrowth,
      costOfDebtBasis: waccOf(x)?.costOfDebtBasis, impliedGrowth: r?.solved ? r.growth : null, reverseNote: r?.solved ? null : r?.reason || 'inputs missing', ev: b.price && b.shares ? b.price * b.shares + b.debt - b.cash : null };
  });

  // ----- acquisition pitch
  const targets = (vc.subjects?.[subjT]?.targets || []).map((t) => comp[t]).filter(Boolean).map((x) => {
    if (x.status !== 'ok') return { ticker: x.ticker, status: 'unavailable', errors: x.errors };
    const f = x.f, ev = f.marketCap != null ? f.marketCap + f.base.debt - f.base.cash : null, ebitda = f.ttm.ebit != null && f.ttm.da != null ? f.ttm.ebit + f.ttm.da : null;
    const det = subjCfg.targetDetails?.[x.ticker] || {};
    const t = { revenue: f.ttm.revenue, sharesOut: f.base.shares, price: f.base.price, marketCap: f.marketCap };
    const buyer = { wacc: sa?.wacc, terminalGrowth: tg, taxRate: S.f.defaults.taxRate };
    const full = sa && t.marketCap ? walkAway(t, buyer, vc.acquisition) : null, half = sa && t.marketCap ? walkAway(t, buyer, vc.acquisition, 0.5) : null;
    const typicalPremium = vc.acquisition?.proposedPremium ?? 0.3;
    const typical = t.price * (1 + typicalPremium);
    // proposed price: the typical control premium, capped at what still pays off if only half the synergies arrive
    const offer = half ? Math.min(typical, half.ceilingPerShare) : typical;
    // synergies (as % of target revenue) needed for the typical premium to sit at the walk-away price (ceiling is linear in synergies)
    let requiredSynergyPct = null;
    if (sa && t.marketCap) {
      const one = walkAway(t, buyer, { ...vc.acquisition, runRateSynergyPctOfTargetRevenue: 0.01 });
      const perPoint = (one.ceilingEquity - t.marketCap) / 0.01;
      requiredSynergyPct = perPoint > 0 ? (t.marketCap * typicalPremium) / perPoint : null;
    }
    const evidenceRank = Math.max(0, ...(det.evidence || []).map((e) => (e.type === 'customer overlap' ? 2 : 1)));
    return { ticker: x.ticker, name: x.name, status: 'ok', price: x.price, fiscalYearEnd: f.history.at(-1).end, financialPeriod: f.ttm.end, sharesDate: x.ds.shares?.period.end,
      shares: f.base.shares, ebitTtm: f.ttm.ebit, daTtm: f.ttm.da, revenueTtm: f.ttm.revenue, revenueCagr: f.defaults.revenueGrowth, ttmGrowth: f.ttmGrowth, ebitMargin: f.ttm.ebit / f.ttm.revenue, ebitdaTtm: ebitda, marketCap: f.marketCap, debt: f.base.debt, cash: f.base.cash, ev,
      evToRevenue: ev / f.ttm.revenue, evToEbitda: ebitda > 0 ? ev / ebitda : null, evToEbit: f.ttm.ebit > 0 ? ev / f.ttm.ebit : null,
      need: subjCfg.buyerNeeds?.find((n) => n.id === det.need) || null, fit: det.fit, customerAtRisk: det.customerAtRisk || null, evidence: det.evidence || [], filingEvidence: x.evidence.slice(0, 4), integrationRisk: det.integrationRisk, riskUrl: det.riskUrl,
      walkAway: full, walkAwayHalf: half, offerPerShare: offer, offerPremium: offer / t.price - 1, typicalPremium, typicalOffer: typical, typicalFits: full ? typical <= full.ceilingPerShare : null,
      requiredSynergyPct, evidenceRank, feasible: full ? offer <= full.ceilingPerShare : null,
      headroom: full ? full.ceilingPerShare / offer - 1 : null, sources: x.ds.inputs.filter((i) => i.status === 'ok' && (i.period.type === 'TTM' || i.period.end === f.ttm.end || i.period.end === x.ds.calendar.lastFyEnd)).slice(0, 40) };
  });
  // recommendation rule: strongest evidence of fit (a customer relationship disclosed in a filing beats product fit),
  // then positive operating margin, then the premium synergies can fund
  const recommended = targets.filter((t) => t.status === 'ok' && t.walkAway).sort((a, b) => (b.evidenceRank - a.evidenceRank) || ((b.ebitMargin > 0) - (a.ebitMargin > 0)) || (b.walkAway.ceilingPremium - a.walkAway.ceilingPremium))[0] || null;
  const recommendationRule = 'Strongest evidence of fit first (a customer relationship disclosed in a filing ranks above product fit shown in press releases), then a positive operating margin, then the largest premium the synergies can fund.';

  // ----- earnings quality (subject)
  const eq = earningsQuality(bundle.companies[subjT].cf, S.ds.filings, S.mdna, { asOf });

  // ----- sources, verification and coverage
  const inputs = S.ds.inputs;
  const used = inputs.filter((i) => i.status === 'ok');
  const counts = { total: used.length, verified: used.filter((i) => i.verification.status === 'verified').length, numberOnly: used.filter((i) => i.verification.status === 'number-only').length, notFound: used.filter((i) => i.verification.status === 'not-found').length, notChecked: used.filter((i) => !['verified', 'number-only', 'not-found'].includes(i.verification.status)).length };
  const lookAhead = { maxFiled: used.map((i) => i.source.filed).sort().at(-1), priceDate: S.price?.date, riskFreeDate: rf?.date, ok: used.every((i) => i.source.filed <= asOf) && (S.price?.date || '') <= asOf };
  const gaps = [
    ...inputs.filter((i) => i.status !== 'ok' && !i.optional).map((i) => `${i.label} (${i.period.label}) is not in the filings' structured data — left missing.`),
    ...inputs.filter((i) => i.status !== 'ok' && i.optional && i.period.end === S.f.base.baseEnd).map((i) => `${i.label}: not reported as a separate line at ${i.period.end}; treated as zero.`),
    ...Object.entries(S.docs).filter(([, d]) => d.status !== 'ok').map(([a, d]) => `Filing ${a} could not be downloaded (${d.status}); its figures are shown unverified.`),
    `All share prices are official closes on ${priceDate}, the latest session available for every company in the comparison (the ranking itself is dated ${bundle.ranking?.date || asOf}).`,
    'Forecast starts from trailing-twelve-month results to the latest 10-Q; cash flows between that balance-sheet date and the valuation date are not modeled separately.',
    ...(subjCfg.subsequentEvents || []).map((e) => `${e.date}: ${e.text}`),
    ...Object.values(comp).filter((x) => x.status !== 'ok').map((x) => `${x.ticker}: data unavailable (${(x.errors || []).join('; ')}).`),
  ];
  const ranking = bundle.ranking || null;
  // dated cover-page share counts (every 10-Q/10-K on or before asOf) — the latest one is the count used
  const shareHistory = (bundle.companies[subjT].cf.facts.dei?.EntityCommonStockSharesOutstanding?.units?.shares || [])
    .filter((x) => x.filed <= asOf && /^10-[KQ]/.test(x.form)).sort((a, b) => (a.end < b.end ? -1 : 1))
    .map((x) => ({ end: x.end, value: x.val, form: x.form, filed: x.filed, accn: x.accn, url: S.ds.filings[x.accn]?.url || `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${S.cik}&type=${x.form}` })).slice(-8);
  return {
    asOf, priceDate, builtAt: bundle.builtAt, retrievalError: bundle.retrievalError || null,
    subject: { ticker: subjT, name: S.name, cik: S.cik, price: S.price, ranking, filingPeriod: { latest: S.ds.calendar.ytd ? { end: S.ds.calendar.ytd.end, form: '10-Q', fp: S.ds.calendar.ytd.fp } : null, fiscalYears: S.ds.calendar.fyEnds, shares: S.ds.shares } },
    selectionRule: 'Highest-ranked qualifying company in the Dividends view; banks, insurers and REITs excluded; three fiscal years of SEC financial statements required.',
    history: H, ttm: S.f.ttm, base: sb, baseDetail: S.f.base,
    assumptions: sa, provenance, labels: LABELS, sensitivityRanges: SENSITIVITY,
    wacc: sw, beta: { method: A.betaMethod || 'bottom-up', note: A.betaNote, rows: unlevered, medianUnlevered: uMed }, riskFree: rf,
    dcf, reverse: rev, sensitivities: sens, mostInfluential: sens[0] || null, grid: sa ? { rows: 'terminalGrowth', cols: 'wacc', xs: waccs, ys: tgs, values: grid(sb, sa, 'wacc', waccs, 'terminalGrowth', tgs) } : null,
    peerTaxRates: Object.fromEntries([S, ...peerRows].map((x) => [x.ticker, x.f.defaults.taxRate ?? 0.21])),
    peers, acquisition: { buyer: subjT, needs: subjCfg.buyerNeeds || [], targets, recommended: recommended?.ticker || null, recommendationRule, config: vc.acquisition },
    earningsQuality: eq,
    sources: inputs, shareHistory, verification: counts, lookAhead, gaps, notes: { pension: A.pensionNote, erp: A.equityRiskPremiumNote, peers: subjCfg.peerRationale },
  };
}
