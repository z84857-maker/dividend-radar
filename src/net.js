// Network layer for live data: bounded timeouts, retries for transient failures, explicit statuses,
// and a disk cache that keeps each response's ORIGINAL fetch time and is reused only inside its freshness window.
import fs from 'node:fs';
import path from 'node:path';

/** Every provider result carries one of these statuses. Only 'ok' data may count toward eligibility. */
export const STATUS = {
  OK: 'ok', // data present and parsed
  EMPTY: 'empty', // the provider answered successfully with no rows (e.g. a company that pays no dividend)
  MISSING: 'missing', // the input does not exist in the response (e.g. an XBRL tag the company does not report)
  STALE: 'stale', // data present but older than the category allows
  UNAVAILABLE: 'unavailable', // endpoint refused (401/402/403/404), network failure or timeout after retries
  INVALID: 'invalid', // response could not be parsed or had an unexpected shape
  RATE_LIMITED: 'rate_limited', // HTTP 429 after retries
};
export const usable = (r) => r?.status === STATUS.OK;

const cacheDir = () => path.resolve(process.env.DATA_DIR || 'data', 'cache');
const fileFor = (key) => path.join(cacheDir(), key.replace(/[^a-z0-9._-]/gi, '_').slice(0, 180) + '.json');
export function readCache(key) {
  try {
    const j = JSON.parse(fs.readFileSync(fileFor(key), 'utf8'));
    if (j && j.__cache === 2) return j; // { __cache, fetchedAt, body }
  } catch { /* none */ }
  return null;
}
function writeCache(key, body, fetchedAt) {
  fs.mkdirSync(cacheDir(), { recursive: true });
  fs.writeFileSync(fileFor(key), JSON.stringify({ __cache: 2, fetchedAt, body }));
}
const ageHours = (iso) => (Date.now() - new Date(iso).getTime()) / 3.6e6;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One SEC queue across submissions, documents, facts and retries.
let queue = Promise.resolve(), lastSEC = 0;
function paceSEC() {
  queue = queue.then(async () => {
    const wait = 150 - (Date.now() - lastSEC);
    if (wait > 0) await sleep(wait);
    lastSEC = Date.now();
  });
  return queue;
}

const requests = { SEC: 0, FMP: 0, Nasdaq: 0, Yahoo: 0 };
export function logRequests() {
  console.log('Provider HTTP attempts', requests);
}

const budgetKey = 'website-fmp-budget';
const dayMs = 86400000;

function recentAttempts(now) {
  const body = readCache(budgetKey)?.body;
  if (Number.isSafeInteger(body?.blockedUntil) && body.blockedUntil > 0) {
    return now >= body.blockedUntil ? [] : null;
  }
  if (!Array.isArray(body) || !body.every(at => Number.isSafeInteger(at) && at > 0)) return null;
  return body.filter(at => now - at < dayMs);
}

export function prepareWebsiteBudget(matchedKey, runNumber, attempt) {
  const now = Date.now();
  // A prefix hit may predate a failed save. Require an unbroken chain of first attempts.
  if (Number(attempt) !== 1) return false;
  if (matchedKey === `data-v2-${Number(runNumber) - 1}-1`) {
    const recent = recentAttempts(now);
    if (recent) return recent.length < 100;
    if (readCache(budgetKey)?.body?.blockedUntil > now) return false;
  }
  // Unknown spend ages out after a full rolling day, even across midnight or DST.
  writeCache(budgetKey, { blockedUntil: now + dayMs }, new Date(now).toISOString());
  return false;
}

function reserveFmpCall() {
  const now = Date.now();
  const recent = recentAttempts(now);
  if (!recent || recent.length >= 100) return false;
  writeCache(budgetKey, [...recent, now], new Date(now).toISOString());
  return true;
}

/**
 * Fetch with explicit status.
 * @returns {Promise<{status, data, fetchedAt, fromCache, cacheNote?, error?, httpStatus?, url}>}
 */
export async function fetchStatus(url, {
  headers = {}, timeoutMs = 15000, retries = 2, as = 'json', cacheKey = url, ttlHours = 12, maxStaleHours = 24,
  validate = null, label = '', throttle = null,
} = {}) {
  let cached = cacheKey ? readCache(cacheKey) : null;
  if (cached && validate && validate(cached.body) !== true) cached = null; // never reuse a cached answer that fails today's checks
  if (cached && ageHours(cached.fetchedAt) < ttlHours) return { status: STATUS.OK, data: cached.body, fetchedAt: cached.fetchedAt, fromCache: true, url };

  let lastStatus = STATUS.UNAVAILABLE, lastErr = '', httpStatus = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (throttle) await throttle();
    const provider = label.split(' ')[0];
    if (provider === 'SEC') await paceSEC();
    if (provider === 'FMP' && process.env.WEBSITE_BUILD && !reserveFmpCall()) {
      lastStatus = STATUS.RATE_LIMITED;
      lastErr = 'Website daily request budget exhausted';
      break;
    }
    if (Object.hasOwn(requests, provider)) requests[provider]++;
    let res;
    try {
      res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      lastStatus = STATUS.UNAVAILABLE; lastErr = e.name === 'TimeoutError' ? `timed out after ${timeoutMs / 1000}s` : e.message;
      if (attempt < retries) { await sleep(400 * 2 ** attempt); continue; }
      break;
    }
    httpStatus = res.status;
    if (res.status === 429 || res.status >= 500) {
      lastStatus = res.status === 429 ? STATUS.RATE_LIMITED : STATUS.UNAVAILABLE; lastErr = `HTTP ${res.status}`;
      const ra = Number(res.headers?.get?.('retry-after'));
      if (attempt < retries) { await sleep(Math.min(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 600 * 2 ** attempt, 5000)); continue; }
      break;
    }
    if (!res.ok) { lastStatus = STATUS.UNAVAILABLE; lastErr = `HTTP ${res.status}${res.status === 402 || res.status === 403 ? ' (not included in plan / forbidden)' : res.status === 404 ? ' (not found)' : ''}`; break; }
    let body;
    try { body = as === 'json' ? await res.json() : await res.text(); }
    catch (e) { lastStatus = STATUS.INVALID; lastErr = `unparseable ${as}: ${e.message}`; break; }
    const v = validate ? validate(body) : true;
    if (v !== true) { lastStatus = /limit|too many/i.test(String(v)) ? STATUS.RATE_LIMITED : STATUS.INVALID; lastErr = String(v || 'unexpected response shape'); break; }
    const fetchedAt = new Date().toISOString();
    if (cacheKey) writeCache(cacheKey, body, fetchedAt);
    return { status: STATUS.OK, data: body, fetchedAt, fromCache: false, url };
  }
  // failed: reuse cache only inside its permitted freshness window, keeping the original timestamp
  if (cached && ageHours(cached.fetchedAt) < maxStaleHours) {
    return { status: STATUS.OK, data: cached.body, fetchedAt: cached.fetchedAt, fromCache: true, cacheNote: `live request failed (${lastStatus}: ${lastErr}); using cached copy from ${cached.fetchedAt}`, url };
  }
  return { status: lastStatus, data: null, fetchedAt: null, fromCache: false, error: `${label ? label + ': ' : ''}${lastErr}`, httpStatus, url, staleCache: cached ? cached.fetchedAt : null };
}
