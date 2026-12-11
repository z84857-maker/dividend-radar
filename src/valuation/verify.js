// Verify a tagged XBRL value against the filing document's own tables. Pure (no I/O).
// The filing HTML is reduced to text; the value is searched in the scales the document uses (millions, thousands, units),
// formatted the way financial tables print numbers ("75,048", "(1,649)"). A match counts as verified only when a line
// label for that item appears just before the number, and the table it sits in is identified by the nearest preceding
// statement heading.

export function htmlToText(html) {
  return String(html)
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<ix:header[\s\S]*?<\/ix:header>/gi, ' ')
    .replace(/<\/(td|th)>/gi, ' | ').replace(/<\/(tr|p|div|br|li|h\d)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;|&#xa0;/gi, ' ').replace(/&amp;/g, '&').replace(/&#8217;|&rsquo;/g, '’').replace(/&#8212;|&mdash;/g, '—').replace(/&#8211;|&ndash;/g, '–').replace(/&#\d+;/g, ' ').replace(/&[a-z]+;/gi, ' ')
    .replace(/\(\s*\|\s*/g, '(').replace(/\s*\|\s*\)/g, ')').replace(/\$\s*\|\s*/g, '$ ')
    .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/(\| ){2,}/g, '| ');
}

/** Dominant reporting scale declared by the document ("in millions" / "in thousands"). */
export function documentScale(text) {
  const head = text.slice(0, 600000).toLowerCase();
  const m = (head.match(/in millions/g) || []).length, t = (head.match(/in thousands/g) || []).length;
  return m >= t && m > 0 ? { scale: 1e6, label: 'millions' } : t > 0 ? { scale: 1e3, label: 'thousands' } : { scale: 1, label: 'units' };
}

const fmt = (n, decimals = 0) => n.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const HEADINGS = [
  [/consolidated statements? of (earnings|operations|income)|statements? of (consolidated )?(earnings|operations|income)/gi, 'Consolidated statement of earnings'],
  [/consolidated statements? of comprehensive (income|earnings)/gi, 'Consolidated statement of comprehensive income'],
  [/consolidated balance sheets?|balance sheets?/gi, 'Consolidated balance sheet'],
  [/consolidated statements? of cash flows?|statements? of cash flows?/gi, 'Consolidated statement of cash flows'],
  [/management.s discussion and analysis/gi, "Management's discussion and analysis"],
  [/notes? to (the )?(unaudited )?consolidated financial statements/gi, 'Notes to the financial statements'],
  [/selected financial data|financial highlights/gi, 'Financial highlights'],
];
function sectionAt(text, pos) {
  let best = null;
  const lo = Math.max(0, pos - 40000), window = text.slice(lo, pos);
  for (const [re, name] of HEADINGS) {
    re.lastIndex = 0; let m;
    while ((m = re.exec(window))) if (!best || m.index + lo > best.pos) best = { pos: m.index + lo, name, heading: m[0] };
  }
  return best;
}

/**
 * value: normalized value (USD or shares). words: label keywords for the line item. Returns a verification record.
 * Options: negativeInParens (cash outflows are printed in parentheses), preferStatement (e.g. 'cash flows').
 */
export function verifyValue(text, value, words, { scale = null, preferSection = null, allowAbs = true } = {}) {
  if (value == null) return { status: 'not-checked', reason: 'no value' };
  const docScale = scale || documentScale(text);
  const scales = [docScale, ...[{ scale: 1e6, label: 'millions' }, { scale: 1e3, label: 'thousands' }, { scale: 1, label: 'units' }].filter((s) => s.scale !== docScale.scale)];
  const lower = text.toLowerCase();
  const candidates = [];
  for (const s of scales) {
    const v = value / s.scale;
    if (Math.abs(v) < 1) continue;
    // tables print whole numbers or one/two decimals (e.g. "75,048", "1,136.4", "13.35"); try each form the value supports
    const pats = [];
    for (const dec of [0, 1, 2]) {
      const r = Math.round(Math.abs(v) * 10 ** dec) / 10 ** dec;
      if (dec > 0 && Math.abs(Math.abs(v) - r) > 1e-6 * Math.max(1, Math.abs(v))) continue; // value has more precision than this form
      if (dec === 0 && Math.abs(Math.abs(v) - r) > 1e-6) continue;
      const shown = fmt(r, dec);
      pats.push(shown);
      if (Math.abs(v) >= 1000) pats.push(shown.replace(/,/g, ''));
    }
    if (!pats.length) pats.push(fmt(Math.abs(v), 2));
    for (const p of pats) {
      const re = new RegExp(`(?<![\\d.,])\\(?\\$?\\s?${esc(p)}\\)?(?![\\d,]|\\.\\d)`, 'g');
      let m;
      while ((m = re.exec(text))) {
        const pos = m.index;
        const before = lower.slice(Math.max(0, pos - 260), pos);
        const labelHit = words.find((w) => before.includes(w));
        const negative = /^\(/.test(m[0]) || /\(\s*$/.test(text.slice(Math.max(0, pos - 2), pos));
        candidates.push({ pos, shown: m[0].trim(), scale: s, labelHit, negative, sec: sectionAt(text, pos) });
      }
    }
    if (candidates.some((c) => c.labelHit)) break;
  }
  if (!candidates.length) return { status: 'not-found', reason: `${fmt(value / docScale.scale)} (${docScale.label}) does not appear in the document`, scale: docScale.label };
  const scored = candidates.map((c) => ({ ...c, score: (c.labelHit ? 10 : 0) + (preferSection && c.sec?.name.toLowerCase().includes(preferSection) ? 5 : 0) + (c.sec ? 1 : 0) }))
    .sort((a, b) => b.score - a.score || a.pos - b.pos);
  const best = scored[0];
  const snippet = text.slice(Math.max(0, best.pos - 120), best.pos + best.shown.length + 20).replace(/\s+/g, ' ').trim();
  return {
    status: best.labelHit ? 'verified' : 'number-only',
    reportedAs: best.shown, reportedScale: best.scale.label, label: best.labelHit || null,
    section: best.sec?.name || 'not identified', heading: best.sec?.heading || null,
    snippet: snippet.length > 220 ? `…${snippet.slice(-220)}` : snippet,
    occurrences: candidates.length,
    reason: best.labelHit ? null : 'number found, but no matching line label just before it',
  };
}

/** Short excerpt (≤ maxLen chars) around the first sentence matching all of `terms` — for management explanations. */
export function excerpt(text, terms, { maxLen = 420, after = 0 } = {}) {
  const lower = text.toLowerCase();
  let idx = after;
  while (true) {
    const i = lower.indexOf(terms[0].toLowerCase(), idx);
    if (i < 0) return null;
    const start = Math.max(lower.lastIndexOf('\n', i), lower.lastIndexOf('. ', i) + 1, 0);
    const endDot = lower.indexOf('. ', i + 1), endNl = lower.indexOf('\n', i + 1);
    let end = Math.min(...[endDot + 1, endNl].filter((x) => x > 0)); if (!Number.isFinite(end)) end = i + maxLen;
    const s = text.slice(start, end).trim();
    if (terms.every((t) => s.toLowerCase().includes(t.toLowerCase())) && s.length > 40) {
      // extend by one following sentence if short
      let ext = s;
      if (ext.length < 200) { const n2 = lower.indexOf('. ', end + 1); if (n2 > 0 && n2 - start < maxLen) ext = text.slice(start, n2 + 1).trim(); }
      return { text: ext.length > maxLen ? `${ext.slice(0, maxLen - 1)}…` : ext, pos: start };
    }
    idx = i + 1;
  }
}
