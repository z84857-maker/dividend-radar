// Live catalyst feed: SEC 8-K filings (read and classified from the disclosure text), late-filing notices, and the
// FMP earnings calendar (dates labeled Estimated unless a company filing states them). Bounded: at most
// MAX_DOCS documents are read per company per refresh.
import { addDays, iso } from '../util.js';
import { fetchStatus, STATUS } from '../net.js';
import { stripHtml, parseEarningsDateAnnouncement, classifyGuidance, classify8kItem, dedupeEvents } from '../catalysts.js';

const MAX_DOCS = 6;
let secLast = 0;
const throttle = async () => { const w = 120 - (Date.now() - secLast); if (w > 0) await new Promise((r) => setTimeout(r, w)); secLast = Date.now(); };
const sec = (url, as = 'json', ttlHours = 24) => fetchStatus(url, { headers: { 'User-Agent': process.env.SEC_USER_AGENT || '', Accept: as === 'json' ? 'application/json' : 'text/html' }, as, ttlHours, maxStaleHours: 96, throttle, label: 'SEC', timeoutMs: 20000 });
const fmp = (endpoint, params) => fetchStatus(`https://financialmodelingprep.com/stable/${endpoint}?${new URLSearchParams({ ...params, apikey: process.env.FMP_API_KEY || '' })}`, { cacheKey: `fmp_${endpoint}_${JSON.stringify(params)}`, ttlHours: 12, maxStaleHours: 30, validate: (j) => (j && !Array.isArray(j) && j['Error Message'] ? j['Error Message'] : true), label: 'FMP earnings' });

