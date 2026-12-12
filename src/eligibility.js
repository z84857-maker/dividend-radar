// Category-specific eligibility: the inputs a stock must have — present, verified and current as of the ranking's
// market date — before it can become a finalist. Each failed check returns a plain reason the UI can show.
import { daysBetween } from './util.js';
import { tradingDaysBetween } from './calendar.js';

const st = (s, k) => s?.inputs?.[k];
const fresh = (obs, asOf, maxTradingDays) => obs && tradingDaysBetween(obs, asOf) <= maxTradingDays;

function checkPrices(s, asOf, E, out) {
  const p = st(s, 'prices');
  if (!p) return out.push('no input metadata (data source unknown)');
  if (p.status !== 'ok') return out.push(`stock prices ${p.status.replace('_', ' ')}${p.note ? ` (${p.note.slice(0, 90)})` : ''}`);
  if (!fresh(p.observedAt, asOf, E.priceMaxTradingDays)) out.push(`stock prices stale (last bar ${p.observedAt})`);
}
function checkPeriod(label, inp, asOf, maxDays, out) {
  if (!inp) return out.push(`${label} missing`);
  if (inp.status !== 'ok') return out.push(`${label} ${inp.status.replace('_', ' ')}${inp.note ? ` (${inp.note.slice(0, 90)})` : ''}`);
  if (!inp.observedAt || daysBetween(inp.observedAt, asOf) > maxDays) out.push(`${label} stale (period ending ${inp.observedAt || 'unknown'})`);
}

/**
 * @param {'dividend'} category
 * @param {object} s snapshot
 * @param {{asOf}} ctx
 * @returns {{eligible: boolean, reasons: string[], disclosures: string[]}}
 */
export function checkEligibility(category, s, ctx, cfg) {
  const E = cfg.eligibility, asOf = ctx.asOf, reasons = [], disclosures = [];
  if (!s) return { eligible: false, reasons: ['no data'], disclosures };
  if (category === 'dividend') {
    checkPrices(s, asOf, E, reasons);
    const d = st(s, 'dividends');
    if (!d) reasons.push('dividend data source unknown');
    else if (d.status === 'empty') reasons.push('no regular dividend on record');
    else if (d.status !== 'ok') reasons.push(`dividend data ${d.status.replace('_', ' ')} — cannot verify payments`);
    else {
      const verified = (s.dividends || []).filter((x) => x.kind === 'regular' && !x.synthetic && x.exDate <= asOf).at(-1);
      if (!verified) reasons.push('no verified regular dividend (only historical estimates)');
      else if (verified.approxDate) disclosures.push(`Dividend verified from the company's filings (quarter ending ${verified.exDate}); provider ex-dividend dates were unavailable.`);
      else if (daysBetween(verified.exDate, asOf) > E.dividendMaxGapDays) reasons.push(`last verified regular dividend ${verified.exDate} is older than ${E.dividendMaxGapDays} days`);
    }
    checkPeriod('payout/coverage financials', st(s, 'dividendFinancials'), asOf, E.financialsMaxDays, reasons);
    if (st(s, 'dividendFinancials')?.basis === 'fiscal-year' && st(s, 'dividendFinancials')?.note) disclosures.push(st(s, 'dividendFinancials').note);
  }
  return { eligible: reasons.length === 0, reasons, disclosures };
}

/** Summarize why candidates were excluded: [{reason, count, tickers}] most common first. */
export function exclusionSummary(rows) {
  const m = new Map();
  for (const r of rows) for (const reason of r.exclusions || []) {
    const key = reason.replace(/\(.*?\)/g, '').replace(/\d{4}-\d{2}-\d{2}/g, '').replace(/\s+/g, ' ').trim();
    if (!m.has(key)) m.set(key, { reason: key, count: 0, tickers: [] });
    const e = m.get(key); e.count++; e.tickers.push(r.ticker);
  }
  return [...m.values()].sort((a, b) => b.count - a.count);
}
