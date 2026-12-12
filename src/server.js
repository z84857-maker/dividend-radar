// Dividend Radar HTTP server: JSON API + static dashboard + in-process scheduler. Zero dependencies.
import './env.js';
import { coverage, valuation } from './valuation.js';
import { logRequests } from './net.js';
import { classifySpecials } from './dividends.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { refreshDaily, rescore, mode, priceSource, DATA_VERSION, configError } from './pipeline.js';
import { windowSummary, WINDOWS } from './performance.js';
import { loadConfig, loadState, saveState, loadSnapshots, effectiveScoring, resetData } from './store.js';
import { nowET, isTradingDay, lastCompletedSession } from './calendar.js';
import { aiEnabled } from './ai.js';

const PORT = Number(process.env.PORT || 3000);
const PUBLIC = path.resolve('public');
let busy = null;

async function run(kind, reason) {
  if (busy) return { busy: true, running: busy };
  busy = kind;
  try {
    if (kind === 'daily') return await refreshDaily({ reason });
    if (kind === 'rescore') return await rescore();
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
}

// ---------- API ----------
function staleFlags(st, scoring) {
  const flags = [];
  const session = lastCompletedSession();
  if (mode() === 'live' && st.lastDaily && st.lastDaily.asOf < session) flags.push(`Rankings are from ${st.lastDaily.asOf}; latest session is ${session}${st.lastRefreshError ? '' : ' — refresh pending'}`);
  if (st.lastRefreshError) flags.push(`Last refresh failed (${st.lastRefreshError.reason}) at ${st.lastRefreshError.at.slice(0, 16).replace('T', ' ')} UTC — showing the last good rankings from ${st.lastDaily?.asOf}`);
  return flags;
}

const ok = (res, body, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); });