async function filingText(cik, acc, primary) {
  const base = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${acc}`;
  const idx = await sec(`${base}/index.json`, 'json', 24 * 30);
  const files = idx.status === STATUS.OK ? (idx.data?.directory?.item || []).map((x) => x.name) : [];
  const ex99 = files.find((n) => /ex-?99/i.test(n) && /\.htm/i.test(n));
  const parts = [];
  for (const f of [primary, ex99].filter(Boolean)) {
    const r = await sec(`${base}/${f}`, 'text', 24 * 30);
    if (r.status === STATUS.OK) parts.push(stripHtml(r.data).slice(0, 150000));
  }
  return { text: parts.join(' '), urlEx99: ex99 ? `${base}/${ex99}` : null, ok: parts.length > 0 };
}

export async function liveCatalysts(ticker, asOf, { cik, revenueTTM } = {}) {
  const events = [], sources = [];
  let status = STATUS.OK, error = null, fetchedAt = null;
  let lastEarningsFiling = null;
  if (cik) {
    const sub = await sec(`https://data.sec.gov/submissions/CIK${cik}.json`, 'json', 6);
    if (sub.status === STATUS.OK) {
      fetchedAt = sub.fetchedAt;
      const r = sub.data.filings.recent;
      const since = addDays(asOf, -120);
      let docs = 0;
      for (let i = 0; i < r.form.length; i++) {
        const filed = r.filingDate[i];
        if (filed < since) break;
        const acc = r.accessionNumber[i].replaceAll('-', '');
        const url = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${acc}/${r.primaryDocument[i]}`;
        if (/^NT 10-[QK]/.test(r.form[i])) {
          events.push({ id: `${ticker}-${acc}-nt`, type: 'late_filing', title: `${r.form[i]}: notice of late ${r.form[i].slice(3)} filing`, publishedAt: filed, url, sources: [{ label: `SEC ${r.form[i]}`, url }], verification: 'verified-text', direction: -1, material: true, quote: 'Form NT filed: the company could not file its periodic report on time.' });
          continue;
        }
        if (r.form[i] !== '8-K') continue;
        const items = String(r.items[i] || '').split(',').map((x) => x.trim()).filter(Boolean);
        if (items.includes('2.02') && !lastEarningsFiling) lastEarningsFiling = filed;
        const relevant = items.filter((it) => ['1.01', '1.02', '2.02', '2.05', '2.06', '7.01', '8.01'].includes(it));
        if (!relevant.length) continue;
        let doc = null;
        if (docs < MAX_DOCS && filed >= addDays(asOf, -60)) { docs++; doc = await filingText(cik, acc, r.primaryDocument[i]); }
        const text = doc?.ok ? doc.text : null;
        const srcs = [{ label: `SEC 8-K (Items ${items.join(', ')}), filed ${filed}`, url }, ...(doc?.urlEx99 ? [{ label: 'Exhibit 99 press release', url: doc.urlEx99 }] : [])];
        for (const it of relevant) {
          if (it === '7.01' || it === '8.01' || it === '2.02') {
            const ann = text ? parseEarningsDateAnnouncement(text, filed) : null;
            if (ann) events.push({ id: `${ticker}-${acc}-date`, type: 'earnings', title: `Earnings report scheduled ${ann.date}`, publishedAt: filed, eventDate: ann.date, url, sources: srcs, verification: 'confirmed', direction: null, material: true, quote: ann.quote });
          }
          if (it === '2.02') {
            const g = text ? classifyGuidance(text) : null;
            events.push({ id: `${ticker}-${acc}-202`, type: 'earnings_release', title: 'Quarterly results released (8-K Item 2.02)', publishedAt: filed, eventDate: filed, url, sources: srcs, verification: text ? 'verified-text' : 'possible', direction: null, material: true, quote: null });
            if (g && g.label !== 'ambiguous') events.push({ id: `${ticker}-${acc}-guid`, type: 'guidance', subtype: g.direction > 0 ? 'guidance_raised' : g.direction < 0 ? 'guidance_lowered' : 'guidance_reaffirmed', title: `Guidance ${g.label}`, publishedAt: filed, eventDate: filed, url: doc?.urlEx99 || url, sources: srcs, verification: 'verified-text', direction: g.direction || null, material: true, quote: g.quote });
            else if (g?.label === 'ambiguous') events.push({ id: `${ticker}-${acc}-guid`, type: 'guidance', subtype: 'guidance_unclear', title: 'Guidance change (direction unclear)', publishedAt: filed, eventDate: filed, url, sources: srcs, verification: 'verified-text', direction: null, material: null, quote: g.quote });
            continue;
          }
          const c = classify8kItem(it, text, revenueTTM);
          if (c) events.push({ id: `${ticker}-${acc}-${it}`, type: c.type, title: `${c.type.replace(/_/g, ' ')} (8-K Item ${it})`, publishedAt: filed, eventDate: filed, url, sources: srcs, verification: c.verification, direction: c.direction, material: c.material, quote: c.quote, note: c.note || null, amount: c.amount ?? null });
        }
      }
      sources.push({ label: 'SEC EDGAR filings (8-K, NT 10-Q/10-K)', url: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${cik}&type=8-K`, fetchedAt });
    } else { status = sub.status; error = sub.error; }
  }
  // provider earnings calendar: always 'estimated' unless a company filing states the same date
  let last = null, providerNext = null, providerError = null;
  if (process.env.FMP_API_KEY) {
    const e = await fmp('earnings', { symbol: ticker });
    if (e.status === STATUS.OK && Array.isArray(e.data)) {
      const rows = e.data.slice().sort((a, b) => (a.date < b.date ? -1 : 1));
      const done = rows.filter((x) => x.epsActual != null && x.date <= asOf).at(-1);
      const next = rows.find((x) => x.date > asOf);
      if (done) last = { date: done.date, epsActual: done.epsActual, epsEstimate: done.epsEstimated, surprisePct: done.epsEstimated ? (done.epsActual - done.epsEstimated) / Math.abs(done.epsEstimated) : null, source: 'FMP' };
      if (next) {
        providerNext = next.date;
        events.push({ id: `${ticker}-fmp-${next.date}`, type: 'earnings', title: `Earnings report expected ${next.date}`, publishedAt: e.fetchedAt.slice(0, 10) <= asOf ? e.fetchedAt.slice(0, 10) : asOf, eventDate: next.date, url: `https://financialmodelingprep.com/financial-summary/${ticker}`, sources: [{ label: 'FMP earnings calendar (provider estimate)', url: `https://financialmodelingprep.com/financial-summary/${ticker}` }], verification: 'estimated', direction: null, material: true });
      }
      sources.push({ label: 'FMP earnings calendar & EPS estimates', url: `https://financialmodelingprep.com/financial-summary/${ticker}`, fetchedAt: e.fetchedAt });
    } else if (e.status !== STATUS.OK) providerError = `FMP earnings calendar ${e.status.replace('_', ' ')} — earnings dates and EPS surprise unavailable; SEC filings still used`;
  }
  if (!last && lastEarningsFiling) last = { date: lastEarningsFiling, surprisePct: null, source: 'SEC 8-K Item 2.02', note: 'No consensus estimate available — surprise unknown' };
  const merged = dedupeEvents(events);
  const nextEv = merged.filter((x) => x.type === 'earnings' && x.eventDate > asOf).sort((a, b) => (a.eventDate < b.eventDate ? -1 : 1))[0];
  const earnings = {
    last,
    next: nextEv ? { date: nextEv.eventDate, status: nextEv.verification === 'confirmed' ? 'confirmed' : 'estimated', confirmed: nextEv.verification === 'confirmed', source: nextEv.sources?.[0]?.label } : null,
  };
  return { status, error: error || providerError, providerError, fetchedAt: fetchedAt || iso(Date.now()), events: merged, earnings, sources, providerNext };
}
