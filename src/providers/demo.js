// DEMO provider — deterministic SYNTHETIC data. Numbers are generated from archetypes, not real company figures.
// The UI shows a "DEMO DATA" banner on every page whenever this provider is active.
//
// Demo time: the demo clock starts DEMO_START_OFFSET trading days before the real last session and moves forward
// one trading day per refresh, so the "What changed?" feed and pick-performance tracking have something to show.
// Scripted events (below) fire on specific demo days to exercise dividend cuts, guidance raises, contracts, etc.
import { rng, iso, toDate, DAY, addDays, round } from '../util.js';
import { isTradingDay, nextTradingDay } from '../calendar.js';

const SERIES_START = '2024-06-03';

// Archetype per ticker: rev growth, op margin, gross margin, yield, div growth, years paying, capex % rev,
// net debt / FCF, EV / FCF multiple, annual price drift, annual vol, revenue $B.
// Values are rough, rounded archetypes for demonstration — NOT the companies' reported figures.
const A = (g, om, gm, y, dg, yrs, cx, lev, mult, mu, vol, rev) => ({ g, om, gm, y, dg, yrs, cx, lev, mult, mu, vol, rev });
const ARCH = {
  AAPL: A(.05, .30, .45, .005, .05, 13, .03, .3, 32, .12, .25, 390), MSFT: A(.14, .44, .69, .008, .10, 22, .14, 0, 38, .15, .24, 260),
  NVDA: A(.60, .58, .74, .0003, .05, 12, .02, 0, 45, .35, .50, 150), AVGO: A(.30, .40, .76, .013, .14, 15, .02, 1.6, 40, .28, .40, 60),
  TXN: A(.02, .35, .58, .028, .05, 22, .25, 1.0, 38, .06, .30, 17), CSCO: A(.04, .24, .64, .027, .03, 15, .02, .4, 17, .08, .22, 56),
  NOW: A(.21, .14, .79, 0, 0, 0, .06, 0, 50, .18, .32, 12), CRWD: A(.26, .02, .75, 0, 0, 0, .06, 0, 85, .22, .45, 4.5),
  ADP: A(.07, .26, .47, .02, .11, 25, .03, .2, 30, .09, .18, 20), GOOGL: A(.12, .32, .58, .004, .05, 2, .14, 0, 28, .16, .28, 380),
  META: A(.18, .40, .81, .003, .05, 2, .30, 0, 30, .20, .35, 180), AMZN: A(.11, .11, .49, 0, 0, 0, .14, .2, 45, .15, .30, 680),
  HD: A(.04, .14, .33, .024, .08, 25, .02, 2.8, 26, .06, .22, 160), LOW: A(.01, .12, .33, .02, .10, 25, .02, 3.0, 22, .05, .24, 84),
  MCD: A(.04, .45, .57, .024, .07, 25, .11, 3.5, 30, .06, .18, 26), NKE: A(-.04, .09, .43, .025, .09, 23, .02, .5, 30, -.08, .34, 48),
  COST: A(.08, .035, .13, .005, .12, 20, .02, 0, 55, .14, .20, 270), PG: A(.03, .24, .51, .025, .06, 25, .05, 1.6, 26, .05, .16, 84),
  KO: A(.04, .29, .61, .029, .05, 25, .04, 2.4, 30, .05, .15, 47), PEP: A(.02, .14, .55, .036, .07, 25, .06, 3.0, 24, -.02, .18, 92),
  JNJ: A(.04, .26, .69, .031, .05, 25, .05, .9, 22, .05, .17, 90), ABBV: A(.06, .30, .70, .034, .06, 12, .02, 3.2, 18, .10, .24, 58),
  MRK: A(.03, .32, .76, .038, .06, 14, .07, 1.2, 14, -.05, .24, 64), UNH: A(.06, .05, .22, .03, .09, 16, .02, 1.6, 20, -.10, .38, 420),
  CAT: A(.03, .20, .35, .016, .08, 25, .03, 2.0, 30, .14, .30, 66), UNP: A(.02, .40, .60, .024, .07, 25, .14, 3.0, 26, .05, .22, 24),
  LMT: A(.03, .11, .11, .029, .06, 22, .03, 2.4, 22, .04, .20, 72), XOM: A(.00, .13, .30, .036, .03, 25, .08, .6, 15, .03, .24, 340),
  CVX: A(-.01, .12, .38, .045, .06, 25, .09, .8, 16, .01, .25, 195), NEE: A(.05, .30, .62, .029, .10, 25, .50, 9.0, 40, .06, .24, 25),
  JPM: A(.06, .40, .95, .021, .10, 14, .02, 0, 14, .14, .22, 170), O: A(.10, .45, .92, .055, .03, 25, .05, 6.0, 20, .02, .20, 5.3),
  // discovery universe
  VRT: A(.20, .17, .37, .001, .2, 2, .03, 1.0, 45, .25, .50, 9), ETN: A(.08, .19, .38, .011, .08, 25, .03, 1.4, 34, .14, .28, 26),
  POWL: A(.25, .16, .28, 0.006, .0, 12, .02, 0, 18, .28, .55, 1.1), FLNC: A(.30, -.02, .12, 0, 0, 0, .01, 0, 90, .05, .75, 2.8),
  EOSE: A(.60, -2.0, -.6, 0, 0, 0, .25, 0, 0, .05, .95, .05), LLY: A(.30, .40, .81, .007, .15, 25, .15, 1.0, 60, .20, .30, 50),
  NVO: A(.20, .44, .84, .02, .15, 25, .20, .5, 25, -.15, .35, 42), VKTX: A(0, -50, 0, 0, 0, 0, 0, 0, 0, .05, .80, .001),
  RKLB: A(.45, -.40, .28, 0, 0, 0, .15, 0, 0, .40, .75, .55), ASTS: A(0, -40, 0, 0, 0, 0, 5, 0, 0, .40, .95, .005),
  IRDM: A(.06, .25, .70, .018, .08, 3, .10, 4.0, 16, -.05, .32, .85), CEG: A(.08, .18, .35, .006, .25, 4, .12, 1.4, 35, .25, .40, 24),
  BWXT: A(.10, .15, .25, .009, .08, 10, .07, 1.5, 32, .18, .28, 2.9), OKLO: A(0, -100, 0, 0, 0, 0, 2, 0, 0, .40, .95, .001),
  ZS: A(.24, .00, .78, 0, 0, 0, .06, 0, 60, .12, .40, 2.6), OKTA: A(.12, .03, .76, 0, 0, 0, .01, 0, 30, .05, .38, 2.7),
  SPY: A(0, 0, 0, .013, .05, 25, 0, 0, 0, .10, .16, 0),
};
const ETFS = { XLK: [.14, .24], XLC: [.12, .22], XLY: [.08, .22], XLP: [.04, .13], XLV: [.03, .16], XLI: [.09, .18], XLE: [.02, .24], XLU: [.06, .17], XLF: [.11, .19], XLRE: [.02, .20], XLB: [.04, .19] };

