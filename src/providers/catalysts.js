// SEC disclosures relevant to dividend coverage and late filing checks.
import { addDays, iso } from '../util.js';
import { fetchStatus, STATUS } from '../net.js';
import { stripHtml, classifyGuidance, classify8kItem, dedupeEvents } from '../catalysts.js';

const MAX_DOCS = 6;
let secLast = 0;
const throttle = async () => { const w = 120 - (Date.now() - secLast); if (w > 0) await new Promise((r) => setTimeout(r, w)); secLast = Date.now(); };
const sec = (url, as = 'json', ttlHours = 24) => fetchStatus(url, { headers: { 'User-Agent': process.env.SEC_USER_AGENT || '', Accept: as === 'json' ? 'application/json' : 'text/html' }, as, ttlHours, maxStaleHours: 96, throttle, label: 'SEC', timeoutMs: 20000 });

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
        const relevant = items.filter((it) => ['2.02', '2.05', '2.06'].includes(it));
        if (!relevant.length) continue;
        let doc = null;
        if (docs < MAX_DOCS && filed >= addDays(asOf, -60)) { docs++; doc = await filingText(cik, acc, r.primaryDocument[i]); }
        const text = doc?.ok ? doc.text : null;
        const srcs = [{ label: `SEC 8-K (Items ${items.join(', ')}), filed ${filed}`, url }, ...(doc?.urlEx99 ? [{ label: 'Exhibit 99 press release', url: doc.urlEx99 }] : [])];
        for (const it of relevant) {
          if (it === '2.02') {
            const g = text ? classifyGuidance(text) : null;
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
  return { status, error, fetchedAt: fetchedAt || iso(Date.now()), events: dedupeEvents(events), sources };
}
