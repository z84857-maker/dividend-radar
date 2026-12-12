// Analyst-grade stock analytics for the stock detail page. Pure functions over a normalized snapshot.
import { round, cagr, sma, mean, stdev } from './util.js';
import { impliedGrowth } from './scoring/longTerm.js';
import { regularDivs } from './scoring/dividend.js';

const closeAtOrBefore = (h, d) => { let b = null; for (const x of h) { if (x.d <= d) b = x; else break; } return b; };
const daysBack = (d, n) => new Date(new Date(`${d}T00:00:00Z`).getTime() - n * 864e5).toISOString().slice(0, 10);

export function rsi(h, n = 14) {
  if (h.length < n + 1) return null;
  let g = 0, l = 0;
  for (let i = h.length - n; i < h.length; i++) { const d = h[i].c - h[i - 1].c; if (d > 0) g += d; else l -= d; }
  if (l === 0) return 100;
  return round(100 - 100 / (1 + g / l), 1);
}

function dailyReturns(h) { const r = new Map(); for (let i = 1; i < h.length; i++) r.set(h[i].d, h[i].c / h[i - 1].c - 1); return r; }

export function betaVs(h, bench, days = 252) {
  const a = dailyReturns(h.slice(-days - 1)), b = dailyReturns(bench.slice(-days - 1));
  const xs = [], ys = [];
  for (const [d, r] of a) if (b.has(d)) { xs.push(b.get(d)); ys.push(r); }
  if (xs.length < 60) return { beta: null, corr: null, n: xs.length };
  const mx = mean(xs), my = mean(ys);
  let cov = 0, vx = 0, vy = 0;
  for (let i = 0; i < xs.length; i++) { cov += (xs[i] - mx) * (ys[i] - my); vx += (xs[i] - mx) ** 2; vy += (ys[i] - my) ** 2; }
  return { beta: round(cov / vx, 2), corr: round(cov / Math.sqrt(vx * vy), 2), n: xs.length };
}

export function maxDrawdown(h) {
  let peak = -Infinity, mdd = 0;
  for (const x of h) { peak = Math.max(peak, x.c); mdd = Math.min(mdd, x.c / peak - 1); }
  return round(mdd, 4);
}

