// Catalysts and developments: pure parsing, verification, de-duplication and scoring (no network here).
//
// Event shape: { id, type, title, publishedAt (YYYY-MM-DD the source became public), eventDate (if known),
//   url, sources: [{label, url}], verification, direction (+1 | -1 | null), material (true | false | null), quote }
// verification:
//   'confirmed'      — the company (filing or IR release) explicitly states the date (earnings dates only)
//   'verified-text'  — the underlying disclosure text was read and supports the type/direction
//   'estimated'      — a provider date the company has not confirmed
//   'possible'       — filing metadata only (e.g. 8-K item number); shown for review, never scored
import { addDays, daysBetween, round, clamp } from './util.js';

const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
const MON_IDX = Object.fromEntries(MONTHS.split('|').map((m, i) => [m.toLowerCase(), i + 1]));
export const stripHtml = (html) => String(html || '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&#8217;|&rsquo;/g, "'").replace(/&#822[01];|&[lr]dquo;/g, '"').replace(/\s+/g, ' ').trim();
const sentences = (text) => text.split(/(?<=[.!?])\s+(?=[A-Z"(])/);

/** Find an explicit future earnings date the company announces ("will report ... results on February 3, 2027"). */
export function parseEarningsDateAnnouncement(text, publishedAt) {
  for (const s of sentences(text)) {
    if (!/(results|earnings)/i.test(s) || !/(will|to)\s+(report|release|announce|host|hold|issue|discuss)/i.test(s)) continue;
    const re = new RegExp(`(${MONTHS})\\s+(\\d{1,2}),?\\s*(\\d{4})?`, 'gi');
    let m;
    while ((m = re.exec(s))) {
      const mon = MON_IDX[m[1].toLowerCase()], day = Number(m[2]);
      let year = m[3] ? Number(m[3]) : Number(publishedAt.slice(0, 4));
      let d = `${year}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      if (!m[3] && d < publishedAt) { year += 1; d = `${year}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`; }
      if (d >= publishedAt && daysBetween(publishedAt, d) <= 120) return { date: d, quote: s.slice(0, 280) };
    }
  }
  return null;
}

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

/**
 * Score upcoming catalysts and recent developments as of `asOf`. Events published after the cutoff are excluded.
 * Returns the exact contribution of each event.
 */
export function scoreCatalysts(events, asOf, cfg) {
  const C = cfg.rules.catalyst, D = cfg.rules.developments;
  const afterCutoff = [], upcoming = [], developments = [];
  for (const e of events) {
    if (e.publishedAt && e.publishedAt > asOf) { afterCutoff.push({ ...e, excluded: 'published after the ranking cutoff' }); continue; }
    const when = e.eventDate || e.publishedAt;
    if (e.eventDate && e.eventDate > asOf) {
      const inDays = daysBetween(asOf, e.eventDate);
      if (inDays >= 1 && inDays <= C.upcomingDays) upcoming.push({ ...e, inDays });
      continue;
    }
    const age = daysBetween(when, asOf);
    if (age >= 0 && age <= D.recentDays) developments.push({ ...e, ageDays: age });
  }
  // upcoming: best single event (confirmed beats estimated); 'possible' never scores
  let best = null;
  for (const u of upcoming) {
    const f = u.verification === 'confirmed' ? C.confirmed : u.verification === 'estimated' ? C.estimated : u.verification === 'verified-text' ? C.estimated : 0;
    u.fraction = f;
    if (!best || f > best.fraction) best = u;
  }
  const upcomingFraction = best?.fraction ?? 0;
  for (const u of upcoming) u.points = u === best ? round(upcomingFraction * cfg.weights.catalyst, 2) : 0;
  // developments: signed, decayed; unknown direction or unverified → 0
  let net = 0;
  for (const d of developments) {
    const w = D.points[d.subtype || d.type] ?? 0;
    const scorable = d.verification !== 'possible' && d.direction != null && d.direction !== 0 && w !== 0 && (d.material !== false);
    const decay = 0.5 ** (d.ageDays / D.halfLifeDays);
    d.rawFraction = scorable ? round(Math.abs(w) * Math.sign(d.direction) * decay, 4) : 0;
    d.reason = scorable ? null : d.verification === 'possible' ? 'Not verified from the disclosure' : d.direction == null ? 'Direction unknown' : d.material === false ? 'Below materiality threshold' : 'Neutral';
    net += d.rawFraction;
  }
  const devFraction = clamp(net, -1, 1);
  const scale = net === 0 ? 0 : devFraction / net;
  for (const d of developments) d.points = round(d.rawFraction * scale * cfg.weights.developments, 2);
  return { upcomingFraction, upcoming: upcoming.sort((a, b) => a.inDays - b.inDays), best, developments, devFraction, afterCutoff };
}
