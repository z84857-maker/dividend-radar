// LIVE provider — SEC EDGAR (financials, dividend history, filings), Financial Modeling Prep (prices, dividends,
// earnings calendar), with Nasdaq.com / Yahoo as unofficial price fallbacks, and FRED for macro series.
//
// Every input that can affect eligibility carries { status, source, observedAt (bar date or financial period end),
// fetchedAt, note }. Provider failures are never silently turned into "no data": a rate-limited dividend endpoint is
// 'rate_limited', not an empty dividend history. See src/net.js for statuses, timeouts, retries and cache windows.
//
// Design notes borrowed (MIT): XBRL tag fallback chains — dackclup/quantrank; special dividends excluded only on an
// explicit label — tradermonty/claude-trading-skills.
import { addDays, daysBetween, iso } from '../util.js';
import { fetchStatus, STATUS } from '../net.js';
import { parseChart } from './yahoo.js';
import { liveCatalysts } from './catalysts.js';

const useFmp = () => !!process.env.FMP_API_KEY;
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const FMP = 'https://financialmodelingprep.com/stable';
const SEC_DATA = 'https://data.sec.gov';
const num$ = (x) => Number(String(x ?? '').replace(/[$,]/g, ''));
const mdy = (x) => { const [m, d, y] = String(x).split('/'); return y ? `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` : null; };
const input = (status, extra = {}) => ({ status, source: null, observedAt: null, fetchedAt: null, note: null, ...extra });

// ---------------- request helpers ----------------
let secLast = 0;
const secThrottle = async () => { const w = 120 - (Date.now() - secLast); if (w > 0) await new Promise((r) => setTimeout(r, w)); secLast = Date.now(); }; // SEC: ≤10 req/s
export const secGet = (url, ttlHours = 20, extra = {}) => fetchStatus(url, { headers: { 'User-Agent': process.env.SEC_USER_AGENT || '', Accept: 'application/json' }, ttlHours, maxStaleHours: Math.max(ttlHours * 3, 48), throttle: secThrottle, label: 'SEC', ...extra });

const fmpValidate = (j) => (j && !Array.isArray(j) && j['Error Message'] ? j['Error Message'] : true);
export function fmpGet(endpoint, params = {}, ttlHours = 12, maxStaleHours = 30) {
  const qs = new URLSearchParams({ ...params, apikey: process.env.FMP_API_KEY || '' });
  return fetchStatus(`${FMP}/${endpoint}?${qs}`, { cacheKey: `fmp_${endpoint}_${JSON.stringify(params)}`, ttlHours, maxStaleHours, validate: fmpValidate, label: `FMP ${endpoint}` });
}
/** Nasdaq sometimes answers a throttled request with a blank page (every field "N/A", no rows). That is not
 *  "no dividends": a real non-payer still shows its other quote fields (e.g. P/E). Exported for tests. */
