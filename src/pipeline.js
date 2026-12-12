// Refresh pipeline: load data → validate → score → check eligibility → rank → diff → explain → save picks → track
// performance. A failed refresh never overwrites the last good snapshot.
import { scoreDividend } from './scoring/dividend.js';
import { demoSnapshot, demoSeries, SCRIPT } from './providers/demo.js';
import { liveSnapshot, liveSeries } from './providers/live.js';
import { explainChange, writeThesis } from './ai.js';
import { loadConfig, loadState, saveState, loadSnapshots, saveSnapshots, effectiveScoring } from './store.js';
import { lastCompletedSession, nextTradingDay, prevTradingDay, tradingDaysBetween } from './calendar.js';
import { round, daysBetween } from './util.js';
import { checkEligibility, exclusionSummary } from './eligibility.js';
import { updatePick, migratePick } from './performance.js';
import { mode, configError, DATA_VERSION, priceSource } from './mode.js';

export { mode, configError, DATA_VERSION, priceSource };
const CATS = ['dividend'];
const NAMES = { dividend: 'Dividend' };

// ---------------- data-quality flags shown next to scores ----------------
export function dataQuality(s, asOf, scoring) {
  const flags = [];
  if (!s) return [{ level: 'bad', text: 'No data loaded' }];
  for (const [k, v] of Object.entries(s.inputs || {})) {
    if (v.status !== 'ok' && v.status !== 'empty') flags.push({ level: v.status === 'stale' ? 'stale' : 'missing', text: `${k}: ${v.status.replace('_', ' ')}${v.note ? ` — ${v.note.slice(0, 120)}` : ''}` });
    if (v.retained) flags.push({ level: 'stale', text: `${k}: refresh failed, showing data from ${v.observedAt || v.fetchedAt}` });
    if (v.status === 'ok' && v.basis === 'fiscal-year' && v.note) flags.push({ level: 'info', text: v.note });
  }
  if (s.price?.date && tradingDaysBetween(s.price.date, asOf) > scoring.eligibility.priceMaxTradingDays) flags.push({ level: 'stale', text: `Price is stale (last bar ${s.price.date})` });
  for (const e of s.events || []) if (e.type === 'late_filing' && e.publishedAt <= asOf && daysBetween(e.publishedAt, asOf) <= 60) flags.push({ level: 'bad', text: `Late filing notice ${e.publishedAt} — financials may be revised` });
  return flags;
}

function applyLateFilingRule(results, snaps, asOf, scoring) {
  const days = scoring.dataIntegrity?.lateFilingExcludeDays ?? 90;
  for (const r of results) {
    const lf = (snaps[r.ticker]?.events || []).filter((e) => e.type === 'late_filing' && e.publishedAt <= asOf && daysBetween(e.publishedAt, asOf) <= days).at(-1);
    if (lf) { r.exclusions = [...(r.exclusions || []), `late SEC filing notice ${lf.publishedAt} — financials under review for ${days} days`]; r.qualifies = false; r.reason = `Excluded: late SEC filing notice ${lf.publishedAt}`; }
  }
  return results;
}

function finalize(category, results, asOf, minScore, notScanned = []) {
  const eligible = results.filter((r) => !(r.exclusions || []).length);
  const ranked = results.filter((r) => r.score != null).sort((a, b) => b.score - a.score);
  const q = ranked.filter((r) => r.qualifies);
  q.forEach((r, i) => (r.rank = i + 1));
  const finalists = q.slice(0, 3);
  const excludedRows = [...results.filter((r) => (r.exclusions || []).length), ...notScanned];
  const reasons = exclusionSummary(excludedRows);
  const below = eligible.filter((r) => !r.qualifies && r.score != null).length;
  const counts = { scanned: results.length + notScanned.length, eligible: eligible.length, excluded: excludedRows.length, belowMinScore: below, reasons: reasons.slice(0, 6) };
  const main = reasons.slice(0, 3).map((x) => `${x.reason} (${x.count})`).join('; ');
  return {
    category, asOf, marketDate: asOf, generatedAt: new Date().toISOString(), minScore, counts,
    top: finalists[0] || null, runnersUp: finalists.slice(1),
    noPick: finalists.length ? null : `No qualifying pick. ${eligible.length} of ${counts.scanned} stocks passed the data checks${below ? `, but none reached the minimum score of ${minScore}` : ''}.${main ? ` Main exclusion reasons: ${main}.` : ''}`,
    table: results.map((r) => ({ ticker: r.ticker, name: r.name, sector: r.sector, score: r.score, rank: r.rank ?? null, qualifies: !!r.qualifies, excluded: !!(r.exclusions || []).length, exclusions: r.exclusions || [], reason: r.reason || null, flags: r.flags, category: r.category, factors: (r.factors || []).map((f) => ({ key: f.key, label: f.label, points: f.points, weight: f.weight, available: f.available, signed: !!f.signed })), metrics: r.metrics }))
      .sort((a, b) => (b.qualifies - a.qualifies) || ((b.score ?? -1) - (a.score ?? -1))),
  };
}

