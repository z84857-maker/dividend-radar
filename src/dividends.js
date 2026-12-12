import { daysBetween } from './util.js';

export const specialLabel = (label) => /special|supplemental|one[- ]time|extra|irregular/i.test(label || '');

// A large raise can persist. Require a return to the prior range, or, at the
// open end of the series, an extra payment well before the next expected date.
function isolatedSpike(row, prior, next) {
  const last = prior.at(-1);
  if (!last || row.amount < 2.5 * last.amount) return false;
  const comparable = d => (d.splitAdjusted ?? null) === (row.splitAdjusted ?? null);
  if (!comparable(last)) return false;
  if (next) {
    return comparable(next) && row.amount >= 2.5 * next.amount &&
      next.amount >= last.amount * 0.67 && next.amount <= last.amount * 1.5;
  }

  const recent = prior.slice(-4);
  if (recent.length < 4 || !recent.every(d => comparable(d) && row.amount >= 2.5 * d.amount)) return false;
  const gaps = recent.slice(1).map((d, i) => daysBetween(recent[i].exDate, d.exDate));
  const interval = gaps.sort((a, b) => a - b)[1];
  const elapsed = daysBetween(last.exDate, row.exDate);
  return gaps.every(g => Math.abs(g - interval) <= interval * 0.3) &&
    elapsed >= 0 && elapsed < interval * 0.6;
}

export function classifySpecials(dividends = []) {
  const rows = dividends.map(d => d.kind === 'special' || specialLabel(d.label)
    ? { ...d, kind: 'special' } : { ...d, kind: d.kind || 'regular' });
  const candidates = rows.filter(d => d.kind === 'regular' && d.amount > 0 && !d.synthetic && !d.approxDate)
    .sort((a, b) => a.exDate.localeCompare(b.exDate));
  const prior = [];
  for (const [i, row] of candidates.entries()) {
    if (isolatedSpike(row, prior, candidates[i + 1])) {
      row.kind = 'special';
      row.label = [row.label, 'Likely special (inferred)'].filter(Boolean).join(' · ');
    } else prior.push(row);
  }
  return rows;
}