export function stockAnalytics(s, spy = [], cfg) {
  const h = s.price?.history || [];
  const lastBar = h.at(-1);
  const out = { asOf: lastBar?.d };
  // ---------- price & technicals ----------
  if (h.length > 20) {
    const px = lastBar.c;
    const perf = {};
    for (const [k, n] of [['1D', 1], ['1W', 7], ['1M', 30], ['3M', 91], ['6M', 182], ['1Y', 365]]) {
      const p0 = n === 1 ? h.at(-2) : closeAtOrBefore(h, daysBack(lastBar.d, n));
      perf[k] = p0 && p0 !== lastBar ? round(px / p0.c - 1, 4) : null;
    }
    const y0 = closeAtOrBefore(h, `${Number(lastBar.d.slice(0, 4)) - 1}-12-31`);
    perf.YTD = y0 ? round(px / y0.c - 1, 4) : null;
    const relPerf = {};
    if (spy.length > 20) for (const [k, n] of [['1M', 30], ['3M', 91], ['6M', 182], ['1Y', 365]]) {
      const a = closeAtOrBefore(spy, daysBack(lastBar.d, n)), b = closeAtOrBefore(spy, lastBar.d);
      relPerf[k] = a && b && perf[k] != null ? round(perf[k] - (b.c / a.c - 1), 4) : null;
    }
    const yr = h.filter((x) => x.d >= daysBack(lastBar.d, 365));
    const hi = Math.max(...yr.map((x) => x.h ?? x.c)), lo = Math.min(...yr.map((x) => x.l ?? x.c));
    const ma50 = sma(h, 50), ma200 = sma(h, 200);
    const rets = []; for (let i = Math.max(1, h.length - 60); i < h.length; i++) rets.push(Math.log(h[i].c / h[i - 1].c));
    const vol = (n) => { const r = rets.slice(-n); return r.length > 5 ? round(stdev(r) * Math.sqrt(252), 4) : null; };
    const adv = mean(h.slice(-20).map((x) => x.v * x.c));
    out.price = {
      last: px, date: lastBar.d, perf, relPerf, high52: hi, low52: lo, fromHigh: round(px / hi - 1, 4), fromLow: round(px / lo - 1, 4),
      ma50: round(ma50, 2), ma200: round(ma200, 2), vs50: ma50 ? round(px / ma50 - 1, 4) : null, vs200: ma200 ? round(px / ma200 - 1, 4) : null,
      goldenCross: ma50 && ma200 ? ma50 > ma200 : null, rsi14: rsi(h), vol20: vol(20), vol60: vol(60),
      ...betaVs(h, spy), maxDrawdown1y: maxDrawdown(yr), avgDollarVolume20d: adv ? Math.round(adv) : null,
    };
  }
  // ---------- fundamentals ----------
  const annual = (s.financials?.annual || []).slice().sort((a, b) => a.fy - b.fy);
  const ttm = s.financials?.ttm || {};
  const rows = annual.map((a, i) => {
    const prev = annual[i - 1];
    const fcf = a.ocf != null && a.capex != null ? a.ocf - a.capex : null;
    return { period: `FY${a.fy}`, revenue: a.revenue, revenueYoY: prev?.revenue && a.revenue ? round(a.revenue / prev.revenue - 1, 4) : null,
      grossMargin: a.grossProfit != null && a.revenue ? round(a.grossProfit / a.revenue, 4) : null, opMargin: a.operatingIncome != null && a.revenue ? round(a.operatingIncome / a.revenue, 4) : null,
      netMargin: a.netIncome != null && a.revenue ? round(a.netIncome / a.revenue, 4) : null, netIncome: a.netIncome, ocf: a.ocf, capex: a.capex, fcf, fcfMargin: fcf != null && a.revenue ? round(fcf / a.revenue, 4) : null,
      dividendsPaid: a.dividendsPaid ?? null, payoutFcf: fcf > 0 && a.dividendsPaid ? round(a.dividendsPaid / fcf, 4) : null };
  });
  const fcfT = ttm.ocf != null && ttm.capex != null ? ttm.ocf - ttm.capex : null;
  if (ttm.revenue != null) rows.push({ period: 'TTM', revenue: ttm.revenue, revenueYoY: null, grossMargin: null, opMargin: ttm.operatingIncome != null ? round(ttm.operatingIncome / ttm.revenue, 4) : null,
    netMargin: ttm.netIncome != null ? round(ttm.netIncome / ttm.revenue, 4) : null, netIncome: ttm.netIncome, ocf: ttm.ocf, capex: ttm.capex, fcf: fcfT, fcfMargin: fcfT != null ? round(fcfT / ttm.revenue, 4) : null,
    dividendsPaid: ttm.dividendsPaid ?? null, payoutFcf: fcfT > 0 && ttm.dividendsPaid ? round(ttm.dividendsPaid / fcfT, 4) : null });
  out.fundamentals = rows;
  const n = annual.length;
  const g = (k, yrs) => (n > yrs ? cagr(annual[n - 1 - yrs][k], annual[n - 1][k], yrs) : null);
  out.growth = { revenue3y: round(g('revenue', 3), 4), revenue5y: round(g('revenue', 5), 4), netIncome3y: round(g('netIncome', 3), 4),
    fcf3y: n > 3 && [annual[n - 4], annual[n - 1]].every((a) => a.ocf != null && a.capex != null) ? round(cagr(annual[n - 4].ocf - annual[n - 4].capex, annual[n - 1].ocf - annual[n - 1].capex, 3), 4) : null };

  // ---------- valuation ----------
  const mcap = s.marketCap, debt = s.balance?.totalDebt ?? null, cash = s.balance?.cash ?? null, equity = s.balance?.equity ?? null;
  const ev = mcap != null ? mcap + (debt ?? 0) - (cash ?? 0) : null;
  const ni = ttm.netIncome, rev = ttm.revenue, ebit = ttm.operatingIncome;
  const regs = regularDivs(s.dividends || []);
  const divTTM = regs.filter((d) => lastBar && d.exDate > daysBack(lastBar.d, 365)).reduce((a, d) => a + d.amount, 0);
  const V = cfg?.longTerm?.rules?.valuation || { discountRate: 0.09, terminalGrowth: 0.03, years: 10 };
  const sens = [];
  if (ev > 0 && fcfT > 0) for (const r of [0.08, 0.09, 0.10, 0.11]) sens.push({ r, cells: [0.02, 0.03, 0.04].map((gt) => ({ gt, g: round(impliedGrowth(ev, fcfT, r, gt, V.years), 4) })) });
  out.valuation = {
    marketCap: mcap, enterpriseValue: ev, netDebt: debt != null && cash != null ? debt - cash : null,
    pe: mcap && ni > 0 ? round(mcap / ni, 1) : null, ps: mcap && rev > 0 ? round(mcap / rev, 2) : null,
    evSales: ev && rev > 0 ? round(ev / rev, 2) : null, evEbit: ev && ebit > 0 ? round(ev / ebit, 1) : null,
    pfcf: mcap && fcfT > 0 ? round(mcap / fcfT, 1) : null, fcfYield: mcap && fcfT != null ? round(fcfT / mcap, 4) : null,
    earningsYield: mcap && ni != null ? round(ni / mcap, 4) : null, divYieldTTM: lastBar && divTTM ? round(divTTM / lastBar.c, 4) : null,
    impliedGrowth: ev > 0 && fcfT > 0 ? round(impliedGrowth(ev, fcfT, V.discountRate, V.terminalGrowth, V.years), 4) : null,
    reverseDcf: { years: V.years, base: { r: V.discountRate, gt: V.terminalGrowth }, sensitivity: sens },
  };
  // ---------- quality & balance sheet ----------
  const nopat = ebit != null ? ebit * (1 - 0.21) : null, ic = equity != null && debt != null && cash != null ? equity + debt - cash : null;
  out.quality = {
    roe: ni != null && equity > 0 ? round(ni / equity, 4) : null, roic: nopat != null && ic > 0 ? round(nopat / ic, 4) : null,
    netDebtToFcf: fcfT > 0 && debt != null && cash != null ? round((debt - cash) / fcfT, 2) : null,
    netDebtToEbit: ebit > 0 && debt != null && cash != null ? round((debt - cash) / ebit, 2) : null,
    debtToEquity: equity > 0 && debt != null ? round(debt / equity, 2) : null,
    cashConversion: ttm.ocf != null && ni > 0 ? round(ttm.ocf / ni, 2) : null, capexToRevenue: ttm.capex != null && rev > 0 ? round(ttm.capex / rev, 4) : null,
  };
  // ---------- dividend history (annual, regular only) ----------
  const byYear = {};
  for (const d of regs) byYear[d.exDate.slice(0, 4)] = (byYear[d.exDate.slice(0, 4)] || 0) + d.amount;
  out.dividendHistory = Object.entries(byYear).sort().map(([y, v]) => ({ year: y, dps: round(v, 4) }));
  return out;
}