export function computeRankings(snaps, _market, scoring, asOf, watchlist) {
  const ectx = { asOf };
  const div = {}, out = {};
  const wl = watchlist.map((w) => snaps[w.ticker]).filter(Boolean);
  const exclude = (r, cat, s) => {
    const e = checkEligibility(cat, s, ectx, scoring);
    for (const d of e.disclosures) r.flags.push({ level: 'info', text: d });
    if (!e.eligible) { r.exclusions = e.reasons; r.qualifies = false; r.reason = `Excluded: ${e.reasons[0]}`; }
    return r;
  };
  // ---- dividend
  const notScannedDiv = [];
  for (const s of wl) {
    const r = scoreDividend(s, scoring.dividend, asOf);
    r.flags.push(...dataQuality(s, asOf, scoring));
    const ds = s.inputs?.dividends?.status;
    if (r.category === 'nonpayer' && ds && ds !== 'ok' && ds !== 'empty') { r.category = 'ranked'; r.score = null; r.exclusions = [`dividend data ${ds.replace('_', ' ')} — cannot verify payments`]; r.reason = `Excluded: ${r.exclusions[0]}`; r.factors = []; }
    else if (r.category === 'ranked') exclude(r, 'dividend', s);
    div[s.ticker] = r;
  }
  const dRes = Object.values(div);
  for (const r of dRes.filter((x) => x.category === 'separate')) notScannedDiv.push({ ticker: r.ticker, exclusions: ['bank/REIT/insurer — evaluated separately'] });
  for (const r of dRes.filter((x) => x.category === 'nonpayer')) notScannedDiv.push({ ticker: r.ticker, exclusions: ['no regular dividend on record'] });
  out.dividend = finalize('dividend', applyLateFilingRule(dRes.filter((r) => r.category === 'ranked'), snaps, asOf, scoring), asOf, scoring.dividend.minScore, notScannedDiv);
  out.dividend.separate = dRes.filter((r) => r.category === 'separate').map((r) => ({ ticker: r.ticker, name: r.name, type: r.type, reason: r.reason }));
  out.dividend.nonPayers = dRes.filter((r) => r.category === 'nonpayer').map((r) => ({ ticker: r.ticker, reason: r.reason }));

  out.details = {};
  for (const s of wl) out.details[s.ticker] = { dividend: div[s.ticker] };
  return out;
}

