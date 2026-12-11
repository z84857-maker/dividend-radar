// Dividend Radar HTTP server: JSON API + static dashboard + in-process scheduler. Zero dependencies.
import './env.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { refreshDaily, refreshThemes, rescore, mode, priceSource, DATA_VERSION } from './pipeline.js';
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
    if (kind === 'daily') return await refreshDaily({ reason });
    if (kind === 'themes') return await refreshThemes({ reason });
    if (kind === 'rescore') return await rescore();
    if (kind === 'all') { const a = await refreshDaily({ reason }); await refreshThemes({ reason }); return a; }
  } finally { busy = null; }
}

// ---------- scheduler ----------
function schedulerTick() {
  if (process.env.SCHEDULER === 'off' || busy) return;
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
  if (mode() === 'live' && st.lastDaily && st.lastDaily.asOf < session) flags.push(`Rankings are from ${st.lastDaily.asOf}; latest session is ${session} — refresh pending`);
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
      mode: mode(), priceSource: mode() === 'live' ? priceSource() : null, ai: aiEnabled(), busy, lastDaily: st.lastDaily, lastThemes: st.lastThemes, staleness: staleFlags(st, scoring),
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
  if (p === '/api/picks') return ok(res, { picks: st.picks.slice().reverse(), benchmark: cfg.watchlist.benchmark });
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
    try { return ok(res, await run(kind, 'manual refresh button')); } catch (e) { return ok(res, { error: e.message }, 500); }
  }
  if (req.method === 'POST' && p === '/api/reset' && mode() === 'demo') { resetData(); await run('all', 'demo reset'); return ok(res, { reset: true }); }
  return ok(res, { error: 'Not found' }, 404);
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    let f = path.join(PUBLIC, path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, ''));
    if (!f.startsWith(PUBLIC) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(PUBLIC, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  } catch (e) { console.error(e); ok(res, { error: e.message }, 500); }
});

const st0 = loadState(loadConfig());
if (st0.lastDaily && st0.lastDaily.mode !== mode()) { console.log(`Data mode changed (${st0.lastDaily.mode} → ${mode()}) — clearing old ${st0.lastDaily.mode} rankings and picks`); resetData(); }
const st1 = loadState(loadConfig());
if (!st1.lastDaily || (mode() === 'live' && (st1.lastDaily.dataVersion !== DATA_VERSION || st1.lastDaily.asOf < lastCompletedSession()))) {
  console.log('First run — building initial rankings (live mode takes a minute or two)…');
  try { await run('all', 'first run'); } catch (e) { console.error('First refresh failed:', e.message, '— the app will still start; press Refresh to retry.'); }
}
server.listen(PORT, () => {
  console.log(`Dividend Radar on http://localhost:${PORT}  (mode: ${mode()}${mode() === 'demo' ? ' — synthetic data' : ` — SEC + ${priceSource()}`}, AI: ${aiEnabled() ? 'on' : 'off'})`);
  setInterval(schedulerTick, 60_000);
});
