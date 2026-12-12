// Valuation model: five-year forecast, unlevered free cash flow, DCF with perpetuity terminal value, enterprise-to-
// equity bridge, reverse DCF and sensitivities. Pure functions, shared by the server, the browser view, the tests and
// the Excel export, so every surface computes the same numbers.
//
// UFCF_t = EBIT_t × (1 − tax) + D&A_t − capex_t − ΔOWC_t
// Revenue_t = Revenue_{t−1} × (1 + g);  EBIT, D&A and capex are % of revenue;  OWC_t = owcPct × Revenue_t
// PV = Σ UFCF_t / (1 + WACC)^τ_t,  τ_t = years from the valuation date to the end of forecast year t
// TV = UFCF_5 × (1 + g_T) / (WACC − g_T), discounted at τ_5

const DAY = 86400000;
const yearsBetween = (a, b) => (new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / DAY / 365.25;
const addYears = (s, n) => { const x = new Date(`${s}T00:00:00Z`); x.setUTCFullYear(x.getUTCFullYear() + n); return x.toISOString().slice(0, 10); };

export const ASSUMPTION_KEYS = ['revenueGrowth', 'ebitMargin', 'taxRate', 'daPct', 'capexPct', 'owcPct', 'wacc', 'terminalGrowth'];
export const LABELS = {
  revenueGrowth: 'Revenue growth (years 1–5, per year)', ebitMargin: 'Operating margin', taxRate: 'Tax rate', daPct: 'D&A (% of revenue)',
  capexPct: 'Capital expenditures (% of revenue)', owcPct: 'Operating working capital (% of revenue)', wacc: 'WACC', terminalGrowth: 'Terminal growth',
};
/** Sensitivity ranges (± around the base value), in absolute percentage points. */
export const SENSITIVITY = { wacc: 0.01, terminalGrowth: 0.005, revenueGrowth: 0.02, ebitMargin: 0.015, taxRate: 0.02, capexPct: 0.005, daPct: 0.005, owcPct: 0.02 };

/**
 * base: { valuationDate, baseEnd, revenue, owc, cash, debt, otherClaims, shares, price }
 *   revenue/owc are the base-year (TTM) revenue and the operating working capital at baseEnd.
 * a: assumptions (decimals).
 */
export function runDcf(base, a) {
  if (!(a.wacc > a.terminalGrowth)) return { error: `WACC (${(a.wacc * 100).toFixed(2)}%) must exceed terminal growth (${(a.terminalGrowth * 100).toFixed(2)}%)` };
  const years = [];
  let rev = base.revenue, owcPrev = base.owc, pv = 0;
  for (let t = 1; t <= 5; t++) {
    rev *= 1 + a.revenueGrowth;
    const ebit = rev * a.ebitMargin, nopat = ebit * (1 - a.taxRate), da = rev * a.daPct, capex = rev * a.capexPct;
    const owc = rev * a.owcPct, dOwc = owc - owcPrev; owcPrev = owc;
    const ufcf = nopat + da - capex - dOwc;
    const end = addYears(base.baseEnd, t), tau = yearsBetween(base.valuationDate, end);
    const df = 1 / (1 + a.wacc) ** tau;
    pv += ufcf * df;
    years.push({ t, end, revenue: rev, ebit, nopat, da, capex, owc, dOwc, ufcf, tau, df, pv: ufcf * df });
  }
  const last = years[4];
  const tv = last.ufcf * (1 + a.terminalGrowth) / (a.wacc - a.terminalGrowth);
  const pvTv = tv * last.df;
  const ev = pv + pvTv;
  const equity = ev + base.cash - base.debt - base.otherClaims;
  const perShare = equity / base.shares;
  return { years, pvForecast: pv, tv, pvTv, ev, tvShare: pvTv / ev, equity, perShare, vsPrice: base.price ? perShare / base.price - 1 : null };
}

/** Constant revenue growth (years 1–5) that reproduces the observed price, other assumptions fixed. Bisection. */
export function reverseDcf(base, a, { lo = -0.20, hi = 0.40 } = {}) {
  const f = (g) => { const r = runDcf(base, { ...a, revenueGrowth: g }); return r.error ? NaN : r.perShare - base.price; };
  const flo = f(lo), fhi = f(hi);
  const range = { lo, hi, valueAtLo: flo + base.price, valueAtHi: fhi + base.price };
  if (!Number.isFinite(flo) || !Number.isFinite(fhi)) return { solved: false, range, reason: 'The model is undefined in this range (WACC must exceed terminal growth).' };
  if (flo * fhi > 0) {
    const why = flo > 0
      ? `Even at ${(lo * 100).toFixed(0)}% growth a year the model values the shares above the price ($${range.valueAtLo.toFixed(2)} vs $${base.price.toFixed(2)}): the price implies a weaker business than the margin, reinvestment and WACC assumptions describe.`
      : `Even at ${(hi * 100).toFixed(0)}% growth a year the model values the shares below the price ($${range.valueAtHi.toFixed(2)} vs $${base.price.toFixed(2)}): growth alone cannot justify the price under these margins and this WACC.`;
    return { solved: false, range, reason: why };
  }
  let a0 = lo, b0 = hi, fa = flo;
  for (let i = 0; i < 200; i++) {
    const m = (a0 + b0) / 2, fm = f(m);
    if (Math.abs(fm) < 1e-9 || b0 - a0 < 1e-14) { a0 = b0 = m; break; }
    if (fa * fm <= 0) b0 = m; else { a0 = m; fa = fm; }
  }
  const g = (a0 + b0) / 2;
  const check = runDcf(base, { ...a, revenueGrowth: g });
  return { solved: true, growth: g, range, check: { perShare: check.perShare, price: base.price, diff: check.perShare - base.price, withinOneCent: Math.abs(check.perShare - base.price) < 0.01 } };
}

/** One-at-a-time sensitivity over the specified ranges; sorted by swing in value per share. */
export function sensitivities(base, a, ranges = SENSITIVITY) {
  const baseVal = runDcf(base, a).perShare;
  const rows = [];
  for (const [k, d] of Object.entries(ranges)) {
    const lo = runDcf(base, { ...a, [k]: a[k] - d }), hi = runDcf(base, { ...a, [k]: a[k] + d });
    if (lo.error || hi.error) { rows.push({ key: k, label: LABELS[k], delta: d, error: lo.error || hi.error }); continue; }
    rows.push({ key: k, label: LABELS[k], delta: d, low: { input: a[k] - d, perShare: lo.perShare }, high: { input: a[k] + d, perShare: hi.perShare }, swing: Math.abs(hi.perShare - lo.perShare), base: baseVal });
  }
  return rows.sort((x, y) => (y.swing ?? -1) - (x.swing ?? -1));
}

/** Two-way grid (e.g. WACC × terminal growth) of value per share. */
export function grid(base, a, kx, xs, ky, ys) {
  return ys.map((y) => xs.map((x) => { const r = runDcf(base, { ...a, [kx]: x, [ky]: y }); return r.error ? null : r.perShare; }));
}

/** CAPM cost of equity and WACC from components. */
export function waccFrom({ riskFree, beta, erp, preTaxCostOfDebt, taxRate, marketCap, debt }) {
  const ke = riskFree + beta * erp, kd = preTaxCostOfDebt * (1 - taxRate);
  const wE = marketCap / (marketCap + debt), wD = 1 - wE;
  return { costOfEquity: ke, afterTaxCostOfDebt: kd, weightEquity: wE, weightDebt: wD, wacc: wE * ke + wD * kd };
}

/** OLS beta of weekly returns (Friday-to-Friday closes on common dates) against the benchmark. */
export function weeklyBeta(stock, bench, { weeks = 104, asOf } = {}) {
  const fri = (h) => { const m = new Map(); for (const b of h) { if (asOf && b.d > asOf) continue; const dt = new Date(`${b.d}T00:00:00Z`); const wk = Math.floor((dt.getTime() / DAY + 3) / 7); m.set(wk, b); } return m; };
  const s = fri(stock), m = fri(bench);
  const wks = [...s.keys()].filter((w) => m.has(w)).sort((x, y) => x - y).slice(-(weeks + 1));
  const rs = [], rm = [];
  for (let i = 1; i < wks.length; i++) { rs.push(s.get(wks[i]).c / s.get(wks[i - 1]).c - 1); rm.push(m.get(wks[i]).c / m.get(wks[i - 1]).c - 1); }
  const n = rs.length; if (n < 30) return null;
  const mx = rm.reduce((a, x) => a + x, 0) / n, my = rs.reduce((a, x) => a + x, 0) / n;
  let cov = 0, vx = 0; for (let i = 0; i < n; i++) { cov += (rm[i] - mx) * (rs[i] - my); vx += (rm[i] - mx) ** 2; }
  return { beta: cov / vx, n, from: s.get(wks[0]).d, to: s.get(wks.at(-1)).d };
}