/** Scripted events keyed by demo day index (0 = first refresh). Effects apply to all dates ≥ that day. */
export const SCRIPT = [
  { day: 2, ticker: 'NKE', type: 'dividend_cut', cut: 0.5, title: 'Board reduces quarterly dividend by 50% (synthetic demo event)' },
  { day: 3, ticker: 'CAT', type: 'guidance_change', guidance: 'raised', surprise: 0.12, title: 'Q results beat; full-year outlook raised (synthetic demo event)' },
  { day: 4, ticker: 'LMT', type: 'major_contract', title: '8-K Item 1.01: multi-year production contract (synthetic demo event)' },
  { day: 5, ticker: 'PEP', type: 'price_shock', move: -0.16, title: 'Shares fall 16% on volume worries; dividend unchanged (synthetic demo event)' },
  { day: 6, ticker: 'ABBV', type: 'earnings_surprise', surprise: -0.08, guidance: 'lowered', title: 'EPS miss and lowered guidance (synthetic demo event)' },
];

const cache = new Map();
function priceSeries(t, end, script, dayDates) {
  const key = `${t}|${end}|${script.length}`;
  if (cache.has(key)) return cache.get(key);
  const a = ARCH[t] || (ETFS[t] ? { mu: ETFS[t][0], vol: ETFS[t][1], rev: 0 } : { mu: .08, vol: .3, rev: 1 });
  const r = rng(`px:${t}`);
  const hist = [];
  let p = 20 + r() * 300;
  const surge = r() < 0.3; // some names get a recent volume surge
  for (let d = SERIES_START; d <= end; d = nextTradingDay(d)) {
    if (!isTradingDay(d)) continue;
    const dt = 1 / 252;
    let shock = (a.mu - a.vol ** 2 / 2) * dt + a.vol * Math.sqrt(dt) * r.normal();
    for (const ev of script) if (ev.ticker === t && ev.type === 'price_shock' && dayDates[ev.day] === d) shock += Math.log(1 + ev.move);
    for (const ev of script) if (ev.ticker === t && ['guidance_change', 'earnings_surprise'].includes(ev.type) && dayDates[ev.day] === d) shock += ev.surprise * 0.6;
    const o = p; p = p * Math.exp(shock);
    const range = Math.abs(r.normal()) * a.vol * Math.sqrt(dt) * p * 0.8;
    const baseVol = (a.rev ? 2e6 + a.rev * 4e4 : 6e7) * (0.6 + r() * 0.8);
    hist.push({ d, o: round(o, 2), c: round(p, 2), h: round(Math.max(o, p) + range / 2, 2), l: round(Math.min(o, p) - range / 2, 2), v: Math.round(baseVol) });
  }
  if (surge) for (let i = Math.max(0, hist.length - 15); i < hist.length; i++) hist[i].v = Math.round(hist[i].v * 1.7);
  cache.set(key, hist);
  return hist;
}

