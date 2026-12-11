// Refresh pipeline: load data → score → rank → diff vs last refresh → explain → save picks → track performance.
import { scoreDividend } from './scoring/dividend.js';
import { scoreLongTerm } from './scoring/longTerm.js';
import { scoreShortTerm, marketRegime } from './scoring/shortTerm.js';
import { scoreTheme, assessThemeCompany } from './scoring/themes.js';
import { demoSnapshot, demoSeries, demoThemeEvidence, demoMacro, SCRIPT } from './providers/demo.js';
import { computeOutlook } from './market.js';
import { liveSnapshot, liveSeries, filingMentions, liveMacro } from './providers/live.js';
import { explainChange, writeThesis } from './ai.js';
import { loadConfig, loadState, saveState, loadSnapshots, saveSnapshots, effectiveScoring } from './store.js';
import { lastCompletedSession, nextTradingDay, prevTradingDay, tradingDaysBetween } from './calendar.js';
import { round, daysBetween, closeOn } from './util.js';

export const mode = () => (process.env.DATA_MODE === 'live' && process.env.SEC_USER_AGENT ? 'live' : 'demo');
export const DATA_VERSION = 8; // bump when data parsing changes → server re-fetches on start
export const priceSource = () => (process.env.FMP_API_KEY ? 'FMP' : 'Yahoo (free)');
const CATS = ['short', 'long', 'dividend'];

// ---------------- pure ranking core (used by tests) ----------------
export function dataQuality(s, asOf, scoring) {
  const flags = [];
  if (!s) return [{ level: 'bad', text: 'No data loaded' }];
  if (s.price?.date && tradingDaysBetween(s.price.date, asOf) > scoring.staleness.priceMaxTradingDays) flags.push({ level: 'stale', text: `Price is stale (last ${s.price.date})` });
  if (!s.price?.last) flags.push({ level: 'missing', text: 'No price' });
  const finEnd = s.financials?.latestEnd || s.financials?.fiscalYearEnd;
  if (finEnd && daysBetween(finEnd, asOf) > scoring.staleness.financialsMaxDays) flags.push({ level: 'stale', text: `Financials are stale (period ending ${finEnd})` });
  if (!s.financials) flags.push({ level: 'missing', text: 'No financial statements' });
  for (const e of s.dataErrors || []) flags.push({ level: 'missing', text: e });
  for (const e of s.events || []) if (e.type === 'late_filing' && daysBetween(e.date, asOf) <= 60) flags.push({ level: 'bad', text: `Late filing notice ${e.date} — financials may be revised (internal-control or accounting issue)` });
  return flags;
}

function applyLateFilingRule(results, snaps, asOf, scoring) {
  const days = scoring.dataIntegrity?.lateFilingExcludeDays ?? 90;
  for (const r of results) {
    const lf = (snaps[r.ticker]?.events || []).filter((e) => e.type === 'late_filing' && daysBetween(e.date, asOf) <= days).at(-1);
    if (lf && r.qualifies) { r.qualifies = false; r.reason = `Late ${lf.title.split(':')[0].replace('NT ', '')} notice ${lf.date} — financials under review, excluded from picks for ${days} days`; }
  }
  return results;
}

function finalize(category, results, asOf, minScore) {
  const ranked = results.filter((r) => r.score != null).sort((a, b) => b.score - a.score);
  const q = ranked.filter((r) => r.qualifies);
  q.forEach((r, i) => (r.rank = i + 1));
  const finalists = q.slice(0, 3);
  return {
    category, asOf, generatedAt: new Date().toISOString(), minScore,
    top: finalists[0] || null, runnersUp: finalists.slice(1),
    noPick: finalists.length ? null : results.length ? `No qualifying pick — no candidate met the minimum data and score requirements (min ${minScore}). Best: ${ranked[0] ? `${ranked[0].ticker} ${ranked[0].score}${ranked[0].reason ? ' — ' + ranked[0].reason : ''}` : 'none scorable'}.` : 'No qualifying pick — no candidates.',
    table: results.map((r) => ({ ticker: r.ticker, name: r.name, sector: r.sector, score: r.score, rank: r.rank ?? null, qualifies: !!r.qualifies, reason: r.reason || null, flags: r.flags, category: r.category, factors: (r.factors || []).map((f) => ({ key: f.key, label: f.label, points: f.points, weight: f.weight, available: f.available })), metrics: r.metrics }))
      .sort((a, b) => (b.score ?? -1) - (a.score ?? -1)),
  };
}

