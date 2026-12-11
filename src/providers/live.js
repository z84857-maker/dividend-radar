// LIVE provider — SEC EDGAR (financials, 8-K events, filing-mention counts) + Financial Modeling Prep (prices,
// dividends, profile, earnings, news). Requires FMP_API_KEY and SEC_USER_AGENT. Responses are cached in data/cache.
//
// Design notes borrowed (MIT) from open-source projects:
//  - XBRL tag fallback chains and "print nothing rather than a wrong number" — dackclup/quantrank
//  - Special dividends are excluded only on an explicit label/frequency, never inferred from size —
//    tradermonty/claude-trading-skills (value-dividend-screener/dividend_history.py)
import fs from 'node:fs';
import path from 'node:path';
import { addDays, daysBetween, iso } from '../util.js';
import { yahooSeries } from './yahoo.js';
const useFmp = () => !!process.env.FMP_API_KEY;
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const num$ = (x) => Number(String(x ?? '').replace(/[$,]/g, ''));
const mdy = (x) => { const [m, d, y] = String(x).split('/'); return y ? `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` : null; };
async function nasdaq(pathq, ttl = 10) {
  const c = cached(`nasdaq_${pathq}`, ttl); if (!c.miss) return c;
  const res = await fetch(`https://api.nasdaq.com/api/quote/${pathq}`, { headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json, text/plain, */*', Origin: 'https://www.nasdaq.com', Referer: 'https://www.nasdaq.com/' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Nasdaq ${res.status}`);
  const j = await res.json();
  if (!j?.data) throw new Error(`Nasdaq: ${j?.status?.bCodeMessage?.[0]?.errorMessage || 'no data'}`);
  return c.save(j);
}
/** Free fallback when FMP's plan doesn't cover a symbol: Nasdaq.com's site API (unofficial). */
export async function nasdaqSeries(ticker, asOf, days = 560, etf = false) {
  const cls = etf ? 'etf' : 'stocks';
  const j = await nasdaq(`${encodeURIComponent(ticker)}/historical?assetclass=${cls}&fromdate=${addDays(asOf, -days)}&todate=${asOf}&limit=9999`);
  const history = (j.data.tradesTable?.rows || []).map((r) => ({ d: mdy(r.date), o: num$(r.open), h: num$(r.high), l: num$(r.low), c: num$(r.close), v: num$(r.volume) })).filter((x) => x.d && x.c > 0).sort((a, b) => (a.d < b.d ? -1 : 1));
  let dividends = [];
  try {
    const dj = await nasdaq(`${encodeURIComponent(ticker)}/dividends?assetclass=${cls}`, 24);
    dividends = (dj.data.dividends?.rows || []).filter((r) => num$(r.amount) > 0).map((r) => ({ exDate: mdy(r.exOrEffDate), amount: num$(r.amount), kind: /special|extra/i.test(r.type || '') ? 'special' : 'regular', label: r.type || null })).filter((d) => d.exDate).sort((a, b) => (a.exDate < b.exDate ? -1 : 1));
  } catch { /* prices still useful */ }
  if (!history.length) throw new Error('Nasdaq: empty history');
  return { history, dividends, source: 'nasdaq' };
}
async function pricesFor(ticker, asOf, { etf = false, dividends = true, days = 560 } = {}) {
  const errs = [];
  if (useFmp()) {
    try {
      const [history, d] = await Promise.all([fmpHistory(ticker, asOf, days), dividends ? fmp('dividends', { symbol: ticker }, 12).catch(() => []) : []]);
      if (history.length) return { history, dividends: normalizeDividends(d), source: 'fmp' };
    } catch (e) { errs.push(e.message); }
  }
  try { return await nasdaqSeries(ticker, asOf, days, etf); } catch (e) { errs.push(e.message); }
  try { const y = await yahooSeries(ticker, asOf); return { ...y, source: 'yahoo' }; } catch (e) { errs.push(e.message); }
  throw new Error(errs.join(' · '));
}

const CACHE = path.resolve('data/cache');
const FMP = 'https://financialmodelingprep.com/stable';
const SEC_DATA = 'https://data.sec.gov';

function cached(key, ttlHours) {
  const f = path.join(CACHE, key.replace(/[^a-z0-9._-]/gi, '_') + '.json');
  if (fs.existsSync(f) && (Date.now() - fs.statSync(f).mtimeMs) / 3.6e6 < ttlHours) return JSON.parse(fs.readFileSync(f, 'utf8'));
  return { miss: true, save: (v) => { fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); return v; } };
}

let secLast = 0;
async function secGet(url, ttl = 20) {
  const c = cached(url, ttl); if (!c.miss) return c;
  const wait = 120 - (Date.now() - secLast); if (wait > 0) await new Promise((r) => setTimeout(r, wait)); // ≤ 10 req/s
  secLast = Date.now();
  const res = await fetch(url, { headers: { 'User-Agent': process.env.SEC_USER_AGENT, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`SEC ${res.status} ${url}`);
  return c.save(await res.json());
}
async function fmp(endpoint, params = {}, ttl = 12) {
  const qs = new URLSearchParams({ ...params, apikey: process.env.FMP_API_KEY });
  const url = `${FMP}/${endpoint}?${qs}`;
  const c = cached(`fmp_${endpoint}_${JSON.stringify(params)}`, ttl); if (!c.miss) return c;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`FMP ${res.status} ${endpoint}${res.status === 402 || res.status === 403 ? ' (not in your FMP plan)' : res.status === 429 ? ' (daily limit reached)' : ''}`);
  const j = await res.json();
  if (j && !Array.isArray(j) && j['Error Message']) throw new Error(`FMP: ${j['Error Message'].slice(0, 120)}`);
  return c.save(j);
}

// ---------------- SEC: CIK map, company facts, TTM ----------------
let cikMap = null;
export async function cikFor(ticker) {
  if (!cikMap) {
    const j = await secGet('https://www.sec.gov/files/company_tickers.json', 24 * 7);
    cikMap = Object.fromEntries(Object.values(j).map((x) => [x.ticker.toUpperCase(), String(x.cik_str).padStart(10, '0')]));
  }
  return cikMap[ticker.toUpperCase().replace('.', '-')] || null;
}

export const TAGS = {
  revenue: ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueNet'],
  grossProfit: ['GrossProfit'],
  operatingIncome: ['OperatingIncomeLoss', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments'],
  netIncome: ['NetIncomeLoss', 'ProfitLoss'],
  ocf: ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'],
  capex: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'],
  dividendsPaid: ['PaymentsOfDividendsCommonStock', 'PaymentsOfDividends', 'DividendsCommonStockCash', 'DividendsCommonStock', 'Dividends'],
  rnd: ['ResearchAndDevelopmentExpense'],
  // balance sheet (instant)
  totalDebt: ['LongTermDebt', 'LongTermDebtNoncurrent'],
  debtCurrent: ['LongTermDebtCurrent', 'DebtCurrent'],
  cash: ['CashAndCashEquivalentsAtCarryingValue', 'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents'],
  equity: ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'],
};
const INSTANT = new Set(['totalDebt', 'debtCurrent', 'cash', 'equity']);

/** Merge all candidate tags by period: for each period use the highest-priority tag that reports it,
 *  keeping the latest filing's value (restated). Avoids picking a tag the company stopped using years ago. */
export function factsFor(cf, key) {
  const byPeriod = new Map(), used = new Set();
  TAGS[key].forEach((tag, prio) => {
    for (const u of cf?.facts?.['us-gaap']?.[tag]?.units?.USD || []) {
      if (!['10-K', '10-Q', '10-K/A', '10-Q/A', '20-F', '40-F'].includes(u.form)) continue;
      const k = `${u.start || ''}|${u.end}`;
      const prev = byPeriod.get(k);
      if (!prev || prio < prev.prio || (prio === prev.prio && u.filed > prev.filed)) byPeriod.set(k, { ...u, prio, tag });
    }
  });
  if (!byPeriod.size) return null;
  const facts = [...byPeriod.values()];
  for (const f of facts) used.add(f.tag);
  return { tag: [...used].join(' + '), facts };
}
/** Annual dividends per share by fiscal-year end, split-consistent: each older 10-K is rescaled by its overlap with newer ones. */
export function annualDps(cf) {
  const units = ['CommonStockDividendsPerShareDeclared', 'CommonStockDividendsPerShareCashPaid'].flatMap((t) => cf?.facts?.['us-gaap']?.[t]?.units?.['USD/shares'] || []);
  const annualFacts = units.filter((u) => u.start && /10-K/.test(u.form) && daysBetween(u.start, u.end) >= 350 && daysBetween(u.start, u.end) <= 380 && u.val > 0);
  const filings = new Map();
  for (const u of annualFacts) { if (!filings.has(u.accn)) filings.set(u.accn, { filed: u.filed, vals: new Map() }); filings.get(u.accn).vals.set(u.end, u.val); }
  const adj = new Map();
  for (const f of [...filings.values()].sort((a, b) => (a.filed < b.filed ? 1 : -1))) {
    const overlap = [...f.vals.keys()].filter((e) => adj.has(e));
    let factor = 1;
    if (overlap.length) { const r = overlap.map((e) => adj.get(e) / f.vals.get(e)).sort((a, b) => a - b); factor = r[Math.floor(r.length / 2)]; }
    else if (adj.size) continue; // no bridge to newer data — skip rather than guess
    for (const [e, v] of f.vals) if (!adj.has(e)) adj.set(e, v * factor);
  }
  const out = [...adj.entries()].map(([end, dps]) => ({ end, dps })).sort((a, b) => (a.end < b.end ? -1 : 1));
  // current fiscal year so far: 3-month 10-Q values after the last annual period
  const lastEnd = out.at(-1)?.end || '0000';
  const q = new Map();
  for (const u of units) if (u.start && /10-Q/.test(u.form) && u.end > lastEnd && daysBetween(u.start, u.end) >= 80 && daysBetween(u.start, u.end) <= 100 && u.val > 0) q.set(u.end, u.val);
  out.quarters = [...q.entries()].map(([end, dps]) => ({ end, dps })).sort((a, b) => (a.end < b.end ? -1 : 1));
  return out;
}

/** Merge actual recent payments with SEC annual history (as 4 synthetic quarterly payments per older fiscal year). */
export function mergeDividendHistory(recent, dpsHistory) {
  const regs = recent.filter((d) => d.kind === 'regular');
  if (!dpsHistory?.length) return recent;
  let scale = 1;
  if (regs.length) {
    // calibrate SEC (as of the latest 10-K) to the provider's split-adjusted amounts using the latest overlapping fiscal year
    for (const y of dpsHistory.slice().reverse()) {
      const start = addDays(y.end, -365);
      const paid = regs.filter((d) => d.exDate > start && d.exDate <= y.end).reduce((a, d) => a + d.amount, 0);
      if (paid > 0) {
        // only treat a mismatch as a stock split when it matches a split-like ratio (a real dividend change is left alone)
        const r = paid / y.dps;
        const split = [2, 3, 4, 5, 8, 10, 15, 20, 1 / 2, 1 / 3, 1 / 4, 1 / 5, 1 / 10, 1 / 20].find((k) => Math.abs(r / k - 1) < 0.08);
        if (split) scale = split;
        break;
      }
    }
  }
  const cutoff = regs.length ? addDays(regs[0].exDate, -30) : '9999';
  const synth = [];
  for (const y of dpsHistory) for (const back of [270, 180, 90, 0]) {
    const d = addDays(y.end, -back);
    if (d < cutoff) synth.push({ exDate: d, amount: +(y.dps * scale / 4).toFixed(6), kind: 'regular', label: 'SEC 10-K annual DPS ÷ 4 (date approximate)', synthetic: true });
  }
  for (const qq of dpsHistory.quarters || []) if (qq.end < cutoff) synth.push({ exDate: qq.end, amount: +(qq.dps * scale).toFixed(6), kind: 'regular', label: 'SEC 10-Q quarterly DPS (date approximate)', synthetic: true });
  return [...synth, ...recent].sort((a, b) => (a.exDate < b.exDate ? -1 : 1));
}

const dur = (u) => (u.start ? daysBetween(u.start, u.end) : 0);

/** Annual (≈1-year duration) values by fiscal-year end, plus TTM = FY + YTD(current) − YTD(prior). Exported for tests. */
export function annualAndTTM(facts, instant = false) {
  if (!facts) return { annual: {}, ttm: null, latestEnd: null };
  if (instant) {
    const latest = facts.slice().sort((a, b) => (a.end < b.end ? 1 : -1))[0];
    const annual = {};
    for (const u of facts) if (u.fp === 'FY' || /10-K|20-F/.test(u.form)) annual[u.end.slice(0, 4)] = u.val;
    return { annual, ttm: latest?.val ?? null, latestEnd: latest?.end ?? null };
  }
  const years = facts.filter((u) => dur(u) >= 350 && dur(u) <= 380).sort((a, b) => (a.end < b.end ? -1 : 1));
  const annual = {};
  for (const u of years) annual[u.end.slice(0, 4)] = u.val;
  const fy = years.at(-1);
  if (!fy) return { annual, ttm: null, latestEnd: null };
  const ytd = facts.filter((u) => u.start && u.end > fy.end && dur(u) < 350 && u.start <= addDays(fy.end, 5)).sort((a, b) => (a.end < b.end ? -1 : 1)).at(-1);
  if (!ytd) return { annual, ttm: fy.val, latestEnd: fy.end };
  const priorEnd = addDays(ytd.end, -365);
  const prior = facts.find((u) => u.start && Math.abs(daysBetween(u.end, priorEnd)) <= 7 && Math.abs(dur(u) - dur(ytd)) <= 7);
  if (!prior) return { annual, ttm: fy.val, latestEnd: fy.end, note: 'prior-year YTD missing; TTM = last fiscal year' };
  return { annual, ttm: fy.val + ytd.val - prior.val, latestEnd: ytd.end };
}

export async function secFinancials(ticker) {
  const cik = await cikFor(ticker);
  if (!cik) return null;
  const cf = await secGet(`${SEC_DATA}/api/xbrl/companyfacts/CIK${cik}.json`, 20);
  const out = { annual: {}, ttm: {}, tagsUsed: {}, latestEnd: null };
  for (const key of Object.keys(TAGS)) {
    const f = factsFor(cf, key);
    if (!f) continue;
    out.tagsUsed[key] = f.tag;
    const r = annualAndTTM(f.facts, INSTANT.has(key));
    out.ttm[key] = r.ttm;
    for (const [y, v] of Object.entries(r.annual)) (out.annual[y] ||= { fy: Number(y) })[key] = v;
    if (r.latestEnd && (!out.latestEnd || r.latestEnd > out.latestEnd)) out.latestEnd = r.latestEnd;
  }
  const annual = Object.values(out.annual).sort((a, b) => a.fy - b.fy).slice(-6);
  const sh = (cf?.facts?.dei?.EntityCommonStockSharesOutstanding?.units?.shares || []).slice().sort((a, b) => (a.end < b.end ? -1 : 1));
  // sum share classes reported on the latest date (e.g. GOOGL/GOOG)
  const lastEnd = sh.at(-1)?.end;
  let sharesOut = lastEnd ? sh.filter((x) => x.end === lastEnd).reduce((m, x) => m.set(x.val, x.val), new Map()) : null;
  if (!sharesOut || !sharesOut.size || daysBetween(lastEnd, iso(Date.now())) > 200) {
    const w = (cf?.facts?.['us-gaap']?.WeightedAverageNumberOfDilutedSharesOutstanding?.units?.shares || []).slice().sort((a, b) => (a.end < b.end ? -1 : 1)).at(-1);
    if (w) sharesOut = new Map([[w.val, w.val]]);
  }
  for (const a of annual) { if (a.debtCurrent) a.totalDebt = (a.totalDebt || 0) + a.debtCurrent; }
  const t = out.ttm;
  return {
    cik, annual, name: cf.entityName, dpsHistory: annualDps(cf), sharesOut: sharesOut ? [...sharesOut.values()].reduce((a, b) => a + b, 0) : null,
    ttm: { revenue: t.revenue, operatingIncome: t.operatingIncome, netIncome: t.netIncome, ocf: t.ocf, capex: t.capex, dividendsPaid: t.dividendsPaid ?? null }, // null = not reported → flagged missing, never assumed 0
    balance: { totalDebt: (t.totalDebt ?? 0) + (t.debtCurrent ?? 0), cash: t.cash, equity: t.equity },
    latestEnd: out.latestEnd, tagsUsed: out.tagsUsed,
    source: { label: 'SEC EDGAR XBRL company facts', url: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${cik}&type=10-K`, asOf: out.latestEnd },
  };
}

const ITEM_MAP = { '1.01': 'major_contract', '2.02': 'earnings_release', '2.05': 'restructuring', '2.06': 'impairment', '5.02': 'management_change', '8.01': 'other_event', '7.01': 'reg_fd' };
export async function secEvents(ticker, sinceDays = 400) {
  const cik = await cikFor(ticker);
  if (!cik) return { events: [], earningsDates: [] };
  const sub = await secGet(`${SEC_DATA}/submissions/CIK${cik}.json`, 6);
  const r = sub.filings.recent, events = [], earningsDates = [];
  const today = iso(Date.now()), since = addDays(today, -sinceDays), recent = addDays(today, -120);
  for (let i = 0; i < r.form.length; i++) {
    if (r.filingDate[i] < since) break;
    const acc = r.accessionNumber[i].replaceAll('-', '');
    const url = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${acc}/${r.primaryDocument[i]}`;
    if (/^NT 10-[QK]/.test(r.form[i]) && r.filingDate[i] >= recent) {
      events.push({ date: r.filingDate[i], type: 'late_filing', title: `${r.form[i]}: notice of late ${r.form[i].slice(3)} filing`, url, material: true });
      continue;
    }
    if (r.form[i] !== '8-K') continue;
    const items = String(r.items[i] || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (items.includes('2.02')) earningsDates.push(r.filingDate[i]);
    if (r.filingDate[i] < recent) continue;
    for (const it of items) if (ITEM_MAP[it]) events.push({ date: r.filingDate[i], type: ITEM_MAP[it], title: `8-K Item ${it}`, url, material: ['1.01', '2.02', '2.05', '2.06'].includes(it) });
  }
  return { events, earningsDates: earningsDates.sort(), sic: sub.sicDescription, name: sub.name };
}

/** Count 10-K/10-Q filings mentioning a phrase per calendar year via SEC full-text search. */
export async function filingMentions(keywords, asOf) {
  const y = Number(asOf.slice(0, 4)), byYear = {};
  for (const yr of [y - 3, y - 2, y - 1]) {
    let n = 0;
    for (const q of keywords) {
      const url = `https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent(q)}&forms=10-K&dateRange=custom&startdt=${yr}-01-01&enddt=${yr}-12-31`;
      const j = await secGet(url, 24 * 6);
      n += j?.hits?.total?.value ?? 0;
    }
    byYear[yr] = n;
  }
  return { byYear, url: `https://www.sec.gov/edgar/search/#/q=${encodeURIComponent(keywords[0])}&forms=10-K` };
}

// ---------------- FMP ----------------
const SPECIAL_WORDS = ['special', 'supplemental', 'one-time', 'one time', 'extra', 'irregular'];
/** Normalize FMP dividend rows. Exported for tests. */
export function normalizeDividends(rows = []) {
  return rows.filter((d) => (d.adjDividend ?? d.dividend) > 0).map((d) => {
    const tag = `${d.label || ''} ${d.frequency || ''}`.toLowerCase();
    return { exDate: d.date, payDate: d.paymentDate || null, amount: Number(d.adjDividend ?? d.dividend), kind: SPECIAL_WORDS.some((w) => tag.includes(w)) ? 'special' : 'regular', label: d.frequency || d.label || null };
  }).sort((a, b) => (a.exDate < b.exDate ? -1 : 1));
}

export async function fmpHistory(ticker, asOf, days = 560) {
  const rows = await fmp('historical-price-eod/full', { symbol: ticker, from: addDays(asOf, -days), to: asOf }, 10);
  const list = Array.isArray(rows) ? rows : rows.historical || [];
  return list.map((x) => ({ d: x.date, o: x.open, h: x.high, l: x.low, c: x.close, v: x.volume })).sort((a, b) => (a.d < b.d ? -1 : 1));
}

export async function liveSnapshot(entry, asOf) {
  const t = entry.ticker;
  const [sec, ev, px, fmpExtra] = await Promise.all([
    secFinancials(t).catch((e) => ({ error: e.message })),
    secEvents(t).catch(() => ({ events: [], earningsDates: [] })),
    pricesFor(t, asOf).catch((e) => ({ history: [], dividends: [], error: e.message })),
    // 3 FMP calls per ticker (prices, dividends, earnings) keeps a ~30-stock watchlist inside the free 250/day limit
    useFmp() ? Promise.all([[], fmp('earnings', { symbol: t }, 12).catch(() => []), []]) : null,
  ]);
  const hist = px.history, last = hist.at(-1);
  const errors = [];
  if (px.error) errors.push(`Prices: ${px.error}`);
  if (sec?.error) errors.push(`SEC: ${sec.error}`);
  if (!sec?.annual && !sec?.error) errors.push('SEC: no XBRL financials (foreign filer or not in EDGAR)');

  // earnings: FMP if available (has estimates + upcoming dates), else SEC 8-K Item 2.02 dates
  let earnings, news = [];
  if (fmpExtra) {
    const [, earnRows, n] = fmpExtra;
    news = (n || []).map((x) => ({ date: x.publishedDate?.slice(0, 10), title: x.title, url: x.url, site: x.site }));
    const earn = (earnRows || []).slice().sort((a, b) => (a.date < b.date ? -1 : 1));
    const done = earn.filter((e) => e.epsActual != null && e.date <= asOf).at(-1), next = earn.find((e) => e.date > asOf);
    earnings = {
      last: done ? { date: done.date, epsActual: done.epsActual, epsEstimate: done.epsEstimated, surprisePct: done.epsEstimated ? (done.epsActual - done.epsEstimated) / Math.abs(done.epsEstimated) : null, guidance: null } : null,
      next: next ? { date: next.date, confirmed: daysBetween(asOf, next.date) <= 21, source: 'FMP earnings calendar — verify on the investor-relations site' } : null,
    };
  } else {
    const lastDate = ev.earningsDates.filter((d) => d <= asOf).at(-1);
    earnings = {
      last: lastDate ? { date: lastDate, surprisePct: null, guidance: null, note: 'No consensus estimates in free mode — surprise unknown' } : null,
      next: lastDate ? { date: addDays(lastDate, 91), confirmed: false, source: 'Estimated: last 8-K earnings release + 91 days' } : null,
    };
  }
  const profile = fmpExtra?.[0]?.[0] || {};
  const SRC = { fmp: { label: 'FMP daily prices & dividends', url: `https://financialmodelingprep.com/financial-summary/${t}` }, nasdaq: { label: 'Nasdaq.com daily prices & dividends (unofficial)', url: `https://www.nasdaq.com/market-activity/stocks/${t.toLowerCase()}/historical` }, yahoo: { label: 'Yahoo Finance daily prices & dividends (unofficial)', url: `https://finance.yahoo.com/quote/${t}/history` } };
  const sources = px.source ? [{ ...SRC[px.source], asOf: last?.d }] : [];
  if (fmpExtra) sources.push({ label: 'FMP earnings dates & EPS estimates', url: `https://financialmodelingprep.com/financial-summary/${t}`, asOf });
  if (sec?.source) sources.push(sec.source);
  if (ev.events.length || ev.earningsDates.length) sources.push({ label: 'SEC EDGAR filings (8-K, NT 10-Q)', url: sec?.cik ? `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${sec.cik}&type=8-K` : null, asOf });
  return {
    ticker: t, name: entry.name || profile.companyName || sec?.name || px.meta?.name || t, sector: entry.sector || profile.sector, industry: entry.industry || profile.industry || ev.sic, type: entry.type || 'operating', peers: entry.peers || [],
    demo: false, asOf, fetchedAt: new Date().toISOString(),
    price: { last: last?.c, date: last?.d, history: hist },
    marketCap: profile.marketCap ?? (last?.c && sec?.sharesOut ? last.c * sec.sharesOut : null),
    balance: sec?.balance, financials: sec?.annual?.length ? { annual: sec.annual, ttm: sec.ttm, latestEnd: sec.latestEnd, tagsUsed: sec.tagsUsed } : null,
    dataErrors: errors,
    dividends: mergeDividendHistory(px.dividends, sec?.dpsHistory),
    earnings, catalysts: [], events: ev.events, news, sources,
  };
}

export async function liveSeries(ticker, asOf, { dividends = true, etf = false, days = 560 } = {}) {
  const p = await pricesFor(ticker, asOf, { dividends, etf, days });
  return { history: p.history, dividends: p.dividends };
}

// ---------------- FRED (St. Louis Fed) — free, no key ----------------
/** Parse FRED's CSV download (date,value; '.' = missing). Exported for tests. */
export function parseFredCsv(text) {
  return text.trim().split('\n').slice(1).map((l) => l.split(',')).filter((r) => r[1] && r[1] !== '.' && !isNaN(Number(r[1]))).map((r) => ({ d: r[0], v: Number(r[1]) }));
}
export async function fredSeries(id, asOf, days = 400) {
  const key = `fred_${id}_${asOf}`;
  const c = cached(key, 12); if (!c.miss) return c;
  const res = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${addDays(asOf, -days)}&coed=${asOf}`, { headers: { 'User-Agent': BROWSER_UA }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`FRED ${res.status} ${id}`);
  const rows = parseFredCsv(await res.text());
  if (!rows.length) throw new Error(`FRED: no data for ${id}`);
  return c.save(rows);
}
export async function liveMacro(asOf) {
  const get = (id) => fredSeries(id, asOf).catch(() => null);
  const [vix, curve, hy] = await Promise.all([get('VIXCLS'), get('T10Y2Y'), get('BAMLH0A0HYM2')]);
  return { vix, curve, hy, source: { label: 'FRED, Federal Reserve Bank of St. Louis (VIXCLS, T10Y2Y, BAMLH0A0HYM2)', url: 'https://fred.stlouisfed.org/' } };
}