function dividendsFor(t, a, hist, asOf, script, dayDates) {
  if (!a.y) return [];
  const r = rng(`div:${t}`);
  const p0 = hist.find((x) => x.d >= '2025-01-02')?.c ?? hist[0].c;
  const freq = t === 'O' ? 12 : 4;
  const current = (a.y * p0) / freq;
  const out = [];
  const startYear = Number(asOf.slice(0, 4)) - a.yrs;
  const months = freq === 12 ? [...Array(12).keys()] : [1, 4, 7, 10];
  const cut = script.find((e) => e.ticker === t && e.type === 'dividend_cut');
  for (let y = startYear; y <= Number(asOf.slice(0, 4)); y++) {
    const yearsBack = 2025 - y;
    const amt = current / (1 + a.dg) ** yearsBack;
    for (const m of months) {
      const ex = iso(Date.UTC(y, m, 8 + Math.floor(r() * 10)));
      if (ex > asOf) continue;
      let amount = round(amt, 4);
      if (cut && dayDates[cut.day] && ex >= dayDates[cut.day]) amount = round(amt * (1 - cut.cut), 4);
      out.push({ exDate: ex, payDate: addDays(ex, 21), amount, kind: 'regular', label: freq === 12 ? 'Monthly' : 'Quarterly' });
    }
  }
  // the cut is announced on its demo day; make sure a post-cut payment exists on that day
  if (cut && dayDates[cut.day] && dayDates[cut.day] <= asOf) {
    const last = out.at(-1);
    if (last.exDate < dayDates[cut.day]) out.push({ exDate: dayDates[cut.day], payDate: addDays(dayDates[cut.day], 21), amount: round(last.amount * (1 - cut.cut), 4), kind: 'regular', label: 'Quarterly' });
  }
  if (t === 'COST') out.push({ exDate: '2024-12-27', payDate: '2025-01-17', amount: 15, kind: 'special', label: 'Special' });
  return out;
}

