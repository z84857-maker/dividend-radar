// JSON-file persistence (no database needed). data/state.json holds rankings, picks, changes and settings;
// data/snapshots.json holds the latest normalized data per ticker.
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.resolve(process.env.DATA_DIR || 'data');
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch { return d; } };
const write = (f, v) => { fs.mkdirSync(DIR, { recursive: true }); const p = path.join(DIR, f); fs.writeFileSync(p + '.tmp', JSON.stringify(v)); fs.renameSync(p + '.tmp', p); };

export function loadConfig() {
  const c = (f) => JSON.parse(fs.readFileSync(path.resolve('config', f), 'utf8'));
  return { watchlist: c('watchlist.json'), scoring: c('scoring.json'), themes: c('themes.json') };
}

export function freshState(cfg) {
  return {
    version: 1, watchlist: cfg.watchlist.tickers, weightOverrides: {}, demo: { day: -1, dayDates: {} },
    lastDaily: null, lastThemes: null, rankings: {}, changes: [], picks: [], aiCache: {}, refreshLog: [],
  };
}
export const loadState = (cfg) => read('state.json', null) || freshState(cfg);
export const saveState = (s) => write('state.json', s);
export const loadSnapshots = () => read('snapshots.json', {});
export const saveSnapshots = (s) => write('snapshots.json', s);
export function resetData() { for (const f of ['state.json', 'snapshots.json']) fs.rmSync(path.join(DIR, f), { force: true }); }

/** Scoring config with any weight overrides saved from the UI. */
export function effectiveScoring(cfg, state) {
  const s = structuredClone(cfg.scoring);
  for (const [cat, w] of Object.entries(state.weightOverrides || {})) if (s[cat]) s[cat].weights = { ...s[cat].weights, ...w };
  return s;
}