// ---------------- diffing ----------------
const RELEVANT = {
  dividend: ['dividend_cut', 'dividend_raise', 'price_shock', 'impairment', 'late_filing', 'restructuring', 'guidance'],
};
function factorDeltas(prevRow, row) {
  if (!prevRow) return [];
  const pf = Object.fromEntries((prevRow.factors || []).map((f) => [f.key, f.points]));
  const out = (row.factors || []).map((f) => ({ key: f.key, label: f.label, delta: round(f.points - (pf[f.key] ?? 0), 2) })).filter((d) => Math.abs(d.delta) >= 0.5);
  return out;
}
export function diffRankings(prev, next, snaps, prevAsOf, details = {}, asOf = null) {
  const changes = [];
  for (const cat of CATS) {
    const P = prev?.[cat], N = next[cat];
    if (!P || !N) continue;
    const label = NAMES[cat];
    const pTop = P.top?.ticker ?? P.top?.id ?? null, nTop = N.top?.ticker ?? N.top?.id ?? null;
    if (pTop !== nTop) changes.push({ category: cat, kind: 'top_pick', ticker: nTop, title: `${label} top-ranked: ${pTop ?? 'No qualifying pick'} → ${nTop ?? 'No qualifying pick'}` });
    const pRows = Object.fromEntries((P.table || []).map((r) => [r.ticker ?? r.id, r]));
    for (const row of N.table || []) {
      const key = row.ticker ?? row.id, pr = pRows[key];
      if (!pr) continue;
      const delta = row.score != null && pr.score != null ? round(row.score - pr.score, 1) : null;
      const rankMove = pr.rank !== row.rank && ((pr.rank && pr.rank <= 3) || (row.rank && row.rank <= 3));
      const events = (snaps[key]?.events || []).filter((e) => (!prevAsOf || e.publishedAt > prevAsOf) && (!asOf || e.publishedAt <= asOf) && !(e.type === 'earnings_date' && e.verification !== 'confirmed') && (!RELEVANT[cat] || RELEVANT[cat].includes(e.type) || (e.type.startsWith('guidance') && RELEVANT[cat].includes('guidance'))));
      const exclusionChanged = !!pr.excluded !== !!row.excluded;
      if ((delta != null && Math.abs(delta) >= 3) || rankMove || exclusionChanged || events.length) {
        changes.push({ category: cat, kind: events.length ? 'event' : exclusionChanged ? 'eligibility' : rankMove ? 'rank' : 'score', ticker: key,
          title: `${key}: ${label.toLowerCase()} score ${pr.score ?? '—'} → ${row.score ?? '—'}${rankMove ? ` (rank ${pr.rank ?? '—'} → ${row.rank ?? '—'})` : ''}${exclusionChanged ? (row.excluded ? ` · now excluded: ${row.exclusions[0]}` : ' · now passes the data checks') : ''}${events.length ? ' · ' + events.map((e) => e.title).join('; ') : ''}`,
          from: pr.score, to: row.score, drivers: factorDeltas(pr, row), events: events.map((e) => ({ type: e.type, title: e.title, publishedAt: e.publishedAt, url: e.url, verification: e.verification, source: e.sources?.[0] || null })) });
      }
    }
  }
  return changes;
}

// ---------------- data fetching ----------------
async function getSnapshot(entry, asOf, state) {
  try { return mode() === 'live' ? await liveSnapshot(entry, asOf) : demoSnapshot(entry, asOf, state.demo); }
  catch (e) {
    const fail = { status: 'unavailable', note: e.message };
    return { ticker: entry.ticker, name: entry.name, sector: entry.sector, type: entry.type,  dataErrors: [e.message], events: [], dividends: [], price: {}, inputs: { prices: fail, dividends: fail, financials: fail, balance: fail, marketCap: fail, dividendFinancials: fail } };
  }
}
async function getSeries(t, asOf, state, opts) {
  if (mode() !== 'live') return { status: 'ok', dividendStatus: 'ok', ...demoSeries(t, asOf, state.demo) };
  try { return await liveSeries(t, asOf, opts); } catch (e) { return { status: 'unavailable', history: [], dividends: [], dividendStatus: 'unavailable', note: e.message }; }
}
/** A stored snapshot must be reloaded when it has no financial statements (e.g. an earlier fetch failed) or is from an earlier session. */
export const needsReload = (snap, asOf) => !snap || !snap.financials || snap.asOf !== asOf;
const slim = (s) => ({ ...s, price: s.price ? { ...s.price, history: (s.price.history || []).slice(-520) } : s.price });

/** Keep the previous snapshot's data (with its original date) for inputs that failed this time. */
export function retainOnFailure(next, prev) {
  if (!prev?.inputs) return next;
  const failed = (k) => next.inputs?.[k] && !['ok', 'empty'].includes(next.inputs[k].status) && prev.inputs[k]?.status === 'ok';
  const keep = (k) => { next.inputs[k] = { ...prev.inputs[k], retained: true, note: `Refresh failed (${next.inputs[k].status}${next.inputs[k].note ? `: ${String(next.inputs[k].note).slice(0, 80)}` : ''}); keeping data from ${prev.inputs[k].observedAt || prev.inputs[k].fetchedAt}` }; };
  if (failed('prices') && prev.price?.history?.length) { keep('prices'); next.price = prev.price; if (!next.marketCap && prev.marketCap) next.marketCap = prev.marketCap; }
  if (failed('dividends')) { keep('dividends'); next.dividends = prev.dividends; }
  for (const k of ['financials', 'dividendFinancials', 'balance', 'marketCap']) if (failed(k)) { keep(k); if (k === 'financials' || k === 'dividendFinancials') next.financials = prev.financials; if (k === 'balance') next.balance = prev.balance; if (k === 'marketCap') next.marketCap = prev.marketCap; }
  if (next.inputs.catalysts && next.inputs.catalysts.status !== 'ok' && prev.events?.length) { next.events = prev.events; next.inputs.catalysts = { ...next.inputs.catalysts, retained: true, note: `Filings refresh failed; keeping events from ${prev.fetchedAt}` }; }
  next.dataErrors = Object.entries(next.inputs).filter(([, v]) => v.status !== 'ok' && v.status !== 'empty').map(([k, v]) => `${k}: ${v.status}${v.note ? ` — ${v.note}` : ''}`);
  return next;
}

