// Render the same scripts as the browser with a minimal DOM and synthetic API fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync('public/app.js', 'utf8');
async function render(path, body, status = 200, updates) {
  const app = { addEventListener() {}, setAttribute() {}, querySelectorAll: () => [] };
  const document = { querySelector: () => app, querySelectorAll: () => [] };
  const fetch = async url => url === '/api/state' ? Response.json({ mode: 'demo', updates }) : Response.json(body, { status });
  await runInNewContext(script, { document, window: app, location: { hash: '#' + path }, fetch, setTimeout, clearTimeout, URLSearchParams });
  return app.innerHTML;
}

test('ticker handles partial histories, unknown basis and resumed dividends', async () => {
  const html = await render('/stock/TEST', {
    snapshot: { name: 'Synthetic', inputs: { dividendFinancials: { basis: 'fiscal-year' } }, dividends: [
      { kind: 'regular', amount: 1 }, { kind: 'regular', amount: 0.1234, exDate: '2020-01-01', splitAdjusted: true },
    ] },
    dividend: { factors: [
      { key: 'yield', weight: 0, points: 0, details: { attribution: {} } },
      { key: 'consistency', details: { suspensions: [{ from: '2020-01-01', resumed: '2021-01-01' }] } },
      { key: 'growth', details: { growth1y: 0.125 } },
    ] },
  });
  for (const token of ['Resumed Jan 1, 2021', '$0.1234', '0 / 0', '1-year', '12.5%', 'FY', 'Split-adjusted', 'Unknown']) assert.ok(html.includes(token), token);
  assert.doesNotMatch(html, /\[object Object\]|undefined|NaN|TTM/);
});

test('one qualifying stock and incomplete exclusion metadata still render', async () => {
  const html = await render('/dividends', { top: { name: 'Synthetic', score: 63.2 }, table: [{ ticker: 'TEST', excluded: true }] });
  assert.match(html, /Synthetic ranks first/);
  assert.doesNotMatch(html, /followed by|undefined/);
});

test('payment history preserves small per-share amounts and excludes undated rows from annual sums', async () => {
  const html = await render('/stock/TEST', { snapshot: { dividends: [
    { kind: 'regular', amount: 0.000025, exDate: '2020-02-01' },
    { kind: 'regular', amount: 0.25, exDate: '2020-01-01' },
    { kind: 'regular', amount: 0.5 },
  ] } });
  assert.match(html, /\$0\.000025/);
  assert.match(html, /\$0\.250025/);
});

test('404 offers to add the ticker and 500 offers a retry', async () => {
  const unknown = await render('/stock/TEST', { error: 'No data' }, 404);
  assert.match(unknown, /watchlist\?add=TEST/);
  const failed = await render('/stock/TEST', { error: 'Unavailable' }, 500);
  assert.match(failed, /data-retry/);
  assert.doesNotMatch(failed, /watchlist\?add=/);
});

test('empty rankings and non-payers have distinct empty states', async () => {
  assert.match(await render('/dividends', null), /Press Refresh/);
  const html = await render('/stock/TEST', { snapshot: {}, dividend: { reason: 'Pays no regular dividend' } });
  assert.match(html, /Pays no regular dividend/);
  assert.match(html, /No dividend records/);
  assert.doesNotMatch(html, /\$0\.00|0\.0%|undefined|NaN/);
});

test('snapshot news filters by ticker, escapes filing text and shows quote time', async () => {
  const updates = { at: '2026-07-06T16:00:00Z', open: true, unavailable: [],
    quotes: { TEST: { price: 12, at: '2026-07-06T15:55:00Z' } },
    items: ['TEST', 'OTHER'].map(ticker => ({ ticker, form: '8-K', filed: '2026-07-06',
      url: 'https://www.sec.gov/Archives/' + ticker, excerpt: '<b>synthetic</b>' })) };
  const html = await render('/stock/TEST', { snapshot: {} }, 200, updates);
  assert.match(html, /Latest dividend news/);
  assert.match(html, /&lt;b&gt;synthetic/);
  assert.match(html, /\$12.00.*11:55 AM ET/);
  assert.doesNotMatch(html, /OTHER/);
  const list = await render('/dividends', {}, 200, updates);
  assert.match(list, /href="https:\/\/www.sec.gov\/Archives\/OTHER"/);
});

test('sticky header height is published for scroll offsets', async () => {
  const set = {};
  const header = { getBoundingClientRect: () => ({ height: 88.4 }) };
  const app = { addEventListener() {}, setAttribute() {}, querySelectorAll: () => [] };
  const document = { documentElement: { hasAttribute: () => false, style: { setProperty: (k, v) => { set[k] = v; } } },
    querySelector: (s) => (s === 'header.top' ? header : app), querySelectorAll: () => [] };
  let observed;
  class ResizeObserver { constructor(cb) { this.cb = cb; } observe(el) { observed = el; this.cb(); } }
  await runInNewContext(script, { document, window: app, location: { hash: '#/method' }, ResizeObserver,
    fetch: async () => Response.json({}), setTimeout, clearTimeout, URLSearchParams });
  assert.equal(observed, header);
  assert.equal(set['--header-h'], '89px');
});

test('a chart with a cut year marks its columns container so every column reserves the Cut line', async () => {
  const dividends = ['2020-03-01', '2021-03-01', '2022-03-01'].map(exDate => ({ kind: 'regular', amount: 0.5, exDate }));
  const cut = await render('/stock/TEST', { snapshot: { dividends }, dividend: { factors: [{ key: 'consistency', details: { cuts: [{ date: '2021-03-01' }] } }] } });
  assert.match(cut, /class="cols has-cut"/);
  assert.match(cut, /2021<span class="cutmark">Cut<\/span>/);
  const plain = await render('/stock/TEST', { snapshot: { dividends } });
  assert.match(plain, /class="cols"/);
});

test('read-only snapshot explains an empty watchlist without asking for edits it hides', async () => {
  const app = { addEventListener() {}, setAttribute() {}, querySelectorAll: () => [] };
  const document = { documentElement: { hasAttribute: (a) => a === 'data-static', style: { setProperty() {} } }, querySelector: () => app, querySelectorAll: () => [] };
  const fetch = async (url) => Response.json(url === './api/state.json' ? { mode: 'demo', coverage: { watchlist: [] } } : { sectors: [] });
  await runInNewContext(script, { document, window: app, location: { hash: '#/watchlist' }, fetch, setTimeout, clearTimeout, URLSearchParams });
  assert.match(app.innerHTML, /snapshot/i);
  assert.doesNotMatch(app.innerHTML, /Add a ticker above|reset to the default list/);
});
