// JSON-file persistence. Demo and live data are fully isolated:
//   data/settings.json        watchlist + weight overrides (shared, user settings)
//   data/<mode>/state.json    rankings, picks, changes, refresh log for that mode only
//   data/<mode>/snapshots.json latest normalized data per ticker for that mode only
//   data/cache/               raw provider responses (live only), with original fetch timestamps
import fs from 'node:fs';
import path from 'node:path';
import { mode } from './mode.js';

const ROOT = () => path.resolve(process.env.DATA_DIR || 'data');
const DIR = () => path.join(ROOT(), mode());
const readAt = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const writeAt = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p + '.tmp', JSON.stringify(v)); fs.renameSync(p + '.tmp', p); };

export function loadConfig() {
  const c = (f) => JSON.parse(fs.readFileSync(path.resolve('config', f), 'utf8'));
  return { watchlist: c('watchlist.json'), scoring: c('scoring.json'), themes: c('themes.json'), valuation: c('valuation.json') };
}

/** One-time migration from the single-file layout (data/state.json) to per-mode folders + shared settings. */
export function migrateLegacy() {
  const legacy = path.join(ROOT(), 'state.json');
  if (!fs.existsSync(legacy)) return null;
  const st = readAt(legacy, null);
  const m = st?.lastDaily?.mode === 'live' ? 'live' : 'demo';
  const dest = path.join(ROOT(), m);
  fs.mkdirSync(dest, { recursive: true });
  if (st && !fs.existsSync(path.join(ROOT(), 'settings.json'))) writeAt(path.join(ROOT(), 'settings.json'), { watchlist: st.watchlist, weightOverrides: st.weightOverrides || {} });
  if (!fs.existsSync(path.join(dest, 'state.json'))) fs.renameSync(legacy, path.join(dest, 'state.json')); else fs.renameSync(legacy, path.join(ROOT(), 'state.legacy.json'));
  const snaps = path.join(ROOT(), 'snapshots.json');
  if (fs.existsSync(snaps)) { if (!fs.existsSync(path.join(dest, 'snapshots.json'))) fs.renameSync(snaps, path.join(dest, 'snapshots.json')); else fs.rmSync(snaps); }
  return m;
}

export function loadSettings(cfg) {
  const s = readAt(path.join(ROOT(), 'settings.json'), null);
  return { watchlist: s?.watchlist || cfg.watchlist.tickers, weightOverrides: s?.weightOverrides || {} };
}
export const saveSettings = (s) => writeAt(path.join(ROOT(), 'settings.json'), { watchlist: s.watchlist, weightOverrides: s.weightOverrides || {} });

export function freshState() {
  return { version: 2, mode: mode(), demo: { day: -1, dayDates: {} }, lastDaily: null, lastGoodDaily: null, lastThemes: null, lastRefreshError: null, rankings: {}, changes: [], picks: [], aiCache: {}, refreshLog: [] };
}
/** State for the current mode, with the shared settings (watchlist, weights) attached. */
export function loadState(cfg) {
  migrateLegacy();
  const st = readAt(path.join(DIR(), 'state.json'), null) || freshState();
  const settings = loadSettings(cfg);
  st.watchlist = settings.watchlist; st.weightOverrides = settings.weightOverrides;
  return st;
}
export function saveState(st) {
  saveSettings(st);
  const { watchlist, weightOverrides, ...rest } = st;
  writeAt(path.join(DIR(), 'state.json'), { ...rest, mode: mode() });
}
export const loadSnapshots = () => readAt(path.join(DIR(), 'snapshots.json'), {});
export const saveSnapshots = (s) => writeAt(path.join(DIR(), 'snapshots.json'), s);
/** Clears this mode's rankings/picks/snapshots only. Settings and the other mode's data are untouched. */
export function resetData() { for (const f of ['state.json', 'snapshots.json']) fs.rmSync(path.join(DIR(), f), { force: true }); }

export function effectiveScoring(cfg, state) {
  const s = structuredClone(cfg.scoring);
  for (const [cat, w] of Object.entries(state.weightOverrides || {})) {
    if (!s[cat]?.weights) continue;
    // only keys the current scoring model knows (old overrides for renamed factors are ignored)
    for (const k of Object.keys(s[cat].weights)) if (w[k] != null) s[cat].weights[k] = w[k];
  }
  return s;
}