function demoClock(state) {
  const real = lastCompletedSession();
  if (!state.demo.base) {
    let b = real; for (let i = 0; i < 15; i++) b = prevTradingDay(b);
    state.demo.base = b; state.demo.dayDates = {};
    let d = b; for (let i = 0; i <= 30; i++) { state.demo.dayDates[i] = d; d = nextTradingDay(d); }
  }
  const nextDay = state.demo.day + 1;
  const date = state.demo.dayDates[nextDay];
  if (date && date <= real) state.demo.day = nextDay;
  return state.demo.dayDates[Math.max(state.demo.day, 0)];
}

export class RefreshError extends Error {}

export async function refreshDaily({ reason = 'scheduled', log = console.log } = {}) {
  const ce = configError();
  if (ce) throw new RefreshError(ce);
  const cfg = loadConfig();
  const state = loadState(cfg);
  const scoring = effectiveScoring(cfg, state);
  const asOf = mode() === 'live' ? lastCompletedSession() : demoClock(state);
  const prevAsOf = state.lastDaily?.asOf || null;
  log(`[refresh] daily ${mode()} asOf=${asOf} (${reason})`);

  const prevSnaps = loadSnapshots();
  const snaps = {};
  const need = new Map(state.watchlist.map((w) => [w.ticker, w]));
  let done = 0;
  for (const [t, entry] of need) {
    snaps[t] = retainOnFailure(await getSnapshot(entry, asOf, state), prevSnaps[t]);
    const errs = snaps[t].dataErrors || [];
    log(`[refresh] ${++done}/${need.size} ${t}${errs.length ? ` — ${errs.length} data issue(s): ${errs.map((e) => String(e).slice(0, 80)).join(' | ')}` : ' ok'}`);
  }

  const spy = await getSeries(cfg.watchlist.benchmark.ticker, asOf, state, { etf: true });

  // whole-refresh failure: keep the last good snapshot instead of publishing degraded rankings
  const priceFails = state.watchlist.filter((w) => snaps[w.ticker]?.inputs?.prices?.status !== 'ok' || snaps[w.ticker]?.inputs?.prices?.retained).length;
  const fatal = spy.status !== 'ok' ? `S&P 500 benchmark data ${spy.status}${spy.note ? ` (${spy.note})` : ''}` : priceFails > state.watchlist.length / 2 ? `prices unavailable for ${priceFails} of ${state.watchlist.length} stocks` : null;
  if (fatal && !state.lastDaily && process.env.WEBSITE_BUILD) throw new RefreshError(fatal);
  if (fatal && state.lastDaily) {
    state.lastRefreshError = { at: new Date().toISOString(), asOf, reason: fatal };
    state.refreshLog = [{ kind: 'daily', asOf, at: state.lastRefreshError.at, reason, failed: fatal, changes: 0 }, ...state.refreshLog].slice(0, 100);
    saveState(state);
    log(`[refresh] FAILED (${fatal}) — keeping rankings from ${state.lastDaily.asOf}`);
    return { asOf: state.lastDaily.asOf, failed: fatal, changes: 0 };
  }

  const benchmark = { status: spy.status, history: spy.history || [] };
  const market = { benchmark };
  const next = computeRankings(snaps, market, scoring, asOf, state.watchlist);
  const details = next.details; delete next.details;
  for (const cat of CATS) for (const f of [next[cat].top, ...next[cat].runnersUp].filter(Boolean)) f.thesis = await writeThesis(cat, f, state.aiCache);

  const changes = prevAsOf && prevAsOf !== asOf ? diffRankings(state.rankings, next, snaps, prevAsOf, details, asOf) : [];
  for (const c of changes) { c.explanation = await explainChange(c, state.aiCache); c.asOf = asOf; c.at = new Date().toISOString(); c.id = `${asOf}-${c.category}-${c.ticker}-${c.kind}`; }
  state.changes = [...changes, ...state.changes].slice(0, 500);

  // picks (this mode only): save new finalists; never touch locked entries
  state.picks = (state.picks || []).filter((p) => !p.mode || p.mode === mode()).map(p => p.category === 'dividend' ? migratePick(p) : p);
  for (const cat of CATS) {
    const finals = [next[cat].top, ...next[cat].runnersUp].filter(Boolean);
    const finalSet = new Set(finals.map((f) => f.ticker));
    for (const p of state.picks.filter((p) => p.category === cat && !finalSet.has(p.ticker))) p.activeRun = false;
    for (const f of finals) {
      if (state.picks.some((p) => p.category === cat && p.ticker === f.ticker && p.activeRun)) continue;
      state.picks.push(migratePick({ v: 2, id: `${cat}-${f.ticker}-${asOf}`, category: cat, ticker: f.ticker, name: f.name, rank: f.rank, published: asOf, score: f.score, mode: mode(),
        thesis: f.thesis?.text, factors: f.factors.map((x) => ({ label: x.label, points: x.points, weight: x.weight })), entry: { targetDate: nextTradingDay(asOf), status: 'pending' }, basis: { factor: 1 }, spyBasis: { factor: 1 }, dividends: {}, spyDividends: {}, windows: {}, inRankings: true, activeRun: true }));
    }
    for (const p of state.picks.filter((p) => p.category === cat)) p.inRankings = !!p.activeRun;
  }
  const bench = { history: spy.history || [], dividends: spy.dividends || [], dividendStatus: spy.dividendStatus || spy.status };
  const seriesCache = {};
  for (let i = 0; i < state.picks.length; i++) {
    const p = state.picks[i];
    if (p.category !== 'dividend') continue;
    seriesCache[p.ticker] ||= await getSeries(p.ticker, asOf, state);
    state.picks[i] = updatePick(p, seriesCache[p.ticker], bench, asOf);
  }

  const slimSnaps = Object.fromEntries(Object.entries(snaps).map(([k, v]) => [k, slim(v)]));
  for (const [k, v] of Object.entries(prevSnaps)) if (!k.startsWith('__') && !slimSnaps[k]) slimSnaps[k] = v; // preserve old snapshots for historical picks
  slimSnaps.__market = { benchmark: { ...benchmark, history: benchmark.history.slice(-300) } };
  slimSnaps.__details = details;
  saveSnapshots(slimSnaps);
  state.rankings = { ...state.rankings, ...next };
  state.lastDaily = { asOf, at: new Date().toISOString(), reason, mode: mode(), dataVersion: DATA_VERSION };
  state.lastGoodDaily = state.lastDaily;
  state.lastRefreshError = null;
  const failed = state.watchlist.filter((w) => snaps[w.ticker]?.dataErrors?.length).map((w) => `${w.ticker}: ${snaps[w.ticker].dataErrors.join('; ')}`);
  if (failed.length) log(`[refresh] ${failed.length} ticker(s) with data problems:\n  ${failed.slice(0, 10).join('\n  ')}`);
  state.lastDaily.dataProblems = failed;
  state.refreshLog = [{ kind: 'daily', asOf, at: state.lastDaily.at, reason, changes: changes.length, problems: failed.length }, ...state.refreshLog].slice(0, 100);
  saveState(state);
  return { asOf, changes: changes.length };
}

