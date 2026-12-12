// Dividend Radar HTTP server: JSON API + static dashboard + in-process scheduler. Zero dependencies.
import './env.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { refreshDaily, refreshThemes, rescore, mode, priceSource, DATA_VERSION, configError } from './pipeline.js';
import { windowSummary, WINDOWS } from './performance.js';
import { buildBundle, loadBundle, BUNDLE_VERSION } from './valuation/build.js';
import { analyze, selectSubject } from './valuation/analysis.js';
import { loadConfig, loadState, saveState, loadSnapshots, effectiveScoring, resetData } from './store.js';
import { nowET, isTradingDay, lastCompletedSession } from './calendar.js';
import { aiEnabled } from './ai.js';
import { stockAnalytics } from './analytics.js';
import { daysBetween } from './util.js';

const PORT = Number(process.env.PORT || 3000);
const PUBLIC = path.resolve('public');
let busy = null;

async function run(kind, reason) {
  if (busy) return { busy: true, running: busy };
  busy = kind;
  try {
    if (kind === 'daily') { const r = await refreshDaily({ reason }); valuationOnStart(); return r; }
    if (kind === 'themes') return await refreshThemes({ reason });
    if (kind === 'rescore') return await rescore();
    if (kind === 'all') { const a = await refreshDaily({ reason }); await refreshThemes({ reason }); return a; }
  } finally { busy = null; }
}

// ---------- scheduler ----------
function schedulerTick() {
  if (process.env.SCHEDULER === 'off' || busy || configError()) return;
  const cfg = loadConfig(), st = loadState(cfg);
  const et = nowET();
  const dailyAt = process.env.DAILY_REFRESH_ET || '16:45';
  const session = lastCompletedSession();
  // Daily: after the close on trading days, once per session (demo: once per real session, advancing the demo clock)
  const lastSession = st.lastScheduledSession;
  if (isTradingDay(et.date) && et.hhmm >= dailyAt && lastSession !== session) {
    st.lastScheduledSession = session; saveState(st);
    run('daily', 'scheduled after U.S. close').catch((e) => console.error(e));
    return;
  }
  // Weekly themes (default Saturday 10:00 ET), or whenever themes are > 7 days old
  const wd = Number(process.env.WEEKLY_THEMES_DAY ?? 6);
  const age = st.lastThemes ? daysBetween(st.lastThemes.at.slice(0, 10), et.date) : 99;
  if ((et.dow === wd && et.hhmm >= '10:00' && age >= 1) || age > 7) run('themes', 'scheduled weekly').catch((e) => console.error(e));
}

// ---------- API ----------
function staleFlags(st, scoring) {
  const flags = [];
  const session = lastCompletedSession();
  if (mode() === 'live' && st.lastDaily && st.lastDaily.asOf < session) flags.push(`Rankings are from ${st.lastDaily.asOf}; latest session is ${session}${st.lastRefreshError ? '' : ' — refresh pending'}`);
  if (st.lastRefreshError) flags.push(`Last refresh failed (${st.lastRefreshError.reason}) at ${st.lastRefreshError.at.slice(0, 16).replace('T', ' ')} UTC — showing the last good rankings from ${st.lastDaily?.asOf}`);
  if (st.lastThemes?.error && !st.lastThemes.error.partial) flags.push(`Emerging-theme scan failed on ${st.lastThemes.error.asOf}; showing verified results from ${st.lastThemes.asOf}`);
  if (st.lastThemes && daysBetween(st.lastThemes.at.slice(0, 10), nowET().date) > scoring.staleness.themesMaxDays) flags.push('Emerging-theme scan is more than 9 days old');
  return flags;
}

const ok = (res, body, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); });

