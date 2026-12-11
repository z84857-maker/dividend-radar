// Long-term pick (3–5 years): growth, margins, cash generation, balance sheet, moat proxies, reinvestment, valuation.
// Dividend-paying and non-paying companies compete on the same base score; the dividend analysis adds a small,
// capped bonus only when its score is high enough to materially contribute.
import { ramp, cagr, round, stdev } from '../util.js';

export const LT_LABELS = {
  revenueGrowth: 'Revenue growth',
  margins: 'Profit margin',
  fcf: 'Free cash flow',
  balanceSheet: 'Debt',
  competitive: 'Moat',
  reinvestment: 'Return on capital',
  valuation: 'Valuation',
};

/** Reverse DCF: FCF growth over `years` that, with terminal growth, justifies enterprise value. */
export function impliedGrowth(ev, fcf, r, gT, years) {
  if (!(ev > 0) || !(fcf > 0)) return null;
  const value = (g) => {
    let pv = 0, f = fcf;
    for (let t = 1; t <= years; t++) { f *= 1 + g; pv += f / (1 + r) ** t; }
    return pv + (f * (1 + gT)) / (r - gT) / (1 + r) ** years;
  };
  let lo = -0.5, hi = 1.5;
  if (value(lo) > ev) return lo;
  if (value(hi) < ev) return hi;
  for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2; if (value(m) < ev) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

export function scoreLongTerm(s, cfg, dividendResult) {
  const R = cfg.rules, W = cfg.weights;
  const out = { ticker: s.ticker, name: s.name, sector: s.sector, industry: s.industry, factors: [], flags: [], missing: [], metrics: {} };
  if (s.type && s.type !== 'operating') {
    return { ...out, qualifies: false, score: null, separate: true, reason: `${s.type.toUpperCase()}: operating-company metrics (gross margin, FCF, ROIC) don't apply — needs sector metrics (e.g. ROE/CET1 for banks, AFFO for REITs)` };
  }
  const annual = (s.financials?.annual || []).slice().sort((a, b) => a.fy - b.fy);
  const ttm = s.financials?.ttm || {};
  const need = ['revenue', 'operatingIncome', 'ocf', 'capex'];
  const complete = annual.filter((a) => need.every((k) => a[k] != null));
  if (complete.length < cfg.minAnnualYears) out.missing.push(`${cfg.minAnnualYears} fiscal years of revenue/operating income/cash flow (have ${complete.length})`);
  if (!(s.marketCap > 0)) out.missing.push('market cap');

  const last = complete.at(-1), first = complete.at(-4);
  const add = (key, fraction, value, details, rule) => out.factors.push({ key, label: LT_LABELS[key], weight: W[key], fraction, value, details, rule });

  if (out.missing.length) {
    out.qualifies = false; out.reason = `Missing required data: ${out.missing.join('; ')}`; out.score = null;
    return out;
  }

  const revG = cagr(first.revenue, last.revenue, 3);
  add('revenueGrowth', ramp(revG ?? -1, R.revenueGrowth.zero, R.revenueGrowth.full), revG,
    { from: first.revenue, to: last.revenue, fyFrom: first.fy, fyTo: last.fy }, `3-yr revenue CAGR: ${R.revenueGrowth.zero * 100}% → 0, ≥${R.revenueGrowth.full * 100}% → full.`);

  const om = last.operatingIncome / last.revenue, om0 = first.operatingIncome / first.revenue;
  add('margins', ramp(om, R.margins.level.zero, R.margins.level.full) * R.margins.level.share + ramp(om - om0, R.margins.trend.zero, R.margins.trend.full) * R.margins.trend.share,
    om, { operatingMargin: round(om, 4), threeYearsAgo: round(om0, 4), change: round(om - om0, 4) }, `${R.margins.level.share * 100}% on operating margin (0 → 0, ${R.margins.level.full * 100}% → full); ${R.margins.trend.share * 100}% on 3-yr change (−5pp → 0, +5pp → full).`);

  // one coherent period: aligned TTM if every field shares it, otherwise the latest fiscal year for all fields
  const P = ttm.ocf != null && ttm.capex != null && ttm.revenue != null ? ttm : last;
  const fcfTTM = P.ocf - P.capex;
  const revTTM = P.revenue;
  out.period = P === ttm ? { basis: s.financials?.ttmBasis || 'ttm', end: s.financials?.ttmEnd || null, note: s.financials?.ttmNote || null } : { basis: 'fiscal-year', end: `FY${last.fy}`, note: 'Trailing figures unavailable; latest fiscal year used for every ratio.' };
  const fcfM = fcfTTM / revTTM;
  add('fcf', ramp(fcfM, R.fcf.zero, R.fcf.full), fcfM, { fcfTTM, revenueTTM: revTTM }, `FCF ÷ revenue (TTM): 0% → 0, ≥${R.fcf.full * 100}% → full.`);

  const debt = s.balance?.totalDebt ?? null, cash = s.balance?.cash ?? null; // unknown debt stays missing, never 0
  if (debt == null || cash == null) { add('balanceSheet', null, null, null, 'Needs total debt and cash'); out.missing.push('debt/cash'); }
  else {
    const netDebt = debt - cash;
    const lev = netDebt <= 0 ? 0 : fcfTTM > 0 ? netDebt / fcfTTM : Infinity;
    add('balanceSheet', netDebt <= 0 ? 1 : Number.isFinite(lev) ? ramp(lev, R.balanceSheet.netDebtToFcf.zero, R.balanceSheet.netDebtToFcf.full) : 0, lev,
      { totalDebt: debt, cash, netDebt, netDebtToFcf: Number.isFinite(lev) ? round(lev, 2) : 'n/a (FCF ≤ 0)' }, `Net cash → full; net debt ÷ FCF of ${R.balanceSheet.netDebtToFcf.zero}× or worse → 0.`);
  }

  const gms = complete.slice(-4).filter((a) => a.grossProfit != null).map((a) => a.grossProfit / a.revenue);
  if (gms.length >= 3) {
    const C = R.competitive, sd = stdev(gms);
    add('competitive', ramp(gms.at(-1), C.grossMargin.zero, C.grossMargin.full) * C.grossMargin.share + ramp(sd, C.stabilityStdev.zero, C.stabilityStdev.full) * C.stabilityStdev.share,
      gms.at(-1), { grossMargin: round(gms.at(-1), 4), grossMarginStdev: round(sd, 4), years: gms.length }, `Proxy for pricing power: gross margin (${C.grossMargin.zero * 100}% → 0, ${C.grossMargin.full * 100}% → full) and its stability over 4 yrs.`);
  } else { add('competitive', null, null, null, 'Needs gross profit'); out.missing.push('gross profit'); }

  const equity = s.balance?.equity ?? null;
  if (equity != null && debt != null && cash != null) {
    const ic = equity + debt - cash;
    const roic = ic > 0 ? (last.operatingIncome * (1 - R.reinvestment.taxRate)) / ic : null;
    const rd = last.rnd != null ? last.rnd / last.revenue : null;
    add('reinvestment', roic == null ? 0.5 : ramp(roic, R.reinvestment.roic.zero, R.reinvestment.roic.full), roic,
      { roic: round(roic, 4), investedCapital: ic, rdIntensity: round(rd, 4), capexToRevenue: round(last.capex / last.revenue, 4), note: roic == null ? 'Invested capital ≤ 0 (buybacks exceed equity) — neutral credit' : null },
      `After-tax operating income ÷ (equity + debt − cash): ${R.reinvestment.roic.zero * 100}% → 0, ≥${R.reinvestment.roic.full * 100}% → full.`);
  } else { add('reinvestment', null, null, null, 'Needs equity'); out.missing.push('equity'); }

  const V = R.valuation;
  const ev = debt != null && cash != null ? s.marketCap + debt - cash : null;
  const ig = ev != null ? impliedGrowth(ev, fcfTTM, V.discountRate, V.terminalGrowth, V.years) : null;
  const fcfG = cagr(first.ocf - first.capex, last.ocf - last.capex, 3);
  const achieved = Math.max(revG ?? -1, fcfG ?? -1);
  if (ev == null) {
    add('valuation', null, null, { note: 'Debt or cash unknown — enterprise value cannot be computed' }, 'Reverse DCF needs enterprise value (market cap + debt − cash).');
  } else if (ig == null) {
    add('valuation', 0.15, null, { ev, fcfTTM, note: 'FCF ≤ 0 — reverse DCF not possible; valuation rests on future profitability' }, 'Reverse DCF needs positive FCF.');
    out.flags.push({ level: 'warn', text: 'Negative FCF: valuation cannot be anchored to cash flow' });
  } else {
    const gap = ig - achieved;
    add('valuation', ramp(gap, V.gap.zero, V.gap.full), ig,
      { enterpriseValue: ev, fcfTTM, fcfYield: round(fcfTTM / s.marketCap, 4), evToSales: round(ev / revTTM, 2), impliedFcfGrowth10y: round(ig, 4), achievedGrowth3y: round(achieved, 4), gap: round(gap, 4),
        assumptions: `${V.years}-yr FCF growth, ${V.discountRate * 100}% discount rate, ${V.terminalGrowth * 100}% terminal` },
      `Reverse DCF: growth the price implies minus growth achieved (max of 3-yr revenue/FCF CAGR). Gap ≤ ${V.gap.full * 100}pp → full; ≥ +${V.gap.zero * 100}pp → 0.`);
  }

  for (const f of out.factors) { f.available = f.fraction != null; f.points = f.available ? round(f.fraction * f.weight, 2) : 0; }
  const sumW = Object.values(W).reduce((a, b) => a + b, 0);
  const base = (out.factors.reduce((a, f) => a + f.points, 0) / sumW) * 100;

  // Dividend contribution — only when material.
  let bonus = 0, bonusNote = 'Pays no regular dividend — scored on business fundamentals only (no penalty).';
  if (dividendResult?.category === 'ranked') {
    if (dividendResult.score >= cfg.dividendBonusMinScore) {
      bonus = round(((dividendResult.score - cfg.dividendBonusMinScore) / (100 - cfg.dividendBonusMinScore)) * cfg.dividendBonusMax, 2);
      bonusNote = `Dividend score ${dividendResult.score} ≥ ${cfg.dividendBonusMinScore}: adds ${bonus} pts (max ${cfg.dividendBonusMax}).`;
    } else bonusNote = `Dividend score ${dividendResult.score} < ${cfg.dividendBonusMinScore}: dividend not material to the case, no bonus.`;
  } else if (dividendResult?.category === 'separate') bonusNote = 'Dividend evaluated separately (sector metrics pending) — no bonus.';
  out.dividendBonus = bonus; out.dividendNote = bonusNote;
  out.score = round(Math.min(100, base + bonus), 1);
  out.baseScore = round(base, 1);
  out.qualifies = !out.missing.length && out.score >= cfg.minScore;
  out.reason = out.missing.length ? `Missing: ${out.missing.join('; ')}` : out.score < cfg.minScore ? `Score ${out.score} below minimum ${cfg.minScore}` : null;
  out.metrics = { revenueCagr3y: revG, operatingMargin: om, fcfMargin: fcfM, impliedGrowth: ig, achievedGrowth: achieved, roic: out.factors.find((f) => f.key === 'reinvestment')?.value, marketCap: s.marketCap, paysDividend: dividendResult?.category === 'ranked' || dividendResult?.category === 'separate' };
  out.narrative = {
    growth: `Revenue compounded ${revG != null ? (revG * 100).toFixed(1) + '%' : 'n/a'}/yr (FY${first.fy}–FY${last.fy}); operating margin ${(om * 100).toFixed(1)}% (${om - om0 >= 0 ? '+' : ''}${((om - om0) * 100).toFixed(1)}pp over 3 yrs). ${last.rnd ? `R&D is ${((last.rnd / last.revenue) * 100).toFixed(1)}% of revenue.` : ''}`.trim(),
    expectations: ev == null ? 'Enterprise value unavailable (debt or cash unknown).' : ig == null ? 'Free cash flow is negative, so the price is a bet on future margins rather than current cash generation.' : `At an EV of $${(ev / 1e9).toFixed(1)}B the price implies ~${(ig * 100).toFixed(1)}%/yr FCF growth for ${V.years} years (vs ${(achieved * 100).toFixed(1)}% achieved recently).`,
    risks: [
      ig != null && ig - achieved > 0.03 ? 'Valuation already assumes faster growth than the company has delivered' : null,
      om - om0 < -0.02 ? 'Operating margin has been contracting' : null,
      revG != null && revG < 0.03 ? 'Low top-line growth limits compounding' : null,
      debt != null && cash != null && debt - cash > 3 * Math.max(fcfTTM, 1) ? 'Leverage above 3× FCF reduces flexibility' : null,
    ].filter(Boolean),
  };
  return out;
}