export function computeRankings(snaps, market, scoring, asOf, watchlist) {
  const div = {}, out = {};
  const wl = watchlist.map((w) => snaps[w.ticker]).filter(Boolean);
  for (const s of wl) {
    div[s.ticker] = scoreDividend(s, scoring.dividend, asOf);
    div[s.ticker].flags.push(...dataQuality(s, asOf, scoring));
  }
  const dRes = Object.values(div);
  out.dividend = finalize('dividend', applyLateFilingRule(dRes.filter((r) => r.category === 'ranked'), snaps, asOf, scoring), asOf, scoring.dividend.minScore);
  out.dividend.separate = dRes.filter((r) => r.category === 'separate').map((r) => ({ ticker: r.ticker, name: r.name, type: r.type, reason: r.reason }));
  out.dividend.nonPayers = dRes.filter((r) => r.category === 'nonpayer').map((r) => ({ ticker: r.ticker, reason: r.reason }));

  const lt = wl.map((s) => { const r = scoreLongTerm(s, scoring.longTerm, div[s.ticker]); r.flags.push(...dataQuality(s, asOf, scoring)); return r; });
  out.long = finalize('long', applyLateFilingRule(lt, snaps, asOf, scoring), asOf, scoring.longTerm.minScore);
  // peers for finalists (peers may come from outside the watchlist if their data is loaded)
  for (const f of [out.long.top, ...out.long.runnersUp].filter(Boolean)) {
    const s = snaps[f.ticker];
    let peers = (s.peers || []).filter((p) => snaps[p] && p !== f.ticker);
    if (!peers.length) peers = wl.filter((x) => x.sector === s.sector && x.ticker !== f.ticker).map((x) => x.ticker).slice(0, 2);
    f.peers = peers.map((p) => {
      const pr = lt.find((x) => x.ticker === p) || scoreLongTerm(snaps[p], scoring.longTerm, scoreDividend(snaps[p], scoring.dividend, asOf));
      return { ticker: p, name: snaps[p].name, score: pr.score, ...pr.metrics };
    });
    if (!f.peers.length) f.peersNote = 'No peer with loaded data — add peers in the watchlist editor';
  }

  const ctx = { asOf, market: marketRegime(market.spy, scoring.shortTerm.rules.market), sectorHist: market.sectorHist, sectorEtf: market.sectorEtf, spy: market.spy };
  const st = wl.map((s) => { const r = scoreShortTerm(s, scoring.shortTerm, ctx); r.flags.push(...dataQuality(s, asOf, scoring)); return r; });
  out.short = finalize('short', st, asOf, scoring.shortTerm.minScore);
  out.short.market = ctx.market.details;
  out.short.filtered = st.filter((r) => r.filtered).map((r) => ({ ticker: r.ticker, reason: r.reason }));
  out.long.separate = lt.filter((r) => r.separate).map((r) => ({ ticker: r.ticker, reason: r.reason }));
  out.details = {};
  for (const s of wl) out.details[s.ticker] = { dividend: div[s.ticker], long: lt.find((r) => r.ticker === s.ticker), short: st.find((r) => r.ticker === s.ticker) };
  return out;
}

// ---------------- diffing ----------------
const RELEVANT = {
  dividend: ['dividend_cut', 'dividend_raise', 'price_shock', 'earnings_surprise', 'impairment', 'late_filing'],
  long: ['major_contract', 'guidance_change', 'earnings_surprise', 'earnings_release', 'impairment', 'restructuring', 'dividend_cut', 'late_filing'],
  short: null, // every material event matters short-term
};
function factorDeltas(prevRow, row) {
  if (!prevRow) return [];
  const pf = Object.fromEntries((prevRow.factors || []).map((f) => [f.key, f.points]));
  const out = (row.factors || []).map((f) => ({ key: f.key, label: f.label, delta: round(f.points - (pf[f.key] ?? 0), 2) })).filter((d) => Math.abs(d.delta) >= 0.5);
  const pe = prevRow.metrics?.extendedPenalty || 0, ne = row.metrics?.extendedPenalty || 0;
  if (pe !== ne) out.push({ key: 'extended', label: ne ? 'Already-moved penalty applied' : 'Already-moved penalty removed', delta: round(pe - ne, 2) });
  return out;
}