export function demoSnapshot(entry, asOf, ctx) {
  const { ticker: t } = entry;
  const a = ARCH[t] || A(.05, .1, .4, 0, 0, 0, .05, 1, 20, .06, .3, 1);
  const script = SCRIPT.filter((e) => ctx.dayDates[e.day] && ctx.dayDates[e.day] <= asOf);
  const hist = priceSeries(t, asOf, script, ctx.dayDates);
  const r = rng(`fin:${t}`);
  const last = hist.at(-1);
  const fyEnd = Number(asOf.slice(0, 4)) - 1;
  const annual = [];
  for (let k = 5; k >= 0; k--) {
    const fy = fyEnd - k;
    const rev = a.rev * 1e9 / (1 + a.g) ** k * (1 + r.normal() * 0.02);
    const gm = a.gm + r.normal() * 0.01, om = a.om + (k * -0.004) + r.normal() * 0.008;
    const oi = rev * om, ni = oi * 0.8;
    const capex = Math.max(rev * a.cx, 1e6);
    const ocf = Math.max(ni * 1.15 + rev * a.cx * 0.6, a.om < 0 ? oi * 0.9 : ni * 0.6);
    annual.push({ fy, revenue: rev, grossProfit: rev * gm, operatingIncome: oi, netIncome: ni, ocf, capex, rnd: ['Technology', 'Health Care'].includes(entry.sector) ? rev * 0.12 : null });
  }
  const L = annual.at(-1);
  const fcf = L.ocf - L.capex;
  // shares chosen once (from an early price) so market cap moves with the price afterwards
  const p0 = hist.find((x) => x.d >= '2025-01-02')?.c ?? hist[0].c;
  const targetCap = fcf > 0 && a.mult ? fcf * a.mult : Math.max(a.rev * 1e9 * 8, 3e9);
  const shares = targetCap / p0;
  const marketCap = shares * last.c;
  const netDebt = a.lev * Math.max(fcf, 0);
  const cash = Math.max(L.revenue * 0.12, a.om < 0 ? -fcf * (1.2 + r() * 2) : 1e8);
  const ttmScale = 1 + a.g * 0.5;
  const dividends = dividendsFor(t, a, hist, asOf, script, ctx.dayDates);
  const divTTM = dividends.filter((d) => d.kind === 'regular' && d.exDate > addDays(asOf, -365)).reduce((s, d) => s + d.amount, 0) * shares;
  for (const y of annual) y.dividendsPaid = a.y ? divTTM / (1 + a.dg) ** (fyEnd - y.fy + 0.5) : 0;
  const ttm = { revenue: L.revenue * ttmScale, operatingIncome: L.operatingIncome * ttmScale, netIncome: L.netIncome * ttmScale, ocf: L.ocf * ttmScale, capex: L.capex * ttmScale, dividendsPaid: divTTM };

  // earnings + events (same schema as the live catalyst feed; every demo event is marked synthetic)
  const er = rng(`earn:${t}:${asOf.slice(0, 7)}`);
  const lastEarn = addDays(asOf, -(5 + Math.floor(rng(`e:${t}`)() * 80)));
  let surprise = round(er.normal() * 0.05, 4);
  let lastDate = lastEarn;
  const evs = [];
  const DIR = { dividend_cut: -1, price_shock: null, major_contract: 1 };
  for (const ev of script) {
    if (ev.ticker !== t) continue;
    const d = ctx.dayDates[ev.day];
    if (ev.surprise != null) { surprise = ev.surprise; lastDate = d; }
    const base = { id: `demo-${t}-${ev.day}`, publishedAt: d, eventDate: d, title: ev.title, url: null, demo: true, verification: 'verified-text', sources: [{ label: 'Synthetic demo event', url: null }] };
    if (ev.guidance) evs.push({ ...base, type: ev.guidance === 'raised' ? 'guidance_raised' : 'guidance_lowered', direction: ev.guidance === 'raised' ? 1 : -1, material: true, quote: ev.title });
    else if (ev.type === 'major_contract') evs.push({ ...base, type: 'major_contract', direction: 1, material: true, amount: a.rev * 1e9 * 0.03, quote: 'Multi-year production contract valued at roughly 3% of annual revenue (synthetic).' });
    else evs.push({ ...base, type: ev.type, direction: DIR[ev.type] ?? null });
  }
  const nextEarn = tradingOnOrAfter(addDays(lastDate, 91));
  const cr = rng(`cat:${t}`);
  const confirmedNext = cr() < 0.35 && daysBetweenSafe(asOf, nextEarn) <= 45;
  const annDate = addDays(nextEarn, -21);
  if (confirmedNext && annDate <= asOf) evs.push({ id: `demo-${t}-earn-ann`, type: 'earnings_date', title: `Company announces it will report results on ${nextEarn} (synthetic)`, publishedAt: annDate, eventDate: nextEarn, verification: 'confirmed', direction: null, demo: true, url: null, sources: [{ label: 'Synthetic demo press release', url: null }] });
  else evs.push({ id: `demo-${t}-earn-est`, type: 'earnings_date', title: 'Next earnings report (provider estimate)', publishedAt: lastDate, eventDate: nextEarn, verification: 'estimated', direction: null, demo: true, url: null, sources: [{ label: 'Synthetic demo estimate', url: null }] });
  if (cr() < 0.2) evs.push({ id: `demo-${t}-iday`, type: 'investor_day', title: 'Investor day (company-scheduled, synthetic)', publishedAt: addDays(asOf, -10), eventDate: tradingOnOrAfter(addDays(asOf, 12 + Math.floor(cr() * 30))), verification: 'confirmed', direction: null, demo: true, url: null, sources: [{ label: 'Synthetic demo press release', url: null }] });
  const confirmed = evs.some((e) => e.type === 'earnings_date' && e.verification === 'confirmed');
  const fetchedAt = new Date().toISOString();
  const ok = (observedAt, extra = {}) => ({ status: 'ok', source: 'Synthetic demo data', observedAt, fetchedAt, note: null, basis: null, ...extra });
  const ttmEnd = lastQuarterEnd(asOf);

  return {
    ticker: t, name: entry.name || t, sector: entry.sector, industry: entry.industry, type: entry.type || 'operating', peers: entry.peers || [],
    demo: true, asOf, fetchedAt,
    price: { last: last.c, date: last.d, history: hist },
    marketCap, sharesOut: shares,
    balance: { totalDebt: netDebt + cash, cash, equity: L.revenue * 0.4, asOf: ttmEnd },
    financials: { annual, ttm, ttmEnd, ttmBasis: 'ttm', ttmNote: null, ttmDividend: ttm, ttmDividendEnd: ttmEnd, fiscalYearEnd: `${fyEnd}-12-31`, filedAt: `${fyEnd + 1}-02-15` },
    dividends,
    earnings: { last: { date: lastDate, epsActual: null, epsEstimate: null, surprisePct: surprise }, next: { date: nextEarn, status: confirmed ? 'confirmed' : 'estimated', confirmed } },
    events: evs,
    inputs: {
      prices: ok(last.d), dividends: dividends.length ? ok(dividends.at(-1).exDate) : { ...ok(null), status: 'empty', note: 'No dividends on record' },
      financials: ok(ttmEnd, { basis: 'ttm' }), dividendFinancials: ok(ttmEnd, { basis: 'ttm' }), balance: ok(ttmEnd, { basis: 'instant' }),
      marketCap: ok(last.d), catalysts: ok(asOf),
    },
    dataErrors: [],
    sources: [{ label: 'Synthetic demo data (no real source)', url: null, asOf }],
  };
}
function lastQuarterEnd(asOf) {
  const y = Number(asOf.slice(0, 4)), m = Number(asOf.slice(5, 7));
  const q = [[3, '03-31'], [6, '06-30'], [9, '09-30'], [12, '12-31']].filter(([mm]) => mm < m - 1 || (mm === m - 1)).at(-1);
  return q ? `${y}-${q[1]}` : `${y - 1}-12-31`;
}
const tradingOnOrAfter = (d) => (isTradingDay(d) ? d : nextTradingDay(d));
const daysBetweenSafe = (a, b) => Math.round((toDate(b) - toDate(a)) / DAY);

