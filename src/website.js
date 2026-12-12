// Snapshot-only information. Never use a developing session for scores or returns.
import { nowET, marketOpen } from './calendar.js';
import { addDays } from './util.js';
import { cikFor, secGet } from './providers/live.js';
import { filingText } from './providers/catalysts.js';
import { fetchStatus } from './net.js';

async function newsFor(ticker, date) {
  const { cik } = await cikFor(ticker);
  if (!cik) return null;
  const sub = await secGet(`https://data.sec.gov/submissions/CIK${cik}.json`, 0,
    { maxStaleHours: 0, retries: 1 });
  const r = sub.data?.filings?.recent;
  if (!Array.isArray(r?.form)) return null;
  const items = [];
  let scanned = 0, incomplete = false;
  for (let i = 0; i < r.form.length && scanned < 6; i++) {
    const filed = r.filingDate[i];
    if (filed < addDays(date, -30)) break;
    if (!/^8-K(\/A)?$/.test(r.form[i])) continue;
    const codes = String(r.items[i]).split(',').map(x => x.trim());
    const earnings = codes.includes('2.02');
    if (!earnings && !codes.includes('7.01') && !codes.includes('8.01')) continue;
    scanned++;
    const acc = r.accessionNumber[i].replaceAll('-', '');
    const primary = r.primaryDocument[i];
    const doc = await filingText(cik, acc, primary);
    if (!doc.complete) incomplete = true;
    // Quote the disclosure verbatim. A mention alone does not establish a raise or cut.
    const excerpt = doc.parts.flatMap(text => text.split(/(?<=[.!?])\s+/))
      .find(sentence => /\bdividends?\b/i.test(sentence) && /\b(declar\w*|rais\w*|increas\w*|cut\w*|reduc\w*|suspend\w*|suspension|special|discontinu\w*|payable)\b/i.test(sentence));
    if (!excerpt && !earnings) continue;
    const start = Math.max(0, (excerpt?.search(/dividend/i) ?? 0) - 100);
    items.push({ ticker, filed, earnings, form: r.form[i], accepted: r.acceptanceDateTime?.[i],
      excerpt: excerpt && ((start ? '…' : '') + excerpt.slice(start, start + 260) + (excerpt.length > start + 260 ? '…' : '')),
      url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${acc}/${r.accessionNumber[i]}-index.html` });
  }
  return { items, incomplete };
}

export async function websiteUpdates(watchlist, now = new Date()) {
  const { date } = nowET(now);
  const items = [], unavailable = [], quotes = {};
  const open = marketOpen(now);
  let limited = false;
  for (const { ticker } of watchlist) {
    const news = await newsFor(ticker, date);
    if (!news || news.incomplete) unavailable.push(ticker);
    if (news) items.push(...news.items);
    if (!open || limited) continue;
    const symbol = encodeURIComponent(ticker.replace('.', '-'));
    const result = await fetchStatus(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=1d&interval=5m`,
      { label: 'Yahoo', headers: { 'User-Agent': 'Mozilla/5.0' }, retries: 0, cacheKey: null });
    limited = result.httpStatus === 429;
    const meta = result.data?.chart?.result?.[0]?.meta;
    const stamp = new Date(meta?.regularMarketTime * 1000);
    if (meta?.currency === 'USD' && Number.isFinite(meta.regularMarketPrice) && meta.regularMarketPrice > 0 &&
        stamp <= new Date(result.fetchedAt) && nowET(stamp).date === date && marketOpen(stamp)) {
      quotes[ticker] = { price: meta.regularMarketPrice, at: stamp.toISOString() };
    }
  }
  if (watchlist.length && unavailable.length === watchlist.length && !items.length) throw new Error('SEC news unavailable');
  items.sort((a, b) => (b.accepted || b.filed).localeCompare(a.accepted || a.filed));
  return { at: now.toISOString(), open, items, unavailable, quotes };
}