async function api(req, res, url) {
  const cfg = loadConfig();
  const st = loadState(cfg);
  const scoring = effectiveScoring(cfg, st);
  const p = url.pathname;

  if (p === '/api/state') {
    const snaps = loadSnapshots();
    return ok(res, {
      mode: mode(), configError: configError(), lastRefreshError: st.lastRefreshError || null, priceSource: mode() === 'live' ? priceSource() : null, ai: aiEnabled(), busy, lastDaily: st.lastDaily, lastThemes: st.lastThemes, staleness: staleFlags(st, scoring),
      demoDay: st.demo?.day, scheduler: process.env.SCHEDULER !== 'off', dailyAt: process.env.DAILY_REFRESH_ET || '16:45',
      coverage: { watchlist: st.watchlist.map((w) => ({ ticker: w.ticker, name: w.name, sector: w.sector, type: w.type })), sectors: [...new Set(st.watchlist.map((w) => w.sector))],
        themes: (cfg.themes.themes || []).map((t) => ({ id: t.id, name: t.name, tickers: t.companies.map((c) => c.ticker) })), loadedTickers: Object.keys(snaps).filter((k) => !k.startsWith('__')).length },
      refreshLog: st.refreshLog.slice(0, 15),
      marketLevel: st.rankings.market?.simple ? { level: st.rankings.market.simple.level, tone: st.rankings.market.simple.tone } : null,
    });
  }
  const m = p.match(/^\/api\/rankings\/(short|long|dividend|themes|market)$/);
  if (m) return ok(res, st.rankings[m[1]] || null);

  const sm = p.match(/^\/api\/stock\/([A-Z0-9.\-]{1,10})$/i);
  if (sm) {
    const t = sm[1].toUpperCase();
    const snaps = loadSnapshots();
    const s = snaps[t];
    if (!s) return ok(res, { error: `No data for ${t}. Add it to the watchlist and refresh.` }, 404);
    const det = snaps.__details?.[t] || {};
    const themes = (st.rankings.themes?.list || []).filter((th) => th.companies.some((c) => c.ticker === t)).map((th) => ({ id: th.id, name: th.name, score: th.score, company: th.companies.find((c) => c.ticker === t) }));
    return ok(res, {
      snapshot: { ...s, price: { ...s.price, history: (s.price?.history || []).slice(-520) } }, dividend: det.dividend, long: det.long, short: det.short, themes,
      analytics: stockAnalytics(s, snaps.__market?.spy || [], scoring),
      inWatchlist: st.watchlist.some((w) => w.ticker === t), changes: st.changes.filter((c) => c.ticker === t).slice(0, 30), picks: st.picks.filter((x) => x.ticker === t),
    });
  }
  if (p === '/api/changes') return ok(res, { changes: st.changes.slice(0, 200), refreshLog: st.refreshLog.slice(0, 30) });
  if (p === '/api/picks') {
    const picks = (st.picks || []).filter((x) => !x.mode || x.mode === mode());
    return ok(res, { mode: mode(), picks: picks.slice().reverse(), summary: windowSummary(picks), windows: WINDOWS, benchmark: cfg.watchlist.benchmark,
      convention: 'Entry is the closing price on the first trading session after a pick is published. The entry date, entry price and SPY close on that same session are saved once and never changed. Returns use one split-adjusted price basis; cash dividends with ex-dates after entry are added once and not reinvested, for both the stock and SPY. Both are measured over identical sessions; if a price bar or dividend data is missing the result is shown as unavailable.' });
  }
  if (p === '/api/valuation') {
    const sel = selectSubject(st, loadSnapshots(), loadConfig());
    const b = sel.ticker ? loadBundle(sel.ticker) : null;
    return ok(res, { ...sel, bundle: b ? { asOf: b.asOf, builtAt: b.builtAt, retrievalError: b.retrievalError || null } : null, building: valuationBusy });
  }
  const vm = p.match(/^\/api\/valuation\/([A-Z.]{1,8})$/);
  if (vm) {
    const b = loadBundle(vm[1]);
    if (!b) return ok(res, { error: valuationBusy ? 'Building the valuation dataset — this takes a minute or two.' : 'No valuation dataset yet.', building: valuationBusy }, 404);
    return ok(res, analyze(b, { config: loadConfig(), state: st }));
  }
  const vr = p.match(/^\/api\/valuation\/([A-Z.]{1,8})\/refresh$/);
  if (vr && req.method === 'POST') { startValuation(vr[1], 'manual'); return ok(res, { started: true }); }
  if (p === '/api/sources') {
    const snaps = loadSnapshots();
    const rows = st.watchlist.map((w) => ({ ticker: w.ticker, name: w.name, inputs: snaps[w.ticker]?.inputs || null, sources: snaps[w.ticker]?.sources || [], errors: snaps[w.ticker]?.dataErrors || [] }));
    const mk = snaps.__market || {};
    return ok(res, { mode: mode(), asOf: st.lastDaily?.asOf, rows, benchmark: { status: mk.benchmark?.status, lastBar: mk.benchmark?.history?.at(-1)?.d },
      sectors: Object.fromEntries(Object.entries(mk.sectors || {}).map(([k, v]) => [k, { etf: v.etf, status: v.status, lastBar: v.history?.at(-1)?.d, note: v.note }])) });
  }
  if (p === '/api/config') return ok(res, { scoring, defaults: cfg.scoring, overrides: st.weightOverrides, sectors: Object.keys(cfg.watchlist.sectorEtfs) });

  if (req.method === 'POST' && p === '/api/watchlist') {
    const b = await readBody(req);
    const t = String(b.ticker || '').toUpperCase().trim();
    if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(t)) return ok(res, { error: 'Invalid ticker' }, 400);
    if (b.action === 'remove') st.watchlist = st.watchlist.filter((w) => w.ticker !== t);
    else if (b.action === 'add') {
      if (st.watchlist.some((w) => w.ticker === t)) return ok(res, { error: `${t} is already on the watchlist` }, 400);
      if (!cfg.watchlist.sectorEtfs[b.sector]) return ok(res, { error: 'Choose a sector' }, 400);
      st.watchlist.push({ ticker: t, name: String(b.name || t).slice(0, 80), sector: b.sector, industry: String(b.industry || b.sector).slice(0, 80), type: ['operating', 'bank', 'reit', 'insurance'].includes(b.type) ? b.type : 'operating', peers: String(b.peers || '').toUpperCase().split(/[\s,]+/).filter(Boolean).slice(0, 4) });
    } else if (b.action === 'reset') st.watchlist = cfg.watchlist.tickers;
    saveState(st);
    const r = await run('rescore', 'watchlist edit');
    return ok(res, { watchlist: st.watchlist, rescored: r });
  }
  if (req.method === 'POST' && p === '/api/weights') {
    const b = await readBody(req);
    if (!scoring[b.category]?.weights) return ok(res, { error: 'Unknown category' }, 400);
    if (b.reset) delete st.weightOverrides[b.category];
    else {
      const w = {};
      for (const k of Object.keys(cfg.scoring[b.category].weights)) { const v = Number(b.weights?.[k]); if (!(v >= 0 && v <= 100)) return ok(res, { error: `Weight ${k} must be 0–100` }, 400); w[k] = v; }
      if (Object.values(w).reduce((a, x) => a + x, 0) <= 0) return ok(res, { error: 'Weights must sum above 0' }, 400);
      st.weightOverrides[b.category] = w;
    }
    saveState(st);
    return ok(res, { weights: effectiveScoring(cfg, st)[b.category].weights, rescored: await run('rescore', 'weights edit') });
  }
  if (req.method === 'POST' && p === '/api/refresh') {
    const b = await readBody(req);
    const kind = ['daily', 'themes', 'all'].includes(b.scope) ? b.scope : 'all';
    if (configError()) return ok(res, { error: configError() }, 400);
    try { return ok(res, await run(kind, 'manual refresh button')); } catch (e) { return ok(res, { error: e.message }, 500); }
  }
  if (req.method === 'POST' && p === '/api/reset' && mode() === 'demo') { resetData(); await run('all', 'demo reset'); return ok(res, { reset: true }); }
  return ok(res, { error: 'Not found' }, 404);
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation', '.md': 'text/markdown; charset=utf-8' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (url.pathname === '/lib/model.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }); return fs.createReadStream(path.resolve('src/valuation/model.js')).pipe(res); }
    if (url.pathname.startsWith('/exports/')) {
      const EXP = path.resolve('exports'), ef = path.join(EXP, path.basename(url.pathname));
      if (!ef.startsWith(EXP) || !fs.existsSync(ef)) return ok(res, { error: 'Export not generated yet — run the export scripts (see README).' }, 404);
      res.writeHead(200, { 'content-type': TYPES[path.extname(ef)] || 'application/octet-stream', 'content-disposition': `attachment; filename="${path.basename(ef)}"` });
      return fs.createReadStream(ef).pipe(res);
    }
    let f = path.join(PUBLIC, path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, ''));
    if (!f.startsWith(PUBLIC) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(PUBLIC, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  } catch (e) { console.error(e); ok(res, { error: e.message }, 500); }
});