export function demoSeries(t, asOf, ctx) {
  const script = SCRIPT.filter((e) => ctx.dayDates[e.day] && ctx.dayDates[e.day] <= asOf);
  const hist = priceSeries(t, asOf, script, ctx.dayDates);
  const divs = t === 'SPY' ? dividendsFor('SPY', ARCH.SPY, hist, asOf, [], {}) : [];
  return { status: 'ok', history: hist, dividends: divs, dividendStatus: 'ok', source: 'Synthetic demo data', fetchedAt: new Date().toISOString() };
}

/** Synthetic theme evidence — every item is labeled DEMO and links to a real SEC full-text search for the theme keywords. */
export function demoThemeEvidence(theme, asOf) {
  const r = rng(`theme:${theme.id}`);
  const q = encodeURIComponent(theme.keywords[0].replaceAll('"', ''));
  const url = `https://efts.sec.gov/LATEST/search-index?q=${q}`;
  const ui = `https://www.sec.gov/edgar/search/#/q=${encodeURIComponent(theme.keywords[0])}`;
  const types = ['contracts', 'customer_spending', 'adoption', 'investment', 'falling_costs'];
  const n = 2 + Math.floor(r() * 4);
  const evidence = [...Array(n)].map((_, i) => ({ type: types[(i + Math.floor(r() * 5)) % 5], date: addDays(asOf, -Math.floor(r() * 500)), title: `DEMO placeholder — ${types[i % 5].replace('_', ' ')} evidence (replace with a sourced item)`, url: ui, demo: true }));
  const y = Number(asOf.slice(0, 4));
  const base = 40 + r() * 200, g = 0.05 + r() * 0.5;
  const byYear = { [y - 3]: Math.round(base), [y - 2]: Math.round(base * (1 + g)), [y - 1]: Math.round(base * (1 + g) ** 2) };
  const totals = { [y - 3]: 7000, [y - 2]: 7100, [y - 1]: 7050 };
  const share = Object.fromEntries(Object.keys(byYear).map((k) => [k, byYear[k] / totals[k]]));
  return { evidence, filingMentions: { status: 'ok', byYear, totals, share, url: ui, apiUrl: url, demo: true } };
}

/** Synthetic macro series for demo mode (labeled demo in the UI). */
export function demoMacro(asOf) {
  const r = rng(`macro:${asOf.slice(0, 7)}`);
  const mk = (base, vol) => { const out = []; let v = base; for (let i = 120; i >= 0; i--) { v = Math.max(0.1, v + r.normal() * vol); out.push({ d: addDays(asOf, -i), v: round(v, 2) }); } return out; };
  return { vix: mk(17, 0.6), curve: mk(0.4, 0.03), hy: mk(3.4, 0.04), source: { label: 'Synthetic demo macro data', url: null }, demo: true };
}