/** Re-score from stored data (after weight or watchlist edits) without fetching or advancing time. */
export async function rescore() {
  const cfg = loadConfig();
  const state = loadState(cfg);
  if (!state.lastDaily) return refreshDaily({ reason: 'rescore' });
  const snaps = loadSnapshots();
  for (const w of state.watchlist.filter((x) => !snaps[x.ticker])) snaps[w.ticker] = await getSnapshot(w, state.lastDaily.asOf, state);
  const scoring = effectiveScoring(cfg, state);
  const next = computeRankings(snaps, snaps.__market || {}, scoring, state.lastDaily.asOf, state.watchlist);
  snaps.__details = next.details; delete next.details;
  for (const cat of CATS) for (const f of [next[cat].top, ...next[cat].runnersUp].filter(Boolean)) f.thesis = await writeThesis(cat, f, state.aiCache);
  state.rankings = { ...state.rankings, ...next };
  state.refreshLog = [{ kind: 'rescore', asOf: state.lastDaily.asOf, at: new Date().toISOString(), reason: 'settings changed', changes: 0 }, ...state.refreshLog].slice(0, 100);
  saveSnapshots(Object.fromEntries(Object.entries(snaps).map(([k, v]) => [k, k.startsWith('__') ? v : slim(v)])));
  saveState(state);
  return { asOf: state.lastDaily.asOf };
}

export const DEMO_SCRIPT = SCRIPT;
