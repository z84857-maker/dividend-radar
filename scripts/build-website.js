// Build a read-only GitHub Pages site from the running dividend API.
// Require a fresh output directory so old or unrelated files cannot be published.
import { mkdirSync, writeFileSync, readFileSync, copyFileSync } from 'node:fs';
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
if (!state.lastDaily?.asOf || state.lastRefreshError || state.configError || state.busy ||
    (process.env.DATA_MODE && state.mode !== process.env.DATA_MODE)) throw new Error('No successful daily refresh');
const ranking = await publish('rankings/dividend');
if (ranking.asOf !== state.lastDaily.asOf) throw new Error('Inconsistent ranking date');
for (const page of ['picks', 'changes', 'sources', 'config']) await publish(page);
const current = new Set(state.coverage.watchlist.map(w => w.ticker));
for (const ticker of tickers) await publish('stock/' + ticker, !current.has(ticker));

for (const asset of ['app.js', 'styles.css']) copyFileSync(join('public', asset), join(out, asset));
const html = readFileSync('public/index.html', 'utf8').replace('<html lang="en">', '<html lang="en" data-static>');
writeFileSync(join(out, 'index.html'), html);
writeFileSync(join(out, '.nojekyll'), '');