export function diffRankings(prev, next, snaps, prevAsOf) {
  const changes = [];
  for (const cat of Object.keys(next)) {
    const P = prev?.[cat], N = next[cat];
    if (!P) continue;
    const label = { short: 'Short-term', long: 'Long-term', dividend: 'Dividend', themes: 'Emerging themes' }[cat];
    const pTop = P.top?.ticker ?? P.top?.id ?? null, nTop = N.top?.ticker ?? N.top?.id ?? null;
    if (pTop !== nTop) changes.push({ category: cat, kind: 'top_pick', ticker: nTop, title: `${label} top pick: ${pTop ?? 'No qualifying pick'} → ${nTop ?? 'No qualifying pick'}` });
    const pRows = Object.fromEntries((P.table || []).map((r) => [r.ticker ?? r.id, r]));
    for (const row of N.table || []) {
      const key = row.ticker ?? row.id, pr = pRows[key];
      if (!pr) continue;
      const delta = row.score != null && pr.score != null ? round(row.score - pr.score, 1) : null;
      const rankMove = pr.rank !== row.rank && ((pr.rank && pr.rank <= 3) || (row.rank && row.rank <= 3));
      const events = (snaps[key]?.events || []).filter((e) => (!prevAsOf || e.date > prevAsOf) && (!RELEVANT[cat] || RELEVANT[cat].includes(e.type)));
      if ((delta != null && Math.abs(delta) >= 3) || rankMove || (events.length && cat !== 'themes')) {
        changes.push({ category: cat, kind: events.length ? 'event' : rankMove ? 'rank' : 'score', ticker: key,
          title: `${key}: ${label.toLowerCase()} score ${pr.score ?? '—'} → ${row.score ?? '—'}${rankMove ? ` (rank ${pr.rank ?? '—'} → ${row.rank ?? '—'})` : ''}${events.length ? ' · ' + events.map((e) => e.title).join('; ') : ''}`,
          from: pr.score, to: row.score, drivers: factorDeltas(pr, row), events });
      }
    }
  }
  return changes;
}

// ---------------- performance ----------------
export function pickPerformance(pick, series, bench, asOf) {
  const p = { ...pick };
  const h = series?.history || [];
  const entryBar = h.find((x) => x.d >= p.entryDate);
  if (!entryBar || entryBar.d > asOf) { p.status = 'pending'; return p; }
  p.entryDate = entryBar.d; p.entryPrice = entryBar.c; p.status = 'open';
  const lastBar = closeOn(h, asOf);
  const divs = (series.dividends || []).filter((d) => d.exDate > p.entryDate && d.exDate <= asOf).reduce((s, d) => s + d.amount, 0);
  p.lastDate = lastBar.d; p.lastPrice = lastBar.c; p.dividendsReceived = round(divs, 4);
  p.totalReturn = round((lastBar.c + divs) / p.entryPrice - 1, 5);
  const bh = bench.history, be = bh.find((x) => x.d >= p.entryDate), bl = closeOn(bh, lastBar.d);
  if (be && bl) {
    const bd = (bench.dividends || []).filter((d) => d.exDate > be.d && d.exDate <= bl.d).reduce((s, d) => s + d.amount, 0);
    p.benchmark = { entry: be.c, last: bl.c, dividends: round(bd, 4), totalReturn: round((bl.c + bd) / be.c - 1, 5), from: be.d, to: bl.d };
    p.excess = round(p.totalReturn - p.benchmark.totalReturn, 5);
  }
  return p;
}