export function nasdaqBlankDividends(j) {
  const d = j?.data;
  if (!d || (d.dividends?.rows || []).length) return false;
  const vals = (d.dividendHeaderValues || []).map((x) => x.value);
  return vals.length > 0 && vals.every((v) => v == null || v === 'N/A' || v === '');
}
const nasdaqValidate = (j) => (!j?.data ? j?.status?.bCodeMessage?.[0]?.errorMessage || 'no data object' : nasdaqBlankDividends(j) ? 'blank response (every field N/A) — likely throttled' : true);
const nasdaqGet = (pathq, ttlHours = 10, maxStaleHours = 30) => fetchStatus(`https://api.nasdaq.com/api/quote/${pathq}`, {
  headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json, text/plain, */*', Origin: 'https://www.nasdaq.com', Referer: 'https://www.nasdaq.com/' },
  cacheKey: `nasdaq_${pathq}`, ttlHours, maxStaleHours, validate: nasdaqValidate, label: 'Nasdaq',
});
const yahooGet = (sym, asOf) => fetchStatus(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?period1=${Math.floor(new Date(addDays(asOf, -365 * 26)).getTime() / 1000)}&period2=${Math.floor(new Date(addDays(asOf, 1)).getTime() / 1000)}&interval=1d&events=div%2Csplit`, {
  headers: { 'User-Agent': BROWSER_UA }, cacheKey: `yahoo_${sym}_${asOf}`, ttlHours: 12, maxStaleHours: 30, retries: 1, validate: (j) => (j?.chart?.result?.[0] ? true : 'no chart result'), label: 'Yahoo',
});

// ---------------- prices & dividends (provider chain with statuses) ----------------
const SPECIAL_WORDS = ['special', 'supplemental', 'one-time', 'one time', 'extra', 'irregular'];
/** Normalize FMP dividend rows. Exported for tests. */
export function normalizeDividends(rows = []) {
  return rows.filter((d) => (d.adjDividend ?? d.dividend) > 0).map((d) => {
    const tag = `${d.label || ''} ${d.frequency || ''}`.toLowerCase();
    return { exDate: d.date, payDate: d.paymentDate || null, amount: Number(d.adjDividend ?? d.dividend), kind: SPECIAL_WORDS.some((w) => tag.includes(w)) ? 'special' : 'regular', label: d.frequency || d.label || null };
  }).sort((a, b) => (a.exDate < b.exDate ? -1 : 1));
}
const parseFmpHistory = (rows) => (Array.isArray(rows) ? rows : rows?.historical || []).map((x) => ({ d: x.date, o: x.open, h: x.high, l: x.low, c: x.close, v: x.volume })).filter((x) => x.d && x.c > 0).sort((a, b) => (a.d < b.d ? -1 : 1));
const parseNasdaqHistory = (j) => (j?.data?.tradesTable?.rows || []).map((r) => ({ d: mdy(r.date), o: num$(r.open), h: num$(r.high), l: num$(r.low), c: num$(r.close), v: num$(r.volume) })).filter((x) => x.d && x.c > 0).sort((a, b) => (a.d < b.d ? -1 : 1));
const parseNasdaqDividends = (j) => (j?.data?.dividends?.rows || []).filter((r) => num$(r.amount) > 0).map((r) => ({ exDate: mdy(r.exOrEffDate), amount: num$(r.amount), kind: /special|extra/i.test(r.type || '') ? 'special' : 'regular', label: r.type || null })).filter((d) => d.exDate).sort((a, b) => (a.exDate < b.exDate ? -1 : 1));

/** Price history through the provider chain. Returns { status, history, source, fetchedAt, note, attempts }. */
export async function priceHistory(ticker, asOf, { etf = false, days = 560 } = {}) {
  const attempts = [];
  if (useFmp()) {
    const r = await fmpGet('historical-price-eod/full', { symbol: ticker, from: addDays(asOf, -days), to: asOf }, 10);
    const h = r.status === STATUS.OK ? parseFmpHistory(r.data) : [];
    attempts.push(`FMP: ${r.status === STATUS.OK && !h.length ? 'empty' : r.status}${r.error ? ` (${r.error})` : ''}`);
    if (h.length) return { status: STATUS.OK, history: h, source: 'fmp', fetchedAt: r.fetchedAt, note: r.cacheNote || null, attempts };
  }
  const n = await nasdaqGet(`${encodeURIComponent(ticker)}/historical?assetclass=${etf ? 'etf' : 'stocks'}&fromdate=${addDays(asOf, -days)}&todate=${asOf}&limit=9999`);
  const nh = n.status === STATUS.OK ? parseNasdaqHistory(n.data) : [];
  attempts.push(`Nasdaq: ${n.status === STATUS.OK && !nh.length ? 'empty' : n.status}${n.error ? ` (${n.error})` : ''}`);
  if (nh.length) return { status: STATUS.OK, history: nh, source: 'nasdaq', fetchedAt: n.fetchedAt, note: n.cacheNote || null, attempts };
  const y = await yahooGet(ticker.replace('.', '-'), asOf);
  let yh = [];
  if (y.status === STATUS.OK) { try { yh = parseChart(y.data).history.filter((x) => x.d >= addDays(asOf, -days) && x.d <= asOf); } catch { /* invalid */ } }
  attempts.push(`Yahoo: ${y.status === STATUS.OK && !yh.length ? 'empty' : y.status}${y.error ? ` (${y.error})` : ''}`);
  if (yh.length) return { status: STATUS.OK, history: yh, source: 'yahoo', fetchedAt: y.fetchedAt, note: y.cacheNote || null, attempts };
  // all failed: report the most specific failure (rate limit beats generic unavailability)
  const status = attempts.some((a) => /rate_limited/.test(a)) ? STATUS.RATE_LIMITED : attempts.every((a) => /empty/.test(a)) ? STATUS.EMPTY : attempts.some((a) => /invalid/.test(a)) ? STATUS.INVALID : STATUS.UNAVAILABLE;
  return { status, history: [], source: null, fetchedAt: null, note: attempts.join(' · '), attempts };
}

/**
 * Regular-dividend history through the provider chain. An empty response is reported as 'empty' (the provider says the
 * company pays nothing); a failure is reported as its failure status. Exported for tests.
 */
const DIV_TTL_H = 72, DIV_STALE_H = 24 * 45;
export async function dividendHistory(ticker, { etf = false } = {}) {
  const attempts = [];
  let firstEmpty = null;
  if (useFmp()) {
    // dividend records change a few times a year: reuse an answer for 3 days, and when every source is down,
    // fall back to the last good answer for up to 45 days (stated in the note) rather than show nothing
    const r = await fmpGet('dividends', { symbol: ticker }, DIV_TTL_H, DIV_STALE_H);
    if (r.status === STATUS.OK) {
      const rows = normalizeDividends(Array.isArray(r.data) ? r.data : []);
      if (rows.length) return { status: STATUS.OK, dividends: rows, source: 'fmp', fetchedAt: r.fetchedAt, note: r.cacheNote || null, attempts: ['FMP: ok'] };
      firstEmpty = { source: 'fmp', fetchedAt: r.fetchedAt };
      attempts.push('FMP: empty');
    } else attempts.push(`FMP: ${r.status}${r.error ? ` (${r.error})` : ''}`);
  }
  const n = await nasdaqGet(`${encodeURIComponent(ticker)}/dividends?assetclass=${etf ? 'etf' : 'stocks'}`, DIV_TTL_H, DIV_STALE_H);
  if (n.status === STATUS.OK) {
    const rows = parseNasdaqDividends(n.data);
    if (rows.length) return { status: STATUS.OK, dividends: rows, source: 'nasdaq', fetchedAt: n.fetchedAt, note: n.cacheNote || null, attempts: [...attempts, 'Nasdaq: ok'] };
    firstEmpty ||= { source: 'nasdaq', fetchedAt: n.fetchedAt };
    attempts.push('Nasdaq: empty');
  } else attempts.push(`Nasdaq: ${n.status}${n.error ? ` (${n.error})` : ''}`);
  // third source: Yahoo's chart feed carries dividend events (same request as the price fallback, so usually cached)
  const y = await yahooGet(ticker.replace('.', '-'), new Date().toISOString().slice(0, 10));
  if (y.status === STATUS.OK) {
    let rows = [];
    try { rows = parseChart(y.data).dividends.map((d) => ({ exDate: d.exDate, payDate: null, amount: d.amount, kind: d.kind || 'regular', label: d.kind === 'special' ? 'likely special (Yahoo does not label specials)' : null })); } catch { rows = []; }
    if (rows.length) return { status: STATUS.OK, dividends: rows, source: 'yahoo', fetchedAt: y.fetchedAt, note: [y.cacheNote, 'Yahoo Finance dividend events (unofficial; used because FMP and Nasdaq did not answer)'].filter(Boolean).join(' · '), attempts: [...attempts, 'Yahoo: ok'] };
    firstEmpty ||= { source: 'yahoo', fetchedAt: y.fetchedAt };
    attempts.push('Yahoo: empty');
  } else attempts.push(`Yahoo: ${y.status}${y.error ? ` (${y.error})` : ''}`);
  if (attempts.every((a) => /empty/.test(a))) return { status: STATUS.EMPTY, dividends: [], source: firstEmpty?.source, fetchedAt: firstEmpty?.fetchedAt, note: 'Providers answered successfully with no dividend records', attempts };
  // a mix of empty and failed answers cannot confirm "no dividend"
  const status = attempts.some((a) => /rate_limited/.test(a)) ? STATUS.RATE_LIMITED : attempts.some((a) => /invalid/.test(a)) ? STATUS.INVALID : STATUS.UNAVAILABLE;
  return { status, dividends: [], source: null, fetchedAt: null, note: attempts.join(' · '), attempts };
}

// ---------------- SEC: CIK map, company facts, per-field periods ----------------
let cikMap = null;
export async function cikFor(ticker) {
  if (!cikMap) {
    const r = await secGet('https://www.sec.gov/files/company_tickers.json', 24 * 7);
    if (r.status !== STATUS.OK) return { status: r.status, error: r.error };
    cikMap = Object.fromEntries(Object.values(r.data).map((x) => [x.ticker.toUpperCase(), String(x.cik_str).padStart(10, '0')]));
  }
  const cik = cikMap[ticker.toUpperCase().replace('.', '-')];
  return cik ? { status: STATUS.OK, cik } : { status: STATUS.MISSING, error: 'ticker not in SEC company list (foreign filer or delisted)' };
}

export const TAGS = {
  revenue: ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueNet'],
  grossProfit: ['GrossProfit'],
  operatingIncome: ['OperatingIncomeLoss', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments'],
  netIncome: ['NetIncomeLoss', 'ProfitLoss'],
  ocf: ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'],
  capex: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets', 'PaymentsToAcquireOtherPropertyPlantAndEquipment', 'PaymentsForCapitalImprovements'],
  dividendsPaid: ['PaymentsOfDividendsCommonStock', 'PaymentsOfDividends', 'DividendsCommonStockCash', 'DividendsCommonStock', 'Dividends'],
  rnd: ['ResearchAndDevelopmentExpense'],
  // balance sheet (instant)
  // Debt is reported under different labels: a total (long-term incl. current maturities), or noncurrent + current portion,
  // plus short-term borrowings / commercial paper. Each group takes one tag per period (no double counting).
  debtTotal: ['LongTermDebt', 'LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities', 'DebtAndCapitalLeaseObligations', 'DebtLongtermAndShorttermCombinedAmount'],
  debtNoncurrent: ['LongTermDebtNoncurrent', 'LongTermDebtAndCapitalLeaseObligations'],
  debtCurrent: ['LongTermDebtCurrent', 'LongTermDebtAndCapitalLeaseObligationsCurrent'],
  debtCurrentAll: ['DebtCurrent'],
  shortTermDebt: ['ShortTermBorrowings', 'CommercialPaper', 'OtherShortTermBorrowings'],
  cash: ['CashAndCashEquivalentsAtCarryingValue', 'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents'],
  equity: ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'],
};
const INSTANT = new Set(['debtTotal', 'debtNoncurrent', 'debtCurrent', 'debtCurrentAll', 'shortTermDebt', 'cash', 'equity']);

/** Merge candidate tags by period (highest-priority tag per period, latest filing wins). */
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

const dur = (u) => (u.start ? daysBetween(u.start, u.end) : 0);

/**
 * Per-field values with their periods. Flow items: fiscal years by end date + TTM (FY + YTD − prior YTD) with ttmEnd.
 * Instant items: values by date. Exported for tests.
 */
export function annualAndTTM(facts, instant = false) {
  if (!facts) return { annual: {}, byEnd: {}, ttm: null, ttmEnd: null, latestEnd: null, basis: null };
  if (instant) {
    const sorted = facts.slice().sort((a, b) => (a.end < b.end ? -1 : 1));
    const byEnd = {}, annual = {};
    for (const u of sorted) { byEnd[u.end] = u.val; if (u.fp === 'FY' || /10-K|20-F/.test(u.form)) annual[u.end.slice(0, 4)] = u.val; }
    const latest = sorted.at(-1);
    return { annual, byEnd, ttm: latest?.val ?? null, ttmEnd: latest?.end ?? null, latestEnd: latest?.end ?? null, basis: 'instant' };
  }
  const years = facts.filter((u) => dur(u) >= 350 && dur(u) <= 380).sort((a, b) => (a.end < b.end ? -1 : 1));
  const annual = {}, byEnd = {};
  for (const u of years) { annual[u.end.slice(0, 4)] = u.val; byEnd[u.end] = u.val; }
  const fy = years.at(-1);
  if (!fy) return { annual, byEnd, ttm: null, ttmEnd: null, latestEnd: null, basis: null };
  const ytd = facts.filter((u) => u.start && u.end > fy.end && dur(u) < 350 && u.start <= addDays(fy.end, 5)).sort((a, b) => (a.end < b.end ? -1 : 1)).at(-1);
  if (!ytd) return { annual, byEnd, ttm: fy.val, ttmEnd: fy.end, latestEnd: fy.end, basis: 'fiscal-year' };
  const priorEnd = addDays(ytd.end, -365);
  const prior = facts.find((u) => u.start && Math.abs(daysBetween(u.end, priorEnd)) <= 7 && Math.abs(dur(u) - dur(ytd)) <= 7);
  if (!prior) return { annual, byEnd, ttm: fy.val, ttmEnd: fy.end, latestEnd: fy.end, basis: 'fiscal-year', note: 'prior-year YTD missing; TTM = last fiscal year' };
  return { annual, byEnd, ttm: fy.val + ytd.val - prior.val, ttmEnd: ytd.end, latestEnd: ytd.end, basis: 'ttm' };
}

/** Annual dividends per share by fiscal-year end, split-consistent across filings (chain-linked on overlapping years). */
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
    else if (adj.size) continue;
    for (const [e, v] of f.vals) if (!adj.has(e)) adj.set(e, v * factor);
  }
  const out = [...adj.entries()].map(([end, dps]) => ({ end, dps })).sort((a, b) => (a.end < b.end ? -1 : 1));
  const lastEnd = out.at(-1)?.end || '0000';
  const q = new Map();
  for (const u of units) if (u.start && /10-Q/.test(u.form) && u.end > lastEnd && daysBetween(u.start, u.end) >= 80 && daysBetween(u.start, u.end) <= 100 && u.val > 0) q.set(u.end, u.val);
  out.quarters = [...q.entries()].map(([end, dps]) => ({ end, dps })).sort((a, b) => (a.end < b.end ? -1 : 1));
  return out;
}

/** Quarterly dividends declared per share from the company's own filings over the last ~15 months: 10-Q three-month
 *  facts, plus Q4 = 10-K annual − (Q1+Q2+Q3) of the same fiscal year when all three are filed. Exported for tests. */
export function secQuarterlyDps(cf, asOf) {
  const units = ['CommonStockDividendsPerShareDeclared', 'CommonStockDividendsPerShareCashPaid'].flatMap((t) => cf?.facts?.['us-gaap']?.[t]?.units?.['USD/shares'] || []);
  const from = addDays(asOf, -460);
  const q = new Map();
  for (const u of units) if (u.start && /10-Q/.test(u.form) && u.end <= asOf && daysBetween(u.start, u.end) >= 80 && daysBetween(u.start, u.end) <= 100 && u.val > 0 && !q.has(u.end)) q.set(u.end, { end: u.end, dps: u.val, basis: `10-Q filed ${u.filed}` });
  for (const u of units) if (u.start && /10-K/.test(u.form) && u.end >= from && u.end <= asOf && daysBetween(u.start, u.end) >= 350 && daysBetween(u.start, u.end) <= 380 && u.val > 0 && !q.has(u.end)) {
    const inYear = [...q.values()].filter((x) => x.end > u.start && x.end < u.end);
    if (inYear.length === 3) { const v = +(u.val - inYear.reduce((a, x) => a + x.dps, 0)).toFixed(6); if (v > 0) q.set(u.end, { end: u.end, dps: v, basis: `10-K filed ${u.filed} (annual − Q1–Q3)` }); }
  }
  return [...q.values()].filter((x) => x.end >= from).sort((a, b) => (a.end < b.end ? -1 : 1));
}

/** True when SEC data shows no dividends per share declared and no dividends paid in cash flow for ~2 years. Exported for tests. */
export function filingsShowNoDividend(sec, asOf) {
  const from = addDays(asOf, -730);
  if ((sec.quarterlyDps || []).length) return false;
  if ((sec.dpsHistory || []).some((y) => y.end >= from && y.dps > 0)) return false;
  const paid = sec.fields?.dividendsPaid;
  if (paid?.status === STATUS.OK && Object.entries(paid.byEnd || {}).some(([end, v]) => end >= from && v > 0)) return false;
  return sec.fields?.revenue?.status === STATUS.OK; // only conclude when the filings themselves were readable
}

/** Filing dividends are a usable fallback only when the last four quarters are a regular pattern: four declarations
 *  in the last year, no quarter more than 1.5× another, latest within 200 days. Otherwise (e.g. two declarations booked
 *  in one quarter and none in the next) the yield would be wrong, so the stock stays "cannot verify". Exported for tests. */
export function filingDividendsUsable(quarters, asOf) {
  const last4 = quarters.filter((x) => x.end > addDays(asOf, -380)).slice(-4);
  if (last4.length < 4) return { ok: false, reason: `only ${last4.length} quarterly declaration(s) in the last year — irregular timing` };
  const v = last4.map((x) => x.dps);
  if (Math.max(...v) / Math.min(...v) > 1.5) return { ok: false, reason: 'quarterly amounts are irregular (declarations bunched into some quarters)' };
  if (daysBetween(last4.at(-1).end, asOf) > 200) return { ok: false, reason: `latest filed quarter ${last4.at(-1).end} is too old` };
  return { ok: true, rows: quarters };
}

/** Merge verified recent provider payments with SEC history (marked synthetic; never counts as verification). */
export function mergeDividendHistory(recent, dpsHistory) {
  const regs = recent.filter((d) => d.kind === 'regular');
  if (!dpsHistory?.length) return recent;
  let scale = 1;
  if (regs.length) {
    for (const y of dpsHistory.slice().reverse()) {
      const start = addDays(y.end, -365);
      const paid = regs.filter((d) => d.exDate > start && d.exDate <= y.end).reduce((a, d) => a + d.amount, 0);
      if (paid > 0) {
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

/** SEC financials with each field's own period. Never fills unknown values with 0. */
/** Companies that moved to a new SEC registrant (holding-company reorganization): ticker → previous CIK, whose filings
 *  hold the earlier fiscal years. ExxonMobil began filing as ExxonMobil Holdings Corporation in 2026. */
export const PREDECESSOR_CIK = { XOM: '0000034088' };
/** Add the previous registrant's us-gaap facts for periods the new registrant has not reported. Exported for tests. */
export function mergeCompanyFacts(cur, old) {
  const out = { ...cur, facts: { ...cur.facts, 'us-gaap': { ...(cur.facts?.['us-gaap'] || {}) } } };
  for (const [tag, v] of Object.entries(old?.facts?.['us-gaap'] || {})) {
    const mine = out.facts['us-gaap'][tag];
    if (!mine) { out.facts['us-gaap'][tag] = v; continue; }
    const units = { ...mine.units };
    for (const [u, arr] of Object.entries(v.units || {})) {
      const have = new Set((units[u] || []).map((x) => `${x.start || ''}|${x.end}`));
      units[u] = [...(units[u] || []), ...arr.filter((x) => !have.has(`${x.start || ''}|${x.end}`))];
    }
    out.facts['us-gaap'][tag] = { ...mine, units };
  }
  return out;
}

export async function secFinancials(ticker) {
  const c = await cikFor(ticker);
  if (c.status !== STATUS.OK) return { status: c.status, error: c.error };
  const r = await secGet(`${SEC_DATA}/api/xbrl/companyfacts/CIK${c.cik}.json`, 20);
  if (r.status !== STATUS.OK) return { status: r.status, error: r.error, cik: c.cik };
  let cf = r.data, predecessor = null;
  const pc = PREDECESSOR_CIK[ticker.toUpperCase()];
  if (pc && pc !== c.cik) { // a reorganized company: older periods are filed under the previous registrant
    const old = await secGet(`${SEC_DATA}/api/xbrl/companyfacts/CIK${pc}.json`, 24 * 7);
    if (old.status === STATUS.OK) { cf = mergeCompanyFacts(cf, old.data); predecessor = { cik: pc, name: old.data.entityName }; }
  }
  const fields = {}, annualMap = {}, tagsUsed = {};
  for (const key of Object.keys(TAGS)) {
    const f = factsFor(cf, key);
    if (!f) { fields[key] = { status: STATUS.MISSING }; continue; }
    tagsUsed[key] = f.tag;
    const a = annualAndTTM(f.facts, INSTANT.has(key));
    fields[key] = { status: STATUS.OK, ...a };
    for (const [y, v] of Object.entries(a.annual)) (annualMap[y] ||= { fy: Number(y) })[key] = v;
  }
  const annual = Object.values(annualMap).sort((x, y) => x.fy - y.fy).slice(-6);
  for (const a of annual) a.totalDebt = debtFrom((k) => a[k]).total; // unknown stays null
  const sh = (cf?.facts?.dei?.EntityCommonStockSharesOutstanding?.units?.shares || []).slice().sort((a, b) => (a.end < b.end ? -1 : 1));
  const lastEnd = sh.at(-1)?.end;
  let shares = lastEnd ? { value: [...new Set(sh.filter((x) => x.end === lastEnd).map((x) => x.val))].reduce((a, b) => a + b, 0), asOf: lastEnd, basis: 'cover-page shares outstanding' } : null;
  if (!shares || daysBetween(lastEnd, iso(Date.now())) > 200) {
    const w = (cf?.facts?.['us-gaap']?.WeightedAverageNumberOfDilutedSharesOutstanding?.units?.shares || []).slice().sort((a, b) => (a.end < b.end ? -1 : 1)).at(-1);
    if (w) shares = { value: w.val, asOf: w.end, basis: 'weighted diluted shares (fallback: cover-page count older than 200 days or missing)' };
  }
  return { status: STATUS.OK, cik: c.cik, predecessor, fetchedAt: r.fetchedAt, cacheNote: r.cacheNote || null, name: cf.entityName, fields, annual, tagsUsed, shares, dpsHistory: annualDps(cf), quarterlyDps: secQuarterlyDps(cf, new Date().toISOString().slice(0, 10)),
    source: { label: 'SEC EDGAR XBRL company facts', url: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${c.cik}&type=10-K`, fetchedAt: r.fetchedAt } };
}

/**
 * Pick one coherent period for a set of flow fields so ratios never mix periods. Uses TTM when every field's TTM ends on
 * the same date; otherwise falls back to the latest fiscal year all fields report, and says so. Exported for tests.
 */
/** Add capital expenditures for the same period as the core figures; when the company does not report capex (banks, some
 *  utilities) the core figures still stand and capex stays unknown (never zero), so free cash flow is not computed. Exported for tests. */
export function withCapex(core, capex) {
  if (core.status !== STATUS.OK) return core;
  let v = null;
  if (capex?.status === STATUS.OK) v = capex.ttmEnd === core.end ? capex.ttm : capex.byEnd?.[Object.keys(capex.byEnd || {}).find((x) => Math.abs(daysBetween(x, core.end)) <= 7)] ?? null;
  return v != null ? { ...core, values: { ...core.values, capex: v } } : { ...core, values: { ...core.values, capex: null }, note: [core.note, `Capital expenditures not reported for the period ending ${core.end}; free cash flow is not computed.`].filter(Boolean).join(' ') };
}
export function alignPeriods(fields, keys) {
  const f = keys.map((k) => [k, fields?.[k]]);
  const missing = f.filter(([, v]) => !v || v.status !== STATUS.OK || v.ttm == null).map(([k]) => k);
  if (missing.length) return { status: STATUS.MISSING, missing, reason: `not reported: ${missing.join(', ')}` };
  const ends = new Set(f.map(([, v]) => v.ttmEnd));
  if (ends.size === 1) return { status: STATUS.OK, basis: f[0][1].basis === 'ttm' ? 'ttm' : 'fiscal-year', end: f[0][1].ttmEnd, values: Object.fromEntries(f.map(([k, v]) => [k, v.ttm])), fallback: false };
  // fiscal-year fallback: latest FY end (±7 days) every field has
  const endsByKey = f.map(([, v]) => Object.keys(v.byEnd || {}));
  const candidates = endsByKey[0].filter((e) => endsByKey.every((list) => list.some((x) => Math.abs(daysBetween(x, e)) <= 7))).sort();
  const fyEnd = candidates.at(-1);
  const detail = f.map(([k, v]) => `${k} to ${v.ttmEnd}`).join(', ');
  if (!fyEnd) return { status: STATUS.MISSING, reason: `periods do not line up (${detail}) and no common fiscal year` };
  const values = Object.fromEntries(f.map(([k, v]) => [k, v.byEnd[Object.keys(v.byEnd).find((x) => Math.abs(daysBetween(x, fyEnd)) <= 7)]]));
  return { status: STATUS.OK, basis: 'fiscal-year', end: fyEnd, values, fallback: true, note: `Fiscal-year fallback (FY ending ${fyEnd}): latest periods differ (${detail}), so ratios use one fiscal year.` };
}

/** Latest balance sheet where debt, cash and equity share a date. Unknown debt is missing, never zero. Exported for tests. */
/** Total debt on one balance-sheet date from whichever labels the company used. Exported for tests. */
export function debtFrom(get) {
  const st = get('shortTermDebt'), dc = get('debtCurrentAll');
  if (get('debtTotal') != null) {
    const parts = ['long-term debt incl. current maturities', st != null && 'short-term borrowings'].filter(Boolean);
    return { total: get('debtTotal') + (st ?? 0), basis: parts.join(' + '), shortTermReported: st != null };
  }
  if (get('debtNoncurrent') != null) {
    if (dc != null) return { total: get('debtNoncurrent') + dc, basis: 'noncurrent debt + all current debt', shortTermReported: true };
    const cur = get('debtCurrent');
    const parts = ['noncurrent debt', cur != null && 'current maturities', st != null && 'short-term borrowings'].filter(Boolean);
    return { total: get('debtNoncurrent') + (cur ?? 0) + (st ?? 0), basis: parts.join(' + '), shortTermReported: st != null };
  }
  return { total: null, basis: null };
}

/** Latest balance-sheet date with debt, cash and equity all reported for that same date (no mixing dates). */
export function alignBalance(fields) {
  const at = (k, d) => fields[k]?.byEnd?.[d];
  const cashD = new Set(Object.keys(fields.cash?.byEnd || {})), eqD = Object.keys(fields.equity?.byEnd || {});
  const dates = eqD.filter((d) => cashD.has(d)).sort().reverse();
  for (const d of dates) {
    const debt = debtFrom((k) => at(k, d));
    if (debt.total == null) continue;
    const latest = dates[0];
    const note = d < latest ? `Debt is not in the standard SEC data for ${latest}; using the balance sheet of ${d}` : null;
    return { status: STATUS.OK, asOf: d, totalDebt: debt.total, cash: at('cash', d), equity: at('equity', d), basis: debt.basis, note };
  }
  const miss = [!cashD.size && 'cash', !eqD.length && 'equity', 'debt'].filter(Boolean);
  return { status: STATUS.MISSING, reason: `not reported for a common date: ${miss.join(', ')}` };
}

/** Count 10-K filings mentioning a phrase per year, normalized by total 10-K volume (via a phrase present in every 10-K). */
export async function filingMentions(keywords, asOf) {
  const y = Number(asOf.slice(0, 4)), byYear = {}, totals = {}, samples = [];
  let status = STATUS.OK, error = null;
  for (const yr of [y - 3, y - 2, y - 1]) {
    let n = 0;
    for (const q of keywords) {
      const r = await secGet(`https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent(q)}&forms=10-K&dateRange=custom&startdt=${yr}-01-01&enddt=${yr}-12-31`, 24 * 6);
      if (r.status !== STATUS.OK) { status = r.status; error = r.error; continue; }
      n += r.data?.hits?.total?.value ?? 0;
      if (yr === y - 1) for (const h of (r.data?.hits?.hits || []).slice(0, 3)) {
        const s = h._source || {};
        const [adsh] = String(h._id || '').split(':');
        const cik = String(s.ciks?.[0] || '').replace(/^0+/, '');
        if (adsh && cik) samples.push({ company: s.display_names?.[0] || cik, date: s.file_date, url: `https://www.sec.gov/Archives/edgar/data/${cik}/${adsh.replaceAll('-', '')}/${String(h._id).split(':')[1] || ''}` });
      }
    }
    byYear[yr] = n;
    const t = await secGet(`https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent('"risk factors"')}&forms=10-K&dateRange=custom&startdt=${yr}-01-01&enddt=${yr}-12-31`, 24 * 14);
    totals[yr] = t.status === STATUS.OK ? t.data?.hits?.total?.value ?? null : null;
  }
  const share = Object.fromEntries(Object.keys(byYear).map((k) => [k, totals[k] ? byYear[k] / totals[k] : null]));
  return { status, error, byYear, totals, share, samples: samples.slice(0, 5), url: `https://www.sec.gov/edgar/search/#/q=${encodeURIComponent(keywords[0])}&forms=10-K` };
}

// ---------------- snapshot ----------------
export async function liveSnapshot(entry, asOf) {
  const t = entry.ticker;
  const [sec, px, dv] = await Promise.all([secFinancials(t), priceHistory(t, asOf), dividendHistory(t)]);
  let secDividendRows = null;
  const cat = await liveCatalysts(t, asOf, { cik: sec.cik, revenueTTM: sec.fields?.revenue?.ttm ?? null }).catch((e) => ({ status: STATUS.UNAVAILABLE, events: [], earnings: null, error: e.message }));
  const hist = px.history, last = hist.at(-1);
  const inputs = {};
  inputs.prices = input(px.status, { source: px.source, observedAt: last?.d || null, fetchedAt: px.fetchedAt, note: px.note });
  inputs.dividends = input(dv.status, { source: dv.source, observedAt: dv.dividends.filter((d) => d.kind === 'regular').at(-1)?.exDate || null, fetchedAt: dv.fetchedAt, note: dv.note });
  // providers could not answer: fall back to dividends declared per share in the company's own 10-Q/10-K filings
  const qs = filingDividendsUsable(sec.quarterlyDps || [], asOf);
  if (dv.status !== STATUS.OK && dv.status !== STATUS.EMPTY && sec.status === STATUS.OK && !qs.ok && sec.quarterlyDps?.length) inputs.dividends.note = `${inputs.dividends.note || ''} · Company filings not usable as a fallback: ${qs.reason}`;
  // providers could not answer and the company's own filings show no dividends declared or paid for two years: a non-payer
  if (dv.status !== STATUS.OK && dv.status !== STATUS.EMPTY && sec.status === STATUS.OK && filingsShowNoDividend(sec, asOf)) {
    inputs.dividends = input(STATUS.EMPTY, { source: 'SEC 10-Q/10-K', observedAt: null, fetchedAt: sec.fetchedAt, basis: 'filings',
      note: `Providers could not answer (${dv.note}). The company's filings report no dividends declared or paid in the last two years.` });
  }
  if (dv.status !== STATUS.OK && dv.status !== STATUS.EMPTY && sec.status === STATUS.OK && qs.ok) {
    secDividendRows = qs.rows.map((x) => ({ exDate: x.end, amount: x.dps, kind: 'regular', label: `Declared per share, quarter ending ${x.end} (${x.basis})`, approxDate: true, source: 'sec' }));
    inputs.dividends = input(STATUS.OK, { source: 'SEC 10-Q/10-K (dividends declared per share)', observedAt: qs.rows.at(-1).end, fetchedAt: sec.fetchedAt, basis: 'filings',
      note: `Providers could not answer (${dv.note}). Using dividends declared per share from the company's filings; dates are quarter ends, not ex-dividend dates, so these are not used in the track record.` });
  }
  let financials = null, balance = null, marketCap = null;
  if (sec.status === STATUS.OK) {
    const core = withCapex(alignPeriods(sec.fields, ['revenue', 'operatingIncome', 'netIncome', 'ocf']), sec.fields.capex);
    const divSet = alignPeriods(sec.fields, ['netIncome', 'ocf', 'capex', 'dividendsPaid']);
    const bal = alignBalance(sec.fields);
    const periods = Object.fromEntries(Object.entries(sec.fields).map(([k, v]) => [k, v.status === STATUS.OK ? { end: v.ttmEnd, basis: v.basis } : { status: v.status }]));
    financials = {
      annual: sec.annual, tagsUsed: sec.tagsUsed, periods,
      ttm: core.status === STATUS.OK ? { ...core.values, revenue: core.values.revenue } : null,
      ttmEnd: core.end || null, ttmBasis: core.basis || null, ttmNote: core.note || core.reason || null,
      ttmDividend: divSet.status === STATUS.OK ? divSet.values : null, ttmDividendEnd: divSet.end || null, ttmDividendNote: divSet.note || divSet.reason || null,
      latestEnd: core.end || null,
    };
    if (financials.ttm && divSet.status === STATUS.OK && divSet.end === core.end) financials.ttm.dividendsPaid = divSet.values.dividendsPaid;
    inputs.financials = input(core.status, { source: 'SEC EDGAR XBRL', observedAt: core.end || null, fetchedAt: sec.fetchedAt, note: [core.note || core.reason, sec.cacheNote].filter(Boolean).join(' ') || null, basis: core.basis });
    // a company that pays no dividend reports no dividends paid: that is "none", not missing data
    const noDividend = divSet.status === STATUS.MISSING && (divSet.missing || []).join() === 'dividendsPaid' && inputs.dividends.status === STATUS.EMPTY;
    inputs.dividendFinancials = noDividend
      ? input(STATUS.EMPTY, { source: 'SEC EDGAR XBRL', fetchedAt: sec.fetchedAt, note: 'No dividends paid' })
      : input(divSet.status, { source: 'SEC EDGAR XBRL', observedAt: divSet.end || null, fetchedAt: sec.fetchedAt, note: divSet.note || divSet.reason || null, basis: divSet.basis });
    inputs.balance = input(bal.status, { source: 'SEC EDGAR XBRL', observedAt: bal.asOf || null, fetchedAt: sec.fetchedAt, note: bal.reason || [bal.note, bal.basis && `Debt = ${bal.basis}`].filter(Boolean).join('. ') || null });
    if (bal.status === STATUS.OK) balance = { totalDebt: bal.totalDebt, cash: bal.cash, equity: bal.equity, asOf: bal.asOf };
    if (last?.c && sec.shares?.value) marketCap = last.c * sec.shares.value;
    inputs.marketCap = input(marketCap ? STATUS.OK : STATUS.MISSING, { source: 'price × SEC shares', observedAt: sec.shares?.asOf || null, fetchedAt: sec.fetchedAt, note: sec.shares ? `${sec.shares.basis}, ${sec.shares.asOf}` : 'shares outstanding not reported' });
  } else {
    for (const k of ['financials', 'dividendFinancials', 'balance', 'marketCap']) inputs[k] = input(sec.status, { source: 'SEC EDGAR XBRL', note: sec.error || null });
  }
  inputs.catalysts = input(cat.status || STATUS.OK, { source: 'SEC 8-K filings + FMP earnings calendar', fetchedAt: cat.fetchedAt || null, note: cat.error || null });
  const sources = [];
  const SRC = { fmp: { label: 'FMP daily prices', url: `https://financialmodelingprep.com/financial-summary/${t}` }, nasdaq: { label: 'Nasdaq.com daily prices (unofficial)', url: `https://www.nasdaq.com/market-activity/stocks/${t.toLowerCase()}/historical` }, yahoo: { label: 'Yahoo Finance daily prices (unofficial)', url: `https://finance.yahoo.com/quote/${t}/history` } };
  if (px.source) sources.push({ ...SRC[px.source], asOf: last?.d, fetchedAt: px.fetchedAt });
  const DIVSRC = { fmp: ['FMP', `https://financialmodelingprep.com/financial-summary/${t}`], nasdaq: ['Nasdaq.com', `https://www.nasdaq.com/market-activity/stocks/${t.toLowerCase()}/dividend-history`], yahoo: ['Yahoo Finance (unofficial)', `https://finance.yahoo.com/quote/${t}/history?filter=div`] };
  if (dv.source) sources.push({ label: `${DIVSRC[dv.source]?.[0] || dv.source} dividend records`, url: DIVSRC[dv.source]?.[1] || null, asOf: inputs.dividends.observedAt, fetchedAt: dv.fetchedAt });
  if (sec.source) sources.push({ ...sec.source, asOf: financials?.ttmEnd });
  for (const s of cat.sources || []) sources.push(s);
  return {
    ticker: t, name: entry.name || sec.name || t, sector: entry.sector, industry: entry.industry, type: entry.type || 'operating', peers: entry.peers || [],
    demo: false, asOf, fetchedAt: new Date().toISOString(), inputs,
    price: { last: last?.c ?? null, date: last?.d ?? null, history: hist },
    marketCap, balance, financials,
    dividends: secDividendRows ? mergeDividendHistory(secDividendRows, sec.dpsHistory) : mergeDividendHistory(dv.dividends, sec.dpsHistory),
    earnings: cat.earnings || null, events: cat.events || [], news: [], sources,
    dataErrors: Object.entries(inputs).filter(([, v]) => v.status !== STATUS.OK && v.status !== STATUS.EMPTY).map(([k, v]) => `${k}: ${v.status}${v.note ? ` — ${v.note}` : ''}`),
  };
}

export async function liveSeries(ticker, asOf, { dividends = true, etf = false, days = 560 } = {}) {
  const p = await priceHistory(ticker, asOf, { etf, days });
  const d = dividends ? await dividendHistory(ticker, { etf }) : { status: STATUS.OK, dividends: [] };
  return { status: p.status, history: p.history, source: p.source, fetchedAt: p.fetchedAt, note: p.note, dividends: d.dividends, dividendStatus: d.status };
}

// ---------------- FRED (St. Louis Fed) — free, no key ----------------
export function parseFredCsv(text) {
  return text.trim().split('\n').slice(1).map((l) => l.split(',')).filter((r) => r[1] && r[1] !== '.' && !isNaN(Number(r[1]))).map((r) => ({ d: r[0], v: Number(r[1]) }));
}
export async function fredSeries(id, asOf, days = 400) {
  const r = await fetchStatus(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${addDays(asOf, -days)}&coed=${asOf}`, { headers: { 'User-Agent': BROWSER_UA }, as: 'text', cacheKey: `fred_${id}_${asOf}`, ttlHours: 12, maxStaleHours: 48, label: 'FRED' });
  if (r.status !== STATUS.OK) return null;
  const rows = parseFredCsv(r.data);
  return rows.length ? rows : null;
}
export async function liveMacro(asOf) {
  const [vix, curve, hy] = await Promise.all([fredSeries('VIXCLS', asOf), fredSeries('T10Y2Y', asOf), fredSeries('BAMLH0A0HYM2', asOf)]);
  return { vix, curve, hy, source: { label: 'FRED, Federal Reserve Bank of St. Louis (VIXCLS, T10Y2Y, BAMLH0A0HYM2)', url: 'https://fred.stlouisfed.org/' } };
}
