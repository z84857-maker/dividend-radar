// Dividend picks — five-factor transparent score (yield, payout, free cash flow, consistency, growth).
// Every helper is pure so the tests can drive it with fixtures.
import { classifySpecials } from '../dividends.js';
import { ramp, cagr, round, addDays, daysBetween, closeOn } from '../util.js';

export const FACTOR_LABELS = {
  yield: { en: 'Yield', ask: 'How much does it pay?' },
  payout: { en: 'Payout', ask: 'Can it afford the dividend?' },
  fcf: { en: 'Free cash flow', ask: 'Is there real cash behind it?' },
  consistency: { en: 'Track record', ask: 'Has it always paid?' },
  growth: { en: 'Dividend growth', ask: 'Does it keep raising it?' },
};

// ---------- dividend-history helpers ----------
export const regularDivs = (divs = []) =>
  divs.filter((d) => d.kind !== 'special' && d.amount > 0).sort((a, b) => (a.exDate < b.exDate ? -1 : 1));
export const specialDivs = (divs = []) => divs.filter((d) => d.kind === 'special');

export function inferFrequency(regs, asOf) {
  const recent = regs.filter((d) => d.exDate <= asOf && daysBetween(d.exDate, asOf) <= 730);
  const perYear = recent.length / 2;
  if (!recent.length) return null;
  return [1, 2, 4, 12].reduce((best, f) => (Math.abs(f - perYear) < Math.abs(best - perYear) ? f : best), 4);
}

/** Annualized regular dividend run-rate as of `date`: latest regular payment x frequency. 0 if suspended. */
export function runRate(regs, date, freq) {
  const past = regs.filter((d) => d.exDate <= date);
  if (!past.length || !freq) return null;
  const last = past[past.length - 1];
  const interval = 365 / freq;
  if (daysBetween(last.exDate, date) > interval * 2) return 0; // suspended
  return last.amount * freq;
}

export function consecutiveYears(regs, asOf) {
  const years = new Set(regs.filter((d) => d.exDate <= asOf).map((d) => Number(d.exDate.slice(0, 4))));
  let y = Number(asOf.slice(0, 4));
  if (!years.has(y)) y -= 1; // current year may not have paid yet
  let n = 0;
  while (years.has(y)) { n++; y--; }
  return n;
}

export function findCutsAndSuspensions(regs, freq, cutThreshold = -0.01) {
  const cuts = [], suspensions = [];
  const interval = freq ? 365 / freq : 91;
  for (let i = 1; i < regs.length; i++) {
    const a = regs[i - 1], b = regs[i];
    const change = b.amount / a.amount - 1;
    if (change < cutThreshold) cuts.push({ date: b.exDate, from: a.amount, to: b.amount, change: round(change, 4) });
    const gap = daysBetween(a.exDate, b.exDate);
    if (gap > interval * 2) suspensions.push({ from: a.exDate, resumed: b.exDate, gapDays: gap });
  }
  return { cuts, suspensions };
}

// ---------- the scorer ----------
/**
 * @param {object} s   normalized snapshot (see providers/README in src/providers/schema.js)
 * @param {object} cfg config.dividend
 * @param {string} asOf ISO date of the ranking
 */