// ---------------- side-effectful refreshes ----------------
async function getSnapshot(entry, asOf, state) {
  try { return mode() === 'live' ? await liveSnapshot(entry, asOf) : demoSnapshot(entry, asOf, state.demo); }
  catch (e) { return { ticker: entry.ticker, name: entry.name, sector: entry.sector, type: entry.type, peers: entry.peers || [], dataErrors: [e.message], events: [], dividends: [], price: {} }; }
}
async function getSeries(t, asOf, state, opts) {
  return mode() === 'live' ? liveSeries(t, asOf, opts) : demoSeries(t, asOf, state.demo);
}
const slim = (s) => ({ ...s, price: s.price ? { ...s.price, history: (s.price.history || []).slice(-520) } : s.price });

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

export async function refreshDaily({ reason = 'scheduled', log = console.log } = {}) {
  const cfg = loadConfig();
  const state = loadState(cfg);
  const scoring = effectiveScoring(cfg, state);
  const asOf = mode() === 'live' ? lastCompletedSession() : demoClock(state);
  const prevAsOf = state.lastDaily?.asOf || null;
  log(`[refresh] daily ${mode()} asOf=${asOf} (${reason})`);

  const snaps = loadSnapshots();
  const need = new Map(state.watchlist.map((w) => [w.ticker, w]));
  for (const w of state.watchlist) for (const p of w.peers || []) if (!need.has(p)) need.set(p, { ticker: p, sector: w.sector, industry: w.industry, type: 'operating', peers: [] });
  for (const [t, entry] of need) snaps[t] = await getSnapshot(entry, asOf, state);
  delete snaps.__market; delete snaps.__details;

  const sectorEtf = cfg.watchlist.sectorEtfs;
  let spy;
  try { spy = await getSeries(cfg.watchlist.benchmark.ticker, asOf, state, { etf: true }); }
  catch (e) { log(`[refresh] benchmark failed: ${e.message}`); spy = { history: [], dividends: [] }; }
  const sectorHist = {};
  for (const [sec, etf] of Object.entries(sectorEtf)) sectorHist[sec] = (await getSeries(etf, asOf, state, { dividends: false, etf: true }).catch(() => ({ history: [] }))).history;

  const market = { spy: spy.history, spyDividends: spy.dividends, sectorHist, sectorEtf };
  const next = computeRankings(snaps, market, scoring, asOf, state.watchlist);
  // market outlook (long S&P 500 history for base rates + FRED macro)
  let spyLong = spy.history, macro = {};
  if (mode() === 'live') {
    spyLong = (await liveSeries('SPY', asOf, { etf: true, dividends: false, days: 365 * 15 }).catch(() => null))?.history || spy.history;
    macro = await liveMacro(asOf).catch(() => ({}));
  } else macro = demoMacro(asOf);
  next.market = { category: 'market', ...computeOutlook({ spy: spy.history, spyLong, macro, snaps: state.watchlist.map((w) => snaps[w.ticker]), cfg: scoring.market, asOf }),
    sources: [macro.source, { label: mode() === 'live' ? 'S&P 500 via SPY daily prices' : 'Synthetic demo prices', url: null }].filter(Boolean), demo: mode() === 'demo' || !!macro.demo, table: [] };
  const details = next.details; delete next.details;
  for (const cat of CATS) for (const f of [next[cat].top, ...next[cat].runnersUp].filter(Boolean)) f.thesis = await writeThesis(cat, f, state.aiCache);

  const changes = prevAsOf && prevAsOf !== asOf ? diffRankings(state.rankings, next, snaps, prevAsOf) : [];
  const pm = state.rankings.market;
  if (prevAsOf && prevAsOf !== asOf && pm?.label && pm.label !== next.market.label) changes.unshift({ category: 'market', kind: 'outlook', ticker: null, title: `Market outlook: ${pm.label} → ${next.market.label} (score ${pm.score} → ${next.market.score})`,
    drivers: next.market.factors.map((f) => ({ key: f.key, label: f.label, delta: round(f.points - (pm.factors?.find((x) => x.key === f.key)?.points ?? 0), 2) })).filter((d) => Math.abs(d.delta) >= 0.5) });
  for (const c of changes) { c.explanation = await explainChange(c, state.aiCache); c.asOf = asOf; c.at = new Date().toISOString(); c.id = `${asOf}-${c.category}-${c.ticker}-${c.kind}`; }
  state.changes = [...changes, ...state.changes].slice(0, 500);

  // picks: save every finalist that isn't already an open pick in that category
  for (const cat of CATS) {
    const finals = [next[cat].top, ...next[cat].runnersUp].filter(Boolean);
    const finalSet = new Set(finals.map((f) => f.ticker));
    for (const p of state.picks.filter((p) => p.category === cat && !finalSet.has(p.ticker))) p.activeRun = false;
    for (const f of finals) {
      if (state.picks.some((p) => p.category === cat && p.ticker === f.ticker && p.activeRun)) continue;
      state.picks.push({ id: `${cat}-${f.ticker}-${asOf}`, category: cat, ticker: f.ticker, name: f.name, rank: f.rank, published: asOf, score: f.score,
        thesis: f.thesis?.text, factors: f.factors.map((x) => ({ label: x.label, points: x.points, weight: x.weight })), entryDate: nextTradingDay(asOf), status: 'pending', inRankings: true, activeRun: true, demo: mode() === 'demo' });
    }
    for (const p of state.picks.filter((p) => p.category === cat)) p.inRankings = !!p.activeRun; // only the current run counts
  }
  const bench = spy;
  const seriesCache = {};
  for (const p of state.picks) {
    seriesCache[p.ticker] ||= await getSeries(p.ticker, asOf, state).catch(() => null);
    Object.assign(p, pickPerformance(p, seriesCache[p.ticker], bench, asOf));
  }

  const slimSnaps = Object.fromEntries(Object.entries(snaps).filter(([k]) => !k.startsWith('__')).map(([k, v]) => [k, slim(v)]));
  slimSnaps.__market = { ...market, spy: market.spy.slice(-300), sectorHist: Object.fromEntries(Object.entries(sectorHist).map(([k, v]) => [k, v.slice(-300)])) };
  slimSnaps.__details = details;
  saveSnapshots(slimSnaps);
  state.rankings = { ...state.rankings, ...next };
  state.lastDaily = { asOf, at: new Date().toISOString(), reason, mode: mode(), dataVersion: DATA_VERSION };
  const failed = state.watchlist.filter((w) => snaps[w.ticker]?.dataErrors?.length).map((w) => `${w.ticker}: ${snaps[w.ticker].dataErrors.join('; ')}`);
  if (failed.length) log(`[refresh] ${failed.length} ticker(s) with data problems:\n  ${failed.slice(0, 10).join('\n  ')}`);
  state.lastDaily.dataProblems = failed;
  state.refreshLog = [{ kind: 'daily', asOf, at: state.lastDaily.at, reason, changes: changes.length, problems: failed.length }, ...state.refreshLog].slice(0, 100);
  saveState(state);
  return { asOf, changes: changes.length };
}

