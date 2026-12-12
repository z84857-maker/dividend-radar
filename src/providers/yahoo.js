// Free price source: Yahoo Finance chart endpoint (no key, unofficial — can change without notice; personal use).
// Returns daily OHLCV plus dividend and split events.
import { addDays, iso } from '../util.js';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

/** Pure parser for the chart JSON (exported for tests). */
export function parseChart(j) {
  const r = j?.chart?.result?.[0];
  if (!r) throw new Error(`Yahoo: ${j?.chart?.error?.description || 'no data'}`);
  const ts = r.timestamp || [], q = r.indicators?.quote?.[0] || {};
  const tz = r.meta?.gmtoffset ?? -18000;
  const day = (t) => iso((t + tz) * 1000);
  const history = [];
  for (let i = 0; i < ts.length; i++) {
    if (q.close?.[i] == null) continue;
    history.push({ d: day(ts[i]), o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i], v: q.volume[i] ?? 0 });
  }
  const splits = Object.values(r.events?.splits || {}).map((s) => ({ date: day(s.date), ratio: s.numerator / s.denominator })).sort((a, b) => (a.date < b.date ? -1 : 1));
  let divs = Object.values(r.events?.dividends || {}).map((d) => ({ exDate: day(d.date), amount: d.amount })).sort((a, b) => (a.exDate < b.exDate ? -1 : 1));
  divs = splitAdjust(divs, splits);
  return { history, dividends: classifySpecials(divs), splits, meta: { currency: r.meta?.currency, name: r.meta?.longName || r.meta?.shortName, exchange: r.meta?.fullExchangeName } };
}

/** Yahoo usually returns split-adjusted dividends. Only adjust if the amounts visibly jump by the split ratio. */
export function splitAdjust(divs, splits) {
  const out = divs.map((d) => ({ ...d, splitAdjusted: d.splitAdjusted ?? null }));
  for (const s of splits) {
    if (!(s.ratio > 1)) continue;
    const before = out.filter((d) => d.exDate < s.date).slice(-2), after = out.filter((d) => d.exDate >= s.date).slice(0, 2);
    if (!before.length || !after.length) continue;
    const jump = Math.min(...before.map((d) => d.amount)) / Math.max(...after.map((d) => d.amount));
    if (jump > s.ratio * 0.75) {
      for (const d of out) if (d.exDate < s.date) {
        d.amount = +(d.amount / s.ratio).toFixed(6);
        d.splitAdjusted = true;
      }
    }
  }
  return out;
}

/** Yahoo doesn't label specials. Flag a payment ≥ 2.5× the median of its neighbours as a likely special (shown in the UI). */
export function classifySpecials(divs) {
  return divs.map((d, i) => {
    const nb = divs.slice(Math.max(0, i - 4), i).concat(divs.slice(i + 1, i + 5)).map((x) => x.amount).sort((a, b) => a - b);
    const med = nb.length ? nb[Math.floor(nb.length / 2)] : null;
    const special = med && d.amount >= med * 2.5;
    return { ...d, kind: special ? 'special' : 'regular', label: special ? 'Likely special (≥2.5× regular amount, inferred)' : null };
  });
}

// ---- polite fetching: cookie + crumb (as yfinance does), one request at a time, retries on 429, 12h cache ----
import fs from 'node:fs';
import path from 'node:path';
const CACHE = path.resolve('data/cache');
let session = null, lastReq = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getSession() {
  if (session && Date.now() - session.at < 3600e3) return session;
  session = { cookie: '', crumb: '', at: Date.now() };
  try {
    const r = await fetch('https://fc.yahoo.com', { headers: { 'User-Agent': UA }, redirect: 'manual' });
    const set = r.headers.getSetCookie?.() || [];
    session.cookie = set.map((c) => c.split(';')[0]).join('; ');
    if (session.cookie) {
      const c = await fetch('https://query2.finance.yahoo.com/v1/test/getcrumb', { headers: { 'User-Agent': UA, Cookie: session.cookie } });
      if (c.ok) session.crumb = (await c.text()).trim();
    }
  } catch { /* fall back to cookieless requests */ }
  return session;
}

async function getJson(pathAndQuery, tries = 4) {
  const s = await getSession();
  for (let i = 0; i < tries; i++) {
    const wait = 700 - (Date.now() - lastReq); if (wait > 0) await sleep(wait);
    lastReq = Date.now();
    const host = i % 2 ? 'query2' : 'query1';
    const url = `https://${host}.finance.yahoo.com${pathAndQuery}${s.crumb ? `&crumb=${encodeURIComponent(s.crumb)}` : ''}`;
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...(s.cookie ? { Cookie: s.cookie } : {}) } });
    if (res.ok) return res.json();
    if (res.status === 429 || res.status >= 500) { await sleep([2000, 5000, 12000, 20000][i]); if (res.status === 401) session = null; continue; }
    if (res.status === 401) { session = null; await getSession(); continue; }
    throw new Error(`Yahoo ${res.status}`);
  }
  throw new Error('Yahoo rate limit (429) — try Refresh again in a few minutes');
}

export async function yahooSeries(ticker, asOf, days = 560) {
  const sym = ticker.replace('.', '-');
  const f = path.join(CACHE, `yahoo_${sym}_${asOf}.json`);
  let json;
  if (fs.existsSync(f) && (Date.now() - fs.statSync(f).mtimeMs) < 12 * 3600e3) json = JSON.parse(fs.readFileSync(f, 'utf8'));
  else {
    const p1 = Math.floor(new Date(addDays(asOf, -365 * 26)).getTime() / 1000);
    const p2 = Math.floor(new Date(addDays(asOf, 1)).getTime() / 1000);
    try {
      json = await getJson(`/v8/finance/chart/${encodeURIComponent(sym)}?period1=${p1}&period2=${p2}&interval=1d&events=div%2Csplit&includeAdjustedClose=true`);
    } catch (e) { throw new Error(`${e.message} for ${ticker}`); }
    fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(f, JSON.stringify(json));
  }
  const parsed = parseChart(json);
  // keep ~2 years of daily bars for scoring; dividends keep full history for consistency/growth
  parsed.history = parsed.history.filter((x) => x.d >= addDays(asOf, -days) && x.d <= asOf);
  return parsed;
}
