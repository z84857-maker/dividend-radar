import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

test('demo refresh and legacy files expose only dividend features', { timeout: 15000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dividend-api-'));
  const server = spawn(process.execPath, ['src/server.js'], {
    env: { ...process.env, DATA_MODE: 'demo', DATA_DIR: dir, SCHEDULER: 'off', ANTHROPIC_API_KEY: '', PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errors = '';
  server.stderr.on('data', chunk => { errors += chunk; });
  t.after(async () => {
    if (server.exitCode === null && !server.signalCode) {
      const exit = once(server, 'exit');
      server.kill();
      await exit;
    }
    rmSync(dir, { recursive: true, force: true });
    assert.equal(errors, '');
  });
  let base;
  for await (const line of createInterface({ input: server.stdout })) {
    const port = line.match(/localhost:(\d+)/)?.[1];
    if (port) { base = 'http://127.0.0.1:' + port; break; }
  }
  assert.ok(base);
  const get = async path => {
    const response = await fetch(base + '/api/' + path);
    assert.equal(response.status, 200, path);
    return response.json();
  };
  const post = (path, body) => fetch(base + '/api/' + path, { method: 'POST', body: JSON.stringify(body) });
  const html = await (await fetch(base)).text();
  assert.match(html, /href="#\/dividends"/);
  assert.doesNotMatch(html, /#\/(valuation|market|emerging|long|short)/);
  const ranking = await get('rankings/dividend');
  assert.ok(ranking.top);
  const stock = await get('stock/' + ranking.top.ticker);
  assert.ok(stock.snapshot.dividends.length);
  assert.equal(stock.dividend.score, ranking.top.score);
  for (const key of ['analytics', 'short', 'long', 'themes']) assert.ok(!(key in stock));
  assert.equal((await get('valuation')).selected, 'LMT');
  const model = await get('valuation/LMT?wacc=0.08');
  assert.equal(model.price, 610.34);
  assert.equal(model.assumptions.wacc, 0.08);
  assert.equal(model.snapshot.kind, 'real-sec-snapshot');
  for (const query of ['wacc=', 'wacc=0.02', 'margin=bad', 'price=1', 'growth=0&growth=1'])
    assert.equal((await fetch(base + '/api/valuation/LMT?' + query)).status, 400, query);
  for (const route of ['/api/valuation/UNKNOWN', '/lib/model.js', '/exports/report.xlsx',
    '/valuation.js', '/parked/package.json', ...['short', 'long', 'market', 'themes'].map(k => '/api/rankings/' + k)]) {
    assert.equal((await fetch(base + route)).status, 404, route);
  }
  assert.equal((await post('refresh', { scope: 'themes' })).status, 400);
  assert.equal((await post('weights', { category: 'longTerm', reset: true })).status, 400);
  assert.equal((await fetch(base + '/api/stock/UNKNOWN')).status, 404);
  await t.test('read-only website exports dividend pages and ticker data only', () => {
    const out = join(dir, 'site');
    execFileSync(process.execPath, ['scripts/build-website.js', base, out], { env: { DATA_MODE: 'demo' } });
    assert.match(readFileSync(join(out, 'index.html'), 'utf8'), /data-static/);
    const read = name => JSON.parse(readFileSync(join(out, 'api', name + '.json')));
    assert.equal(typeof read('state').updates.open, 'boolean');
    assert.deepEqual(read('state').updates.items, []);
    assert.deepEqual(read('rankings/dividend'), ranking);
    assert.deepEqual(read('stock/' + ranking.top.ticker), stock);
    for (const page of ['state', 'changes', 'picks', 'sources', 'config']) assert.ok(read(page));
    assert.throws(() => read('valuation'), { code: 'ENOENT' });
  });
  const snapshots = join(dir, 'demo', 'snapshots.json');
  const saved = readFileSync(snapshots, 'utf8');
  const fixture = JSON.parse(saved);
  const ticker = ranking.top.ticker;
  await t.test('ticker close matches the stored latest close and is explicitly null if missing', async () => {
    assert.equal(stock.snapshot.price.close, fixture[ticker].price.last);
    fixture[ticker].price = { date: stock.snapshot.price.date };
    writeFileSync(snapshots, JSON.stringify(fixture));
    assert.equal((await get('stock/' + ticker)).snapshot.price.close, null);
  });
  await t.test('ticker preserves per-row split flags and marks legacy basis unknown', async () => {
    fixture[ticker].dividends = [true, false, undefined].map(splitAdjusted => ({ ...stock.snapshot.dividends[0], splitAdjusted }));
    writeFileSync(snapshots, JSON.stringify(fixture));
    const result = await get('stock/' + ticker);
    assert.deepEqual(result.snapshot.dividends.map(row => row.splitAdjusted), [true, false, null]);
    assert.ok(stock.snapshot.dividends.every(row => row.splitAdjusted === false));
  });
  writeFileSync(snapshots, saved);
  const file = join(dir, 'demo', 'state.json');
  const state = JSON.parse(readFileSync(file));
  assert.deepEqual(Object.keys(state.rankings), ['dividend']);
  state.picks.push({ category: 'short' });
  state.changes.push({ category: 'long' });
  state.refreshLog.push({ kind: 'themes' });
  state.rankings.market = { simple: { level: 'legacy' } };
  writeFileSync(file, JSON.stringify(state));
  assert.ok((await get('picks')).picks.every(p => p.category === 'dividend'));
  assert.ok((await get('changes')).changes.every(c => c.category === 'dividend'));
  const status = await get('state');
  assert.ok(!('marketLevel' in status));
  assert.ok(status.refreshLog.every(r => r.kind !== 'themes'));
  const refreshed = await post('refresh', { scope: 'daily' });
  assert.equal(refreshed.status, 200, await refreshed.clone().text());
  assert.ok((await refreshed.json()).asOf > ranking.asOf);
  // Day two of the synthetic replay contains a dividend cut.
  assert.equal((await post('refresh', { scope: 'daily' })).status, 200);
  const cut = (await get('changes')).changes.find(c => c.events?.some(e => e.type === 'dividend_cut'));
  assert.ok(cut && cut.to < cut.from);
  assert.equal((await post('weights', { category: 'dividend', reset: true })).status, 200);
  assert.equal((await post('watchlist', { action: 'remove', ticker: cut.ticker })).status, 200);
  const rescored = await get('rankings/dividend');
  assert.ok(!rescored.table.some(row => row.ticker === cut.ticker));
});
