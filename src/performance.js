// Pick performance with locked entries and like-for-like benchmark comparisons.
//
// Conventions (also shown in the Performance view):
//  - Entry = closing price of the first trading session AFTER the pick was published (the "next-session close").
//    Once recorded, the entry date and price — and SPY's close on that same session — never change.
//  - Prices are compared on one split-adjusted basis: if the provider's series is later re-based for a split, the
//    saved entry is rescaled by the detected split factor rather than replaced.
//  - Cash dividends (regular and special) with ex-dates after entry and on/before the end session are added once and
//    NOT reinvested: total return = (end price + dividends received) ÷ entry price − 1. SPY is measured the same way.
//  - The stock and SPY are always measured over identical start and end sessions. If either lacks a required bar or
//    its dividend data could not be loaded, the comparison is shown as unavailable rather than estimated.
import { round, addDays } from './util.js';
import { nextTradingDay, isTradingDay } from './calendar.js';

const SPLITS = [2, 3, 4, 5, 8, 10, 15, 20, 1 / 2, 1 / 3, 1 / 4, 1 / 5, 1 / 10, 1 / 20, 3 / 2, 2 / 3];
export const WINDOWS = { short: [['1w', 7], ['4w', 28], ['8w', 56]], long: [['1y', 365], ['3y', 1095], ['5y', 1825]], dividend: [['1y', 365], ['3y', 1095], ['5y', 1825]] };
const barOn = (h, d) => (h || []).find((x) => x.d === d) || null;
const firstSessionOnOrAfter = (d) => (isTradingDay(d) ? d : nextTradingDay(d));

/** Factor that converts a recorded price to the provider's current basis (1 = no split since recording). */
function basisFactor(recorded, current, prev = 1) {
  if (!(recorded > 0) || !(current > 0)) return { factor: prev, checked: false };
  const r = current / recorded;
  if (Math.abs(r - 1) <= 0.02) return { factor: 1, checked: true };
  const s = SPLITS.find((k) => Math.abs(r / k - 1) <= 0.03);
  if (s) return { factor: s, checked: true, split: true };
  return { factor: prev, checked: false, mismatch: round(r, 4) };
}

/** Upgrade a pre-v2 pick record without ever substituting a newer entry. */
export function migratePick(p) {
  if (p.v === 2) return p;
  const target = nextTradingDay(p.published);
  const q = { v: 2, ...p, entry: { targetDate: target, status: 'pending', date: null, price: null, spyDate: null, spyPrice: null, note: null }, basis: { factor: 1 }, spyBasis: { factor: 1 }, dividends: {}, spyDividends: {}, windows: {} };
  if (p.entryPrice > 0 && p.entryDate) {
    if (p.entryDate === target) {
      q.entry = { ...q.entry, status: 'legacy', date: p.entryDate, price: p.entryPrice, note: 'Saved by an earlier version; checked against price history when available.' };
      if (p.benchmark?.from === p.entryDate && p.benchmark?.entry > 0) Object.assign(q.entry, { spyDate: p.entryDate, spyPrice: p.benchmark.entry });
    } else {
      q.entry = { ...q.entry, status: 'unverified', date: p.entryDate, price: p.entryPrice, note: `Saved entry session ${p.entryDate} is not the next session after publication (${target}); kept but flagged, not substituted.` };
    }
  }
  for (const k of ['entryDate', 'entryPrice', 'lastDate', 'lastPrice', 'dividendsReceived', 'totalReturn', 'benchmark', 'excess', 'status']) delete q[k];
  return q;
}

function lockEntry(p, stock, bench, asOf) {
  const e = p.entry;
  if (e.status === 'locked' || e.status === 'unverified') return;
  const h = stock.history || [];
  if (e.status === 'legacy') {
    const bar = barOn(h, e.date);
    if (bar) {
      const b = basisFactor(e.price, bar.c);
      if (b.checked) { e.status = 'locked'; e.note = b.split ? `Verified against history (split-adjusted ×${b.factor}).` : 'Verified against price history.'; p.basis = { factor: b.factor }; }
      else { e.status = 'unverified'; e.note = `Saved entry ${e.price} does not match the provider's close ${bar.c} on ${e.date}; kept but flagged.`; }
    } else if (h.length && h[0].d > e.date) { e.status = 'unverified'; e.note = 'Original entry is outside the available price history and cannot be re-verified; saved value kept.'; }
    return;
  }
  if (asOf < e.targetDate) return; // genuinely pending
  const bar = barOn(h, e.targetDate);
  if (bar) {
    Object.assign(e, { status: 'locked', date: e.targetDate, price: bar.c, lockedAt: asOf, note: null });
    const sb = barOn(bench.history, e.targetDate);
    if (sb) Object.assign(e, { spyDate: e.targetDate, spyPrice: sb.c });
    else e.note = 'SPY had no bar on the entry session — benchmark comparison unavailable for this pick.';
    return;
  }
  const covers = h.length && h[0].d <= e.targetDate && h.at(-1).d > e.targetDate;
  if (covers) { Object.assign(e, { status: 'unverified', note: `No price bar for the entry session ${e.targetDate}; a later price is never substituted.` }); return; }
  if (h.length && h[0].d > e.targetDate) { Object.assign(e, { status: 'unverified', note: `Entry session ${e.targetDate} is outside the available price history; entry cannot be recorded.` }); }
  // otherwise the entry session's bar isn't available yet → stays pending
}

