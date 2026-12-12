// Small pure helpers shared by scorers, providers and tests.

export const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));

/** Linear ramp: value at `zero` -> 0, value at `full` -> 1 (works for descending ramps too). */
export function ramp(value, zero, full) {
  if (value == null || !Number.isFinite(value)) return null;
  if (full === zero) return value >= full ? 1 : 0;
  return clamp((value - zero) / (full - zero));
}

export function cagr(start, end, years) {
  if (start == null || end == null || years <= 0) return null;
  if (start <= 0 || end <= 0) return null;
  return Math.pow(end / start, 1 / years) - 1;
}

export const round = (x, d = 2) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
export const pct = (x, d = 1) => (x == null || !Number.isFinite(x) ? '—' : `${(x * 100).toFixed(d)}%`);
export const sum = (a) => a.reduce((s, x) => s + x, 0);
export const mean = (a) => (a.length ? sum(a) / a.length : null);
export function stdev(a) {
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(sum(a.map((x) => (x - m) ** 2)) / (a.length - 1));
}

export const DAY = 86400000;
export const toDate = (s) => new Date(`${String(s).slice(0, 10)}T00:00:00Z`);
export const iso = (d) => new Date(d).toISOString().slice(0, 10);
export const addDays = (s, n) => iso(toDate(s).getTime() + n * DAY);
export const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / DAY);

/** Deterministic PRNG (mulberry32) seeded from a string — used by demo data. */
export function rng(seedStr) {
  let h = 1779033703 ^ seedStr.length;
  for (let i = 0; i < seedStr.length; i++) {
    h = Math.imul(h ^ seedStr.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  const next = () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.normal = () => {
    const u = Math.max(next(), 1e-12), v = next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  next.pick = (arr) => arr[Math.floor(next() * arr.length)];
  return next;
}

// ---- price-series helpers (history sorted ascending: [{d, c, v, h, l}]) ----
export function sma(hist, n, endIdx = hist.length - 1) {
  if (endIdx + 1 < n) return null;
  let s = 0;
  for (let i = endIdx - n + 1; i <= endIdx; i++) s += hist[i].c;
  return s / n;
}
export function ret(hist, n) {
  if (hist.length <= n) return null;
  const a = hist[hist.length - 1 - n].c, b = hist[hist.length - 1].c;
  return b / a - 1;
}
export function avgVolume(hist, n, offset = 0) {
  const end = hist.length - 1 - offset;
  if (end + 1 < n) return null;
  let s = 0;
  for (let i = end - n + 1; i <= end; i++) s += hist[i].v;
  return s / n;
}
export function atrPct(hist, n = 14) {
  if (hist.length < n + 1) return null;
  let s = 0;
  for (let i = hist.length - n; i < hist.length; i++) {
    const p = hist[i - 1].c, x = hist[i];
    const hi = x.h ?? x.c, lo = x.l ?? x.c;
    s += Math.max(hi - lo, Math.abs(hi - p), Math.abs(lo - p));
  }
  return s / n / hist[hist.length - 1].c;
}
export function realizedVol(hist, n = 20) {
  if (hist.length < n + 1) return null;
  const r = [];
  for (let i = hist.length - n; i < hist.length; i++) r.push(Math.log(hist[i].c / hist[i - 1].c));
  return stdev(r) * Math.sqrt(252);
}
export function lowestClose(hist, n) {
  return Math.min(...hist.slice(-n).map((x) => x.c));
}
/** Close on or before date `d` (ISO). */
export function closeOn(hist, d) {
  let best = null;
  for (const x of hist) { if (x.d <= d) best = x; else break; }
  return best;
}