export async function refreshThemes({ reason = 'scheduled', log = console.log } = {}) {
  const cfg = loadConfig();
  const state = loadState(cfg);
  const scoring = effectiveScoring(cfg, state);
  const asOf = mode() === 'live' ? lastCompletedSession() : (state.lastDaily?.asOf || demoClock(state));
  log(`[refresh] themes ${mode()} asOf=${asOf} (${reason})`);
  const snaps = loadSnapshots();
  const results = [];
  for (const t of cfg.themes.themes) {
    let extra;
    if (mode() === 'live') {
      const fm = await filingMentions(t.keywords, asOf).catch(() => null);
      const ev = [...t.evidence];
      for (const kw of t.keywords) {
        const k = await filingMentions([kw], asOf).catch(() => null);
        const ys = k ? Object.keys(k.byYear).sort() : [];
        if (ys.length >= 3 && k.byYear[ys[2]] > k.byYear[ys[0]]) ev.push({ type: 'filing_mentions', date: `${ys[2]}-12-31`, title: `${k.byYear[ys[2]]} 10-Ks mentioned ${kw} in ${ys[2]} (vs ${k.byYear[ys[0]]} in ${ys[0]})`, url: k.url });
      }
      extra = { evidence: ev, filingMentions: fm, tam: t.tam };
    } else {
      const d = demoThemeEvidence(t, asOf);
      extra = { evidence: [...t.evidence, ...d.evidence], filingMentions: d.filingMentions, tam: d.tam };
    }
    const r = scoreTheme({ ...t, ...extra }, scoring.themes, asOf);
    r.companies = [];
    for (const c of t.companies.slice(0, 4)) {
      if (!snaps[c.ticker]) snaps[c.ticker] = await getSnapshot({ ticker: c.ticker, name: c.name, sector: 'Discovery', industry: t.name, type: 'operating' }, asOf, state);
      r.companies.push(assessThemeCompany(c, snaps[c.ticker]));
    }
    r.demo = mode() === 'demo';
    results.push(r);
  }
  const ranked = results.sort((a, b) => b.score - a.score);
  ranked.filter((r) => r.qualifies).forEach((r, i) => (r.rank = i + 1));
  const next = { themes: { category: 'themes', asOf, generatedAt: new Date().toISOString(), minScore: scoring.themes.minScore, list: ranked, top: ranked.find((r) => r.qualifies) || null,
    noPick: ranked.some((r) => r.qualifies) ? null : 'No qualifying theme — evidence or score below minimum.',
    table: ranked.map((r) => ({ id: r.id, ticker: r.id, name: r.name, score: r.score, rank: r.rank ?? null, qualifies: r.qualifies, factors: r.factors.map((f) => ({ key: f.key, label: f.label, points: f.points })) })),
    coverage: { themes: ranked.length, companies: ranked.reduce((a, r) => a + r.companies.length, 0), tickers: [...new Set(cfg.themes.themes.flatMap((t) => t.companies.map((c) => c.ticker)))] } } };
  const changes = state.lastThemes ? diffRankings(state.rankings, next, {}, state.lastThemes.asOf) : [];
  for (const c of changes) { c.explanation = await explainChange(c, state.aiCache); c.asOf = asOf; c.at = new Date().toISOString(); c.id = `${asOf}-themes-${c.ticker}-${c.kind}-${Date.now()}`; }
  state.changes = [...changes, ...state.changes].slice(0, 500);
  state.rankings = { ...state.rankings, ...next };
  state.lastThemes = { asOf, at: new Date().toISOString(), reason };
  state.refreshLog = [{ kind: 'themes', asOf, at: state.lastThemes.at, reason, changes: changes.length }, ...state.refreshLog].slice(0, 100);
  saveSnapshots(Object.fromEntries(Object.entries(snaps).map(([k, v]) => [k, k.startsWith('__') ? v : slim(v)])));
  saveState(state);
  return { asOf, changes: changes.length };
}