function recordDividends(map, divs, from, factor, status) {
  if (status && status !== 'ok' && status !== 'empty') return false;
  for (const d of divs || []) if (!d.synthetic && !d.approxDate && d.amount > 0 && d.exDate > from && !map[d.exDate]) map[d.exDate] = { amount: d.amount, factor, kind: d.kind };
  return true;
}
const divsBetween = (map, from, to, fNow) => Object.entries(map).filter(([d]) => d > from && d <= to).reduce((a, [, v]) => a + v.amount * (fNow / (v.factor || 1)), 0);

function measure(p, stock, bench, end, label) {
  const e = p.entry;
  const sEnd = barOn(stock.history, end), bEnd = barOn(bench.history, end);
  if (!sEnd) return { available: false, end, reason: `${p.ticker} has no bar on ${end}` };
  if (!bEnd) return { available: false, end, reason: `SPY has no bar on ${end}` };
  if (!(e.spyPrice > 0)) return { available: false, end, reason: 'SPY close at entry not recorded' };
  if (p._divStatus === 'unavailable') return { available: false, end, reason: `${p.ticker} dividend data unavailable this refresh` };
  if (p._spyDivStatus === 'unavailable') return { available: false, end, reason: 'SPY dividend data unavailable this refresh' };
  const f = p.basis.factor || 1, fb = p.spyBasis.factor || 1;
  const sd = divsBetween(p.dividends, e.date, end, f), bd = divsBetween(p.spyDividends, e.date, end, fb);
  const sr = (sEnd.c + sd) / (e.price * f) - 1, br = (bEnd.c + bd) / (e.spyPrice * fb) - 1;
  return { available: true, label, start: e.date, end, stockReturn: round(sr, 5), spyReturn: round(br, 5), excess: round(sr - br, 5), dividends: round(sd, 4), spyDividends: round(bd, 4), beat: sr > br };
}

/**
 * Update one pick. `stock`/`bench`: { history, dividends, status, dividendStatus }.
 * Never resets a locked entry; history gaps make comparisons unavailable instead.
 */
export function updatePick(pick, stock, bench, asOf) {
  const p = migratePick(pick);
  lockEntry(p, stock, bench, asOf);
  const e = p.entry;
  if (e.status === 'pending' || !(e.price > 0)) { p.sinceEntry = { available: false, reason: e.status === 'pending' ? `Pending — entry is the close on ${e.targetDate}` : e.note }; return p; }
  // keep basis current (split detection) when the entry bar is still in the window
  const bar = barOn(stock.history, e.date);
  if (bar) { const b = basisFactor(e.price, bar.c, p.basis.factor); if (b.checked) p.basis = { factor: b.factor, checkedAt: asOf }; }
  const sb = e.spyPrice ? barOn(bench.history, e.date) : null;
  if (sb) { const b = basisFactor(e.spyPrice, sb.c, p.spyBasis.factor); if (b.checked) p.spyBasis = { factor: b.factor, checkedAt: asOf }; }
  // persist dividends beyond the provider's rolling window
  p._divStatus = recordDividends(p.dividends, stock.dividends, e.date, p.basis.factor, stock.dividendStatus) ? 'ok' : 'unavailable';
  p._spyDivStatus = recordDividends(p.spyDividends, bench.dividends, e.date, p.spyBasis.factor, bench.dividendStatus) ? 'ok' : 'unavailable';
  // since entry: latest session both series share, on/before the ranking date
  const bDates = new Set((bench.history || []).map((x) => x.d));
  const common = (stock.history || []).filter((x) => x.d >= e.date && x.d <= asOf && bDates.has(x.d)).at(-1);
  p.sinceEntry = common ? measure(p, stock, bench, common.d, 'since entry') : { available: false, reason: 'No session after entry where both the stock and SPY have prices' };
  // fixed windows: computed once when they mature, then kept
  p.windows ||= {};
  for (const [k, days] of WINDOWS[p.category] || []) {
    if (p.windows[k]?.available) continue;
    const end = firstSessionOnOrAfter(addDays(e.date, days));
    if (end > asOf) { p.windows[k] = { available: false, pending: true, end, reason: `matures ${end}` }; continue; }
    const r = measure(p, stock, bench, end, k);
    p.windows[k] = r.available ? { ...r, lockedAt: asOf } : { ...r, pending: false };
  }
  delete p._divStatus; delete p._spyDivStatus;
  return p;
}

/** Completed-window results by category: sample size and how many beat SPY. */
export function windowSummary(picks) {
  const out = {};
  for (const [cat, ws] of Object.entries(WINDOWS)) {
    out[cat] = ws.map(([k]) => {
      const done = picks.filter((p) => p.category === cat && p.windows?.[k]?.available);
      const ex = done.map((p) => p.windows[k].excess);
      return { window: k, n: done.length, beat: done.filter((p) => p.windows[k].beat).length, avgExcess: ex.length ? round(ex.reduce((a, b) => a + b, 0) / ex.length, 5) : null };
    });
  }
  return out;
}