async function api(req, res, url) {
  const cfg = loadConfig();
  const st = loadState(cfg);
  const scoring = effectiveScoring(cfg, st);
  const p = url.pathname;
  // Project old multi-category files for display without rewriting saved history.
  const dividendOnly = (row) => row.category === 'dividend';
  const changes = st.changes.filter(dividendOnly);
  const history = st.picks.filter(dividendOnly);
  const refreshLog = st.refreshLog.filter(row => row.kind !== 'themes');

  if (p === '/api/state') {
    const snaps = loadSnapshots();
    return ok(res, {
      mode: mode(), configError: configError(), lastRefreshError: st.lastRefreshError || null, priceSource: mode() === 'live' ? priceSource() : null, ai: aiEnabled(), busy, lastDaily: st.lastDaily, staleness: staleFlags(st, scoring),
      demoDay: st.demo?.day, scheduler: process.env.SCHEDULER !== 'off', dailyAt: process.env.DAILY_REFRESH_ET || '16:45',
      coverage: { watchlist: st.watchlist.map((w) => ({ ticker: w.ticker, name: w.name, sector: w.sector, type: w.type })), sectors: [...new Set(st.watchlist.map((w) => w.sector))],
        loadedTickers: st.watchlist.filter(w => snaps[w.ticker]).length },
      refreshLog: refreshLog.slice(0, 15),
    });
  }
  if (p === '/api/rankings/dividend') return ok(res, st.rankings.dividend || null);

  if (p === '/api/valuation') return ok(res, coverage);
  if (p === '/api/valuation/' + coverage.selected) {
    const overrides = Object.create(null);
    for (const [key, raw] of url.searchParams) {
      if (Object.hasOwn(overrides, key) || !raw.trim()) return ok(res, { error: 'Supply one number per assumption.' }, 400);
      overrides[key] = Number(raw);
    }
    try { return ok(res, valuation(overrides)); }
    catch (error) {
      if (error instanceof RangeError) return ok(res, { error: error.message }, 400);
      throw error;
    }
  }

  const sm = p.match(/^\/api\/stock\/([A-Z0-9.\-]{1,10})$/i);
  if (sm) {
    const t = sm[1].toUpperCase();
    const snaps = loadSnapshots();
    const s = snaps[t];
    if (!s) return ok(res, { error: `No data for ${t}. Add it to the watchlist and refresh.` }, 404);
    const det = snaps.__details?.[t] || {};
    // Legacy snapshots and unlabeled providers have no verifiable split basis.
    const dividends = classifySpecials(s.dividends).map(row => ({ ...row, splitAdjusted: row.splitAdjusted ?? null }));
    const close = s.price?.last ?? s.price?.close;
    return ok(res, {
      snapshot: { ticker: t, name: s.name, dividends, price: { close: Number.isFinite(close) ? close : null, date: s.price?.date ?? null }, inputs: s.inputs, sources: s.sources }, dividend: det.dividend,
      inWatchlist: st.watchlist.some((w) => w.ticker === t), changes: changes.filter((c) => c.ticker === t).slice(0, 30), picks: history.filter((x) => x.ticker === t),
    });
  }
  if (p === '/api/changes') return ok(res, { changes: changes.slice(0, 200), refreshLog: refreshLog.slice(0, 30) });
  if (p === '/api/picks') {
    const picks = history.filter((x) => !x.mode || x.mode === mode());
    return ok(res, { mode: mode(), picks: picks.slice().reverse(), summary: windowSummary(picks), windows: WINDOWS, benchmark: cfg.watchlist.benchmark,
      convention: 'Entry is the closing price on the first trading session after a pick is published. The entry date, entry price and SPY close on that same session are saved once and never changed. Returns use one split-adjusted price basis; cash dividends with ex-dates after entry are added once and not reinvested, for both the stock and SPY. Both are measured over identical sessions; if a price bar or dividend data is missing the result is shown as unavailable.' });
  }
  if (p === '/api/sources') {
    const snaps = loadSnapshots();
    const rows = st.watchlist.map((w) => ({ ticker: w.ticker, name: w.name, inputs: snaps[w.ticker]?.inputs || null, sources: snaps[w.ticker]?.sources || [], errors: snaps[w.ticker]?.dataErrors || [] }));
    const mk = snaps.__market || {};
    return ok(res, { mode: mode(), asOf: st.lastDaily?.asOf, rows, benchmark: { status: mk.benchmark?.status, lastBar: mk.benchmark?.history?.at(-1)?.d } });
  }
  if (p === '/api/config') return ok(res, { scoring, defaults: cfg.scoring, overrides: { dividend: st.weightOverrides.dividend }, sectors: cfg.watchlist.sectors });

  if (req.method === 'POST' && p === '/api/watchlist') {
    const b = await readBody(req);
    const t = String(b.ticker || '').toUpperCase().trim();
    if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(t)) return ok(res, { error: 'Invalid ticker' }, 400);
    if (b.action === 'remove') st.watchlist = st.watchlist.filter((w) => w.ticker !== t);
    else if (b.action === 'add') {
      if (st.watchlist.some((w) => w.ticker === t)) return ok(res, { error: `${t} is already on the watchlist` }, 400);
      if (!cfg.watchlist.sectors.includes(b.sector)) return ok(res, { error: 'Choose a sector' }, 400);
      st.watchlist.push({ ticker: t, name: String(b.name || t).slice(0, 80), sector: b.sector, industry: String(b.industry || b.sector).slice(0, 80), type: ['operating', 'bank', 'reit', 'insurance'].includes(b.type) ? b.type : 'operating' });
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
    if (b.scope && b.scope !== 'daily') return ok(res, { error: 'Unknown refresh scope' }, 400);
    const kind = 'daily';
    if (configError()) return ok(res, { error: configError() }, 400);
    try { return ok(res, await run(kind, 'manual refresh button')); } catch (e) { return ok(res, { error: e.message }, 500); }
  }
  if (req.method === 'POST' && p === '/api/reset' && mode() === 'demo') { resetData(); await run('daily', 'demo reset'); return ok(res, { reset: true }); }
  return ok(res, { error: 'Not found' }, 404);
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const f = path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname);
    if (!f.startsWith(PUBLIC + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return ok(res, { error: 'Not found' }, 404);
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  } catch (e) { console.error(e); ok(res, { error: e.message }, 500); }
});

const st1 = loadState(loadConfig()); // also migrates the old single-file layout into data/<mode>/
if (configError()) console.error(`CONFIGURATION ERROR: ${configError()}\nThe dashboard will start but will not refresh until this is fixed.`);
else if (!st1.lastDaily || st1.lastDaily.dataVersion !== DATA_VERSION || (mode() === 'live' && st1.lastDaily.asOf < lastCompletedSession())) {
  console.log('First run — building initial rankings (live mode takes a minute or two)…');
  try {
    const result = await run('daily', 'first run');
    if (result.failed && process.env.WEBSITE_BUILD) process.exit(1);
  } catch (e) {
    if (process.env.WEBSITE_BUILD) process.exit(1);
    console.error('First refresh failed:', e.message, '— the app will still start; press Refresh to retry.');
  }
}
if (process.env.WEBSITE_BUILD) logRequests();
server.listen(PORT, () => {
  console.log(`Dividend Radar on http://localhost:${server.address().port}  (mode: ${mode()}${mode() === 'demo' ? ' — synthetic data' : ` — SEC + ${priceSource()}`}, AI: ${aiEnabled() ? 'on' : 'off'})`);
  setInterval(schedulerTick, 60_000);
});