/** Re-score from stored data (after weight or watchlist edits) without fetching or advancing time. */
export async function rescore() {
  const cfg = loadConfig();
  const state = loadState(cfg);
  if (!state.lastDaily) return refreshDaily({ reason: 'rescore' });
  const snaps = loadSnapshots();
  const missing = state.watchlist.filter((w) => !snaps[w.ticker]);
  if (missing.length) {
    for (const w of missing) snaps[w.ticker] = await getSnapshot(w, state.lastDaily.asOf, state);
  }
  const scoring = effectiveScoring(cfg, state);
  const next = computeRankings(snaps, snaps.__market, scoring, state.lastDaily.asOf, state.watchlist);
  snaps.__details = next.details; delete next.details;
  for (const cat of CATS) for (const f of [next[cat].top, ...next[cat].runnersUp].filter(Boolean)) f.thesis = await writeThesis(cat, f, state.aiCache);
  state.rankings = { ...state.rankings, ...next };
  state.refreshLog = [{ kind: 'rescore', asOf: state.lastDaily.asOf, at: new Date().toISOString(), reason: 'settings changed', changes: 0 }, ...state.refreshLog].slice(0, 100);
  saveSnapshots(Object.fromEntries(Object.entries(snaps).map(([k, v]) => [k, k.startsWith('__') ? v : slim(v)])));
  saveState(state);
  return { asOf: state.lastDaily.asOf };
}

export const DEMO_SCRIPT = SCRIPT;