let valuationBusy = null;
async function startValuation(ticker, reason) {
  if (valuationBusy || configError() || mode() !== 'live') return;
  valuationBusy = ticker;
  try {
    const st = loadState(loadConfig());
    const sel = selectSubject(st, loadSnapshots(), loadConfig());
    const set = { subject: ticker, ...(loadConfig().valuation?.subjects?.[ticker] || { peers: [], targets: [] }), benchmark: 'SPY' };
    await buildBundle({ set, asOf: st.lastDaily?.asOf || lastCompletedSession(), ranking: sel.ticker === ticker ? sel.ranking : null, log: console.log });
  } catch (e) { console.error(`[valuation] ${e.message}`); }
  valuationBusy = null;
}
function valuationOnStart() {
  const st = loadState(loadConfig());
  const sel = selectSubject(st, loadSnapshots(), loadConfig());
  if (!sel.ticker) return;
  const b = loadBundle(sel.ticker);
  if (!b || b.version !== BUNDLE_VERSION || b.asOf < (st.lastDaily?.asOf || '')) setTimeout(() => startValuation(sel.ticker, 'start'), 3000);
}
const st1 = loadState(loadConfig()); // also migrates the old single-file layout into data/<mode>/
if (configError()) console.error(`CONFIGURATION ERROR: ${configError()}\nThe dashboard will start but will not refresh until this is fixed.`);
else if (!st1.lastDaily || st1.lastDaily.dataVersion !== DATA_VERSION || (mode() === 'live' && st1.lastDaily.asOf < lastCompletedSession())) {
  console.log('First run — building initial rankings (live mode takes a minute or two)…');
  try { await run('all', 'first run'); } catch (e) { console.error('First refresh failed:', e.message, '— the app will still start; press Refresh to retry.'); }
}
server.listen(PORT, () => {
  console.log(`Dividend Radar on http://localhost:${PORT}  (mode: ${mode()}${mode() === 'demo' ? ' — synthetic data' : ` — SEC + ${priceSource()}`}, AI: ${aiEnabled() ? 'on' : 'off'})`);
  setInterval(schedulerTick, 60_000);
  valuationOnStart();
});