export function scoreDividend(s, cfg, asOf) {
  const R = cfg.rules;
  const W = cfg.weights;
  const out = { ticker: s.ticker, name: s.name, sector: s.sector, type: s.type, factors: [], flags: [], missing: [], metrics: {} };

  const dividends = classifySpecials((s.dividends || []).filter(d => d.exDate <= asOf));
  const regs = regularDivs(dividends);
  const freq = inferFrequency(regs, asOf);
  const rr = runRate(regs, asOf, freq);
  if (!regs.length || !rr) {
    out.category = 'nonpayer';
    out.qualifies = false;
    out.reason = regs.length ? 'Regular dividend currently suspended' : 'Pays no regular dividend';
    return out;
  }
  if (!cfg.eligibleTypes.includes(s.type)) {
    out.category = 'separate';
    out.qualifies = false;
    out.reason = `${{ bank: 'Banks', reit: 'REITs', insurance: 'Insurers' }[s.type] || s.type} are evaluated separately — needs sector metrics (${s.type === 'bank' ? 'CET1, net charge-offs, earnings-based payout' : s.type === 'reit' ? 'AFFO payout, occupancy, leverage' : 'sector-specific'}) not yet implemented`;
    return out;
  }
  out.category = 'ranked';

  const price = s.price?.last;
  const fin = s.financials || {};
  // payout & coverage use one coherent period (see providers/live.js alignPeriods); fall back to the core TTM set
  const ttm = fin.ttmDividend || fin.ttm || {};
  const annual = (fin.annual || []).slice().sort((a, b) => a.fy - b.fy);

  // 1. Yield ------------------------------------------------------------
  {
    const f = { key: 'yield', weight: W.yield };
    if (price > 0) {
      const y = rr / price;
      const prevDate = addDays(asOf, -R.yield.comparePeriodDays);
      const prevPx = closeOn(s.price.history || [], prevDate)?.c;
      const prevRR = runRate(regs, prevDate, inferFrequency(regs, prevDate) || freq);
      let attribution = null;
      if (prevPx && prevRR) {
        const y0 = prevRR / prevPx;
        const dDiv = Math.log(rr / prevRR), dPx = -Math.log(price / prevPx); // + = pushes yield up
        const total = Math.log(y / y0);
        const sig = 0.02;
        let driver;
        if (Math.abs(total) < sig && Math.abs(dDiv) < sig && Math.abs(dPx) < sig) driver = 'little changed';
        else if (total >= 0) driver = dDiv > sig && dPx > sig ? 'both (higher dividend and lower share price)' : dDiv >= dPx ? 'higher dividend' : 'lower share price';
        else driver = dDiv < -sig && dPx < -sig ? 'both (lower dividend and higher share price)' : dDiv <= dPx ? 'lower dividend' : 'higher share price';
        attribution = { prevYield: round(y0, 5), yield: round(y, 5), change: round(y - y0, 5), fromDividend: round(dDiv, 4), fromPrice: round(dPx, 4), driver, since: prevDate };
        if (total > sig && dPx > dDiv) f.note = 'Yield rose mainly because the share price fell — that does not improve dividend coverage.';
      }
      if (y > R.yield.trapAbove) out.flags.push({ level: 'warn', text: `Yield ${(y * 100).toFixed(1)}% is above the ${(R.yield.trapAbove * 100).toFixed(0)}% trap threshold — check coverage` });
      f.fraction = ramp(y, R.yield.zero, R.yield.full);
      f.value = y;
      f.details = { annualizedRegularDividend: round(rr, 4), paymentsPerYear: freq, price, attribution, specialsExcluded: specialDivs(dividends).map((d) => ({ exDate: d.exDate, amount: d.amount })) };
      f.rule = `Annualized regular dividend ÷ latest price. ${R.yield.zero * 100}% → 0 pts, ≥${R.yield.full * 100}% → full ${W.yield} pts, linear. Specials excluded.`;
    } else { f.fraction = null; out.missing.push('price'); }
    out.factors.push(f);
  }

  // 2. Payout ratio ----------------------------------------------------------
  {
    const f = { key: 'payout', weight: W.payout };
    const div = ttm.dividendsPaid, ni = ttm.netIncome, fcf = ttm.ocf != null && ttm.capex != null ? ttm.ocf - ttm.capex : null;
    if (div == null || ni == null || fcf == null) { f.fraction = null; out.missing.push('TTM dividends paid / net income / free cash flow'); }
    else {
      const part = (num, den, label) => {
        if (den <= 0) return { ratio: null, fraction: 0, unavailable: `${label} is ${den === 0 ? 'zero' : 'negative'} (${round(den / 1e6, 1)}M) — ratio undefined; dividend is not covered by ${label.toLowerCase()}` };
        const r = num / den;
        return { ratio: round(r, 4), fraction: ramp(r, R.payout.zero, R.payout.full) };
      };
      const a = part(div, ni, 'Net income'), b = part(div, fcf, 'Free cash flow');
      for (const p of [a, b]) if (p.unavailable) out.flags.push({ level: 'warn', text: p.unavailable });
      f.fraction = a.fraction * R.payout.split.netIncome + b.fraction * R.payout.split.fcf;
      f.value = a.ratio ?? b.ratio;
      f.details = { dividendsPaidTTM: div, netIncomeTTM: ni, fcfTTM: fcf, earningsPayout: a.ratio, fcfPayout: b.ratio, earningsNote: a.unavailable || null, fcfNote: b.unavailable || null };
      f.rule = `Half on dividends ÷ net income, half on dividends ÷ FCF (TTM). Each: ≤${R.payout.full * 100}% → full, ≥${R.payout.zero * 100}% → 0, linear. Zero/negative denominator → 0 pts, flagged.`;
    }
    out.factors.push(f);
  }

  // 3. Free cash flow ---------------------------------------------------------
  {
    const f = { key: 'fcf', weight: W.fcf };
    const fcfTTM = ttm.ocf != null && ttm.capex != null ? ttm.ocf - ttm.capex : null;
    const series = annual.filter((a) => a.ocf != null && a.capex != null).map((a) => ({ fy: a.fy, ocf: a.ocf, capex: a.capex, fcf: a.ocf - a.capex, dividendsPaid: a.dividendsPaid ?? null }));
    if (fcfTTM == null || ttm.dividendsPaid == null) { f.fraction = null; out.missing.push('TTM operating cash flow / capex'); }
    else {
      const after = fcfTTM - ttm.dividendsPaid;
      const coverage = ttm.dividendsPaid > 0 ? fcfTTM / ttm.dividendsPaid : null;
      let trend = null, trendNote = null;
      if (series.length >= 4) {
        const a = series[series.length - 4].fcf, b = series[series.length - 1].fcf;
        trend = cagr(a, b, 3);
        if (trend == null) { trend = (b - a) / (3 * Math.max(Math.abs(a), Math.abs(b))); trendNote = 'FCF crossed zero — trend uses change ÷ larger |FCF|, not CAGR'; }
      } else trendNote = 'Fewer than 4 fiscal years — trend earns half credit at most';
      const C = R.fcf;
      const positive = fcfTTM > 0 ? 1 : 0;
      const cov = coverage == null ? 0 : ramp(coverage, C.coverage.zero, C.coverage.full);
      const tr = trend == null ? 0.25 : ramp(trend, C.trend.zero, C.trend.full) * (series.length >= 4 ? 1 : 0.5);
      f.fraction = positive * C.positive + cov * C.coverage.share + tr * C.trend.share;
      f.value = fcfTTM;
      f.details = { ocfTTM: ttm.ocf, capexTTM: ttm.capex, fcfTTM, cashAfterDividends: after, coverage: round(coverage, 2), threeYearTrend: round(trend, 4), trendNote, annual: series.slice(-4) };
      if (after < 0) out.flags.push({ level: 'warn', text: `Dividends exceeded free cash flow by $${round(-after / 1e6, 0)}M (TTM)` });
      f.rule = `OCF − capex. ${C.positive * 100}% for positive TTM FCF; ${C.coverage.share * 100}% for FCF ÷ dividends (${C.coverage.zero}× → 0, ${C.coverage.full}× → full); ${C.trend.share * 100}% for 3-yr FCF trend (${C.trend.zero * 100}% → 0, +${C.trend.full * 100}%/yr → full).`;
    }
    out.factors.push(f);
  }

  // 4. Consistency -----------------------------------------------------------
  const { cuts, suspensions } = findCutsAndSuspensions(regs, freq, R.consistency.cutThreshold);
  {
    const f = { key: 'consistency', weight: W.consistency };
    const years = consecutiveYears(regs, asOf);
    const historyYears = regs.length ? daysBetween(regs[0].exDate, asOf) / 365 : 0;
    let mult = 1;
    const recentCut = cuts.filter((c) => daysBetween(c.date, asOf) <= 365 * 3);
    const olderCut = cuts.filter((c) => daysBetween(c.date, asOf) > 365 * 3 && daysBetween(c.date, asOf) <= 3650);
    const recentSusp = suspensions.filter((x) => daysBetween(x.resumed, asOf) <= 3650);
    if (recentSusp.length) mult = Math.min(mult, R.consistency.suspensionWithin10y);
    if (recentCut.length) mult = Math.min(mult, R.consistency.cutWithin3y);
    else if (olderCut.length) mult = Math.min(mult, R.consistency.cutWithin10y);
    f.fraction = Math.min(years / R.consistency.fullYears, 1) * mult;
    f.value = years;
    f.details = { consecutiveYears: years, historyAvailableYears: round(historyYears, 1), cuts, suspensions, multiplier: mult };
    if (historyYears < years + 0.5 && years < R.consistency.fullYears) f.note = 'Streak may be longer than the dividend history the data provider returned.';
    if (recentCut.length) out.flags.push({ level: 'bad', text: `Dividend cut on ${recentCut.at(-1).date} (${(recentCut.at(-1).change * 100).toFixed(1)}%)` });
    f.rule = `Consecutive calendar years with a regular payment ÷ ${R.consistency.fullYears} (capped at 1). Multiplied by ${R.consistency.cutWithin3y} if cut within 3 yrs, ${R.consistency.cutWithin10y} if cut within 10 yrs, ${R.consistency.suspensionWithin10y} if suspended within 10 yrs.`;
    out.factors.push(f);
  }

  // 5. Growth --------------------------------------------------------------------
  {
    const f = { key: 'growth', weight: W.growth };
    const g = {};
    for (const [k, n] of [['y1', 1], ['y3', 3], ['y5', 5]]) {
      const then = addDays(asOf, -365 * n);
      const r0 = runRate(regs, then, inferFrequency(regs, then) || freq);
      g[k] = r0 ? cagr(r0, rr, n) : null;
    }
    const M = R.growth.mix;
    const avail = Object.keys(M).filter((k) => g[k] != null);
    if (!avail.length) { f.fraction = null; out.missing.push('dividend history ≥ 1 year'); }
    else {
      f.fraction = Object.keys(M).reduce((s, k) => s + (g[k] == null ? 0 : ramp(g[k], R.growth.zero, R.growth.full)) * M[k], 0);
      f.value = g.y5 ?? g.y3 ?? g.y1;
      const bases = new Set(regs.filter(d => d.exDate <= asOf).map(d => d.splitAdjusted ?? null));
      const splitAdjusted = bases.size === 1 ? [...bases][0] : null;
      f.details = { growth1y: round(g.y1, 4), growth3y: round(g.y3, 4), growth5y: round(g.y5, 4), splitAdjusted, basis: 'Annualized regular run-rate (latest payment × frequency)' };
      f.rule = `CAGR of regular dividend per share: 1-yr ${M.y1 * 100}%, 3-yr ${M.y3 * 100}%, 5-yr ${M.y5 * 100}% of the factor. ≤${R.growth.zero * 100}% → 0, ≥${R.growth.full * 100}%/yr → full.`;
    }
    out.factors.push(f);
  }

  // Totals ---------------------------------------------------------------
  const sumW = Object.values(W).reduce((a, b) => a + b, 0);
  for (const f of out.factors) {
    Object.assign(f, { label: FACTOR_LABELS[f.key].en, ask: FACTOR_LABELS[f.key].ask });
    f.available = f.fraction != null;
    f.points = f.available ? round(f.fraction * f.weight, 2) : 0;
  }
  out.rawPoints = round(out.factors.reduce((a, f) => a + f.points, 0), 2);
  out.maxPoints = sumW;
  out.score = round((out.rawPoints / sumW) * 100, 1);
  const missingRequired = out.factors.filter((f) => !f.available && cfg.minRequired.includes(f.key)).map((f) => f.key);
  out.qualifies = !missingRequired.length && out.score >= cfg.minScore;
  out.reason = missingRequired.length ? `Missing required data: ${missingRequired.join(', ')}` : out.score < cfg.minScore ? `Score ${out.score} below minimum ${cfg.minScore}` : null;
  out.metrics = { yield: out.factors[0].value, payoutEarnings: out.factors[1].details?.earningsPayout, payoutFcf: out.factors[1].details?.fcfPayout, consecutiveYears: out.factors[3].value, growth5y: out.factors[4].details?.growth5y };
  return out;
}
