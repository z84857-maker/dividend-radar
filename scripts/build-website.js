// Build a read-only GitHub Pages site from the running dividend API.
// Require a fresh output directory so old or unrelated files cannot be published.
import { mkdirSync, writeFileSync, readFileSync, copyFileSync, cpSync } from 'node:fs';
import '../src/env.js';
import { websiteUpdates } from '../src/website.js';
import { staticIndexHtml } from '../src/static-site.js';
import { logRequests } from '../src/net.js';
import { marketOpen, lastCompletedSession } from '../src/calendar.js';
import { join } from 'node:path';

const [, , base = 'http://localhost:3000', out = 'site'] = process.argv;
mkdirSync(out);
const tickers = new Set();
async function publish(route, optional = false) {
  const response = await fetch(new URL('/api/' + route, base));
  if (optional && response.status === 404) return;
  if (!response.ok) throw new Error(route + ' returned ' + response.status);
  const data = await response.json();
  if (!data) throw new Error('Missing ' + route);
  if (route === 'state') {
    if (!data.lastDaily?.asOf || data.lastRefreshError || data.configError || data.busy ||
        (process.env.DATA_MODE && data.mode !== process.env.DATA_MODE)) throw new Error('No successful daily refresh');
    if (data.mode === 'live' && !process.env.SEC_USER_AGENT?.includes('@')) throw new Error('SEC contact required');
    const now = new Date();
    if (data.mode === 'live' && data.lastDaily.asOf !== lastCompletedSession(now)) throw new Error('Missing latest session');
    data.updates = data.mode === 'live'
      ? await websiteUpdates(data.coverage.watchlist, now)
      : { at: now.toISOString(), open: marketOpen(now), items: [], quotes: {}, unavailable: [] };
    logRequests();
  }
  const json = JSON.stringify(data, (key, value) => {
    if (key === 'ticker' && typeof value === 'string' && /^[A-Z][A-Z0-9.-]{0,9}$/.test(value)) tickers.add(value);
    return value;
  });
  for (const key of ['SEC_USER_AGENT', 'ANTHROPIC_API_KEY', 'FMP_API_KEY']) {
    const secret = process.env[key];
    if (secret && (json.includes(secret) || json.includes(encodeURIComponent(secret)))) throw new Error('Private configuration in ' + route);
  }
  writeFileSync(join(out, 'api', route + '.json'), json);
  return data;
}

mkdirSync(join(out, 'api', 'rankings'), { recursive: true });
mkdirSync(join(out, 'api', 'stock'));
const state = await publish('state');
const ranking = await publish('rankings/dividend');
if (ranking.asOf !== state.lastDaily.asOf) throw new Error('Inconsistent ranking date');
for (const page of ['picks', 'changes', 'sources', 'config']) await publish(page);
const current = new Set(state.coverage.watchlist.map(w => w.ticker));
for (const ticker of tickers) await publish('stock/' + ticker, !current.has(ticker));

const assets = {};
for (const asset of ['app.js', 'styles.css']) { copyFileSync(join('public', asset), join(out, asset)); assets[asset] = readFileSync(join(out, asset)); }
// Self-hosted Epilogue (OFL) that styles.css loads.
cpSync(join('public', 'fonts'), join(out, 'fonts'), { recursive: true });
writeFileSync(join(out, 'index.html'), staticIndexHtml(readFileSync('public/index.html', 'utf8'), assets));
writeFileSync(join(out, '.nojekyll'), '');
