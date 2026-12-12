// Catalysts and developments: pure parsing, verification, and de-duplication (no network here).
//
// Event shape: { id, type, title, publishedAt (YYYY-MM-DD the source became public), eventDate (if known),
//   url, sources: [{label, url}], verification, direction (+1 | -1 | null), material (true | false | null), quote }
// verification:
//   'verified-text'  — the underlying disclosure text was read and supports the type/direction
//   'possible'       — filing metadata only (e.g. 8-K item number); shown for review, never scored
import { daysBetween } from './util.js';

export const stripHtml = (html) => String(html || '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&#8217;|&rsquo;/g, "'").replace(/&#822[01];|&[lr]dquo;/g, '"').replace(/\s+/g, ' ').trim();
const sentences = (text) => text.split(/(?<=[.!?])\s+(?=[A-Z"(])/);

/** Direction of a guidance change stated in a results release. Ambiguous or absent → null (no points). */
export function classifyGuidance(text) {
  const up = /\b(rais(?:es|ed|ing)|increas(?:es|ed|ing)|boost(?:s|ed)|lift(?:s|ed))\b[^.]{0,90}\b(guidance|outlook|forecast)\b|\b(guidance|outlook|forecast)\b[^.]{0,60}\b(raised|increased)\b/i;
  const down = /\b(lower(?:s|ed|ing)|reduc(?:es|ed|ing)|cut(?:s|ting)?|trim(?:s|med)|withdr[ae]w(?:s|n)?)\b[^.]{0,90}\b(guidance|outlook|forecast)\b|\b(guidance|outlook|forecast)\b[^.]{0,60}\b(lowered|reduced|withdrawn)\b/i;
  const keep = /\b(reaffirm(?:s|ed)|reiterat(?:es|ed)|maintain(?:s|ed))\b[^.]{0,80}\b(guidance|outlook)\b/i;
  const u = text.match(up), d = text.match(down);
  if (u && d) return { direction: null, label: 'ambiguous', quote: `${u[0]} … ${d[0]}`.slice(0, 280) };
  if (u) return { direction: 1, label: 'raised', quote: u[0].slice(0, 280) };
  if (d) return { direction: -1, label: 'lowered', quote: d[0].slice(0, 280) };
  if (keep.test(text)) return { direction: 0, label: 'reaffirmed', quote: text.match(keep)[0].slice(0, 280) };
  return null;
}

const money = (text) => {
  const m = text.match(/\$\s?([\d,]+(?:\.\d+)?)\s?(million|billion|thousand)\b/i);
  if (!m) return null;
  return Number(m[1].replace(/,/g, '')) * { thousand: 1e3, million: 1e6, billion: 1e9 }[m[2].toLowerCase()];
};

/**
 * Classify one 8-K item from its disclosure text. Without text (metadata only) the event is 'possible' and unscored.
 * @param {string} item e.g. '1.01'
 * @param {string|null} text stripped filing text (null = not read)
 * @param {number|null} revenueTTM for materiality (≥ materialShare of revenue)
 */
export function classify8kItem(item, text, revenueTTM, materialShare = 0.01) {
  const base = { item, verification: 'possible', direction: null, material: null, quote: null };
  const names = { '1.01': 'major_contract', '1.02': 'contract_termination', '2.02': 'earnings_release', '2.05': 'restructuring', '2.06': 'impairment' };
  if (!names[item]) return null;
  if (!text) return { ...base, type: names[item], note: 'Filing metadata only — disclosure not read; not scored' };
  const find = (re) => { const s = sentences(text).find((x) => re.test(x)); return s ? s.slice(0, 280) : null; };
  if (item === '1.01') {
    const finance = /(credit agreement|loan agreement|indenture|revolving credit|term loan|notes due|underwriting agreement|merger agreement)/i;
    const commercial = /(contract|award|purchase order|supply agreement|master (?:services|supply) agreement|customer|offtake|power purchase agreement)/i;
    const q = find(commercial);
    if (!q || (finance.test(text) && !/customer|award|purchase order|offtake|supply/i.test(text))) return { ...base, type: 'financing_agreement', verification: 'verified-text', direction: null, material: null, quote: find(finance), note: 'Financing or corporate agreement — no direction assigned' };
    const amt = money(q) ?? money(text);
    const material = amt != null && revenueTTM ? amt / revenueTTM >= materialShare : null;
    return { ...base, type: 'major_contract', verification: 'verified-text', direction: material ? 1 : null, material, amount: amt, quote: q, note: material == null ? 'Contract value or revenue unknown — materiality not established, no points' : material ? null : 'Below materiality threshold' };
  }
  if (item === '1.02') { const q = find(/terminat/i); return q ? { ...base, type: 'contract_termination', verification: 'verified-text', direction: -1, material: true, quote: q } : { ...base, type: 'contract_termination' }; }
  if (item === '2.05') { const q = find(/(restructuring|exit or disposal|workforce reduction|reduction in force|layoff)/i); return q ? { ...base, type: 'restructuring', verification: 'verified-text', direction: -1, material: true, quote: q, amount: money(q) } : { ...base, type: 'restructuring' }; }
  if (item === '2.06') { const q = find(/impairment/i); return q ? { ...base, type: 'impairment', verification: 'verified-text', direction: -1, material: true, quote: q, amount: money(q) } : { ...base, type: 'impairment' }; }
  if (item === '2.02') return { ...base, type: 'earnings_release', verification: 'verified-text', direction: null, material: true, quote: find(/(results|revenue|earnings)/i) };
  return null;
}

/**
 * Merge reports of the same underlying event: same family within `windowDays`, or the same filing URL.
 * Earnings-family events (release, date announcement, provider record, news) merge into one.
 */
export function dedupeEvents(events, windowDays = 5) {
  const fam = (t) => (/^earnings|^guidance/.test(t) ? t.replace(/_(release|news|record|announcement)$/, '') : t);
  const out = [];
  for (const e of events.slice().sort((a, b) => (a.publishedAt < b.publishedAt ? -1 : 1))) {
    const key = fam(e.type);
    const anchor = e.eventDate || e.publishedAt;
    const dup = out.find((x) => (x.url && e.url && x.url === e.url && x.type === e.type) || (fam(x.type) === key && Math.abs(daysBetween(x.eventDate || x.publishedAt, anchor)) <= windowDays));
    if (!dup) { out.push({ ...e, sources: [...(e.sources || (e.url ? [{ label: e.sourceLabel || e.title, url: e.url }] : []))], duplicates: 0 }); continue; }
    dup.duplicates += 1;
    for (const s of e.sources || (e.url ? [{ label: e.sourceLabel || e.title, url: e.url }] : [])) if (!dup.sources.some((x) => x.url === s.url)) dup.sources.push(s);
    // keep the strongest verification and any verified direction
    const rank = { confirmed: 3, 'verified-text': 2, estimated: 1, possible: 0 };
    if ((rank[e.verification] ?? 0) > (rank[dup.verification] ?? 0)) Object.assign(dup, { verification: e.verification, direction: e.direction ?? dup.direction, eventDate: e.eventDate || dup.eventDate, quote: e.quote || dup.quote, title: e.title });
    if (dup.direction == null && e.direction != null && e.verification !== 'possible') dup.direction = e.direction;
  }
  return out;
}
