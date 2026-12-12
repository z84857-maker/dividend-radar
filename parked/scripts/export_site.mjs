// Export a read-only static copy of the running app (default http://localhost:3000) to ./site.
// Usage: node scripts/export_site.mjs [baseUrl] [outDir]
import fs from 'node:fs';
import path from 'node:path';

const base = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const out = path.resolve(process.argv[3] || 'site');
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const write = (rel, data) => { const f = path.join(out, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
const getJson = async (p) => { const r = await fetch(base + p); if (!r.ok) return null; return r.text(); };

fs.rmSync(out, { recursive: true, force: true });
const pages = ['state', 'rankings/short', 'rankings/long', 'rankings/dividend', 'rankings/themes', 'rankings/market', 'changes', 'picks', 'sources', 'config', 'valuation'];
const tickers = new Set();
for (const p of pages) {
  const body = await getJson(`/api/${p}`);
  if (body == null) throw new Error(`/api/${p} failed — is the app running at ${base}?`);
  write(`api/${p}.json`, body);
  for (const m of body.matchAll(/"(?:ticker|t)":"([A-Z][A-Z.\-]{0,6})"/g)) tickers.add(m[1]);
}
const sel = JSON.parse(fs.readFileSync(path.join(out, 'api/valuation.json'), 'utf8'));
if (sel.ticker) {
  const v = await getJson(`/api/valuation/${sel.ticker}`);
  if (v) write(`api/valuation/${sel.ticker}.json`, v);
}
let n = 0;
for (const t of [...tickers].sort()) { const s = await getJson(`/api/stock/${t}`); if (s) { write(`api/stock/${t}.json`, s); n++; } }

const state = JSON.parse(fs.readFileSync(path.join(out, 'api/state.json'), 'utf8'));
const asOf = state.lastDaily?.asOf || '';
if (!asOf) throw new Error('The app has no rankings yet (no completed daily refresh); nothing to publish.');
for (const f of ['app.js', 'valuation.js', 'static.js', 'styles.css']) fs.copyFileSync(path.join(root, 'public', f), path.join(out, f));
fs.mkdirSync(path.join(out, 'lib'), { recursive: true });
fs.copyFileSync(path.join(root, 'src/valuation/model.js'), path.join(out, 'lib/model.js'));
let html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8')
  .replace('<html lang="en">', '<html lang="en" data-static="1">')
  .replace('<title>Dividend Radar</title>', '<title>Dividend Radar</title>\n  <meta name="claude:search" content="A U.S. stock research dashboard that ranks companies with fixed, published rules for short-term, long-term, emerging-theme and dividend investors. It includes a valuation workspace with a discounted cash flow model, a reverse DCF that shows the growth the share price implies, an acquisition analysis and an earnings-quality check, with every figure linked to its SEC filing. Read-only snapshot of a stock screener and equity research tool." />')
  .replace('<div id="demo-banner" hidden>', `<div class="snapshot">Read-only website snapshot of data as of ${asOf}. Source code, Excel model and pitch deck: <a href="https://github.com/z84857-maker/dividend-radar">github.com/z84857-maker/dividend-radar</a></div>\n  <div id="demo-banner" hidden>`);
write('index.html', html);
fs.appendFileSync(path.join(out, 'styles.css'), '\n.snapshot{background:#1c1917;color:#e7e5e4;font-size:13px;padding:6px 16px;text-align:center}.snapshot a{color:#fbbf24}\n');
console.log(`Exported ${pages.length + 1} API answers and ${n} stock pages (as of ${asOf}) to ${out}`);
