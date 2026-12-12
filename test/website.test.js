import test from 'node:test';
import assert from 'node:assert/strict';
import { marketOpen, lastCompletedSession } from '../src/calendar.js';
import { websiteUpdates } from '../src/website.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('New York regular session, DST, holidays and short sessions', () => {
  const open = stamp => marketOpen(new Date(stamp + 'Z'));
  assert.equal(open('2026-01-05T14:29'), false);
  assert.equal(open('2026-01-05T14:30'), true);
  assert.equal(open('2026-07-06T13:30'), true);
  assert.equal(open('2026-07-06T20:00'), false);
  assert.equal(open('2026-07-03T15:00'), false);
  assert.equal(open('2026-11-27T18:00'), false);
  assert.equal(lastCompletedSession(new Date('2026-11-27T18:01Z')), '2026-11-27');
});

test('synthetic watchlist checks filings again but caches documents and skips closed quotes', async t => {
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'radar-'));
  t.after(() => rmSync(process.env.DATA_DIR, { recursive: true }));
  const calls = [];
  let fail = false;
  const recent = {
    form: ['8-K','8-K','8-K'], items: ['8.01','2.02,9.01','7.01'],
    filingDate: ['2025-07-07', '2025-07-03', '2025-07-02'],
    accessionNumber: ['0000000001-26-000001','0000000001-26-000002','0000000001-26-000003'],
    primaryDocument: ['a.htm','b.htm','c.htm'],
  };
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    if (fail) return new Response('', { status: 403 });
    if (url.includes('company_tickers')) return Response.json([{ticker:'TEST', cik_str:1}]);
    if (url.includes('submissions')) return Response.json({filings:{recent}});
    if (url.includes('yahoo')) return Response.json({chart:{result:[{meta:{regularMarketPrice:12,regularMarketTime:Date.parse('2025-07-07T13:30Z') / 1000,currency:'USD'}}]}});
    if (url.endsWith('c.htm')) return new Response('', { status: 403 });
    if (url.endsWith('index.json')) return Response.json({directory:{item:url.includes('000003/') ? [{name:'ex99.htm'}] : []}});
    return new Response(url.endsWith('a.htm') ? '<p>Board declared a special dividend.</p>' : 'Other business.');
  });
  const list = [{ticker:'TEST'}];
  const first = await websiteUpdates(list, new Date('2025-07-07T16:00Z'));
  assert.deepEqual(first.unavailable, ['TEST']);
  assert.equal(first.items.length, 2);
  assert.equal(first.items[0].excerpt, 'Board declared a special dividend.');
  assert.match(first.items[0].url, /000000000126000001\/0000000001-26-000001-index.html$/);
  assert.equal(first.items[1].earnings, true);
  assert.equal(first.quotes.TEST.price, 12);
  calls.length = 0;
  await websiteUpdates(list, new Date('2025-07-07T22:00Z'));
  assert.equal(calls.length, 2); // retry only the missing document and submissions
  assert.match(calls[0], /submissions/);
  const stale = await websiteUpdates(list, new Date('2025-07-08T16:00Z'));
  assert.deepEqual(stale.quotes, {});
  fail = true;
  await assert.rejects(websiteUpdates(list, new Date('2025-07-08T22:00Z')), /SEC news unavailable/);
});

test('website FMP budget counts failed HTTP attempts', async t => {
  const { fmpGet } = await import('../src/providers/live.js');
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'radar-'));
  process.env.WEBSITE_BUILD = '1';
  t.after(() => rmSync(process.env.DATA_DIR, { recursive: true }));
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 403 }));
  const dir = join(process.env.DATA_DIR, 'cache');
  mkdirSync(dir);
  const file = join(dir, 'website-fmp-budget.json');
  for (const invalid of [null, '{', '{"__cache":2,"body":["bad"]}']) {
    if (invalid) writeFileSync(file, invalid);
    assert.equal((await fmpGet('dividends', { symbol: 'TEST' })).status, 'rate_limited');
  }
  assert.equal(fetch.mock.callCount(), 0);
  // Synthetic previous run, one expired attempt and one still in the rolling window.
  writeFileSync(file, JSON.stringify({ __cache: 2, body: [Date.now() - 86400000, Date.now()] }));
  for (let i = 0; i < 101; i++) await fmpGet('dividends', { symbol: 'TEST' });
  assert.equal(fetch.mock.callCount(), 99);
});

test('only the immediately preceding website cache can authorize FMP', async t => {
  const { prepareWebsiteBudget } = await import('../src/net.js');
  const dir = mkdtempSync(join(tmpdir(), 'radar-'));
  process.env.DATA_DIR = dir;
  t.after(() => rmSync(dir, { recursive: true }));
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const previous = 'data-v2-7-1';
  assert.equal(prepareWebsiteBudget(previous, 8, 1), false); // ledger missing
  now += 86400000 - 1;
  assert.equal(prepareWebsiteBudget(previous, 8, 1), false);
  now++;
  assert.equal(prepareWebsiteBudget(previous, 8, 1), true);
  for (const key of ['', 'data-48921009558', 'data-v2-6-1']) {
    assert.equal(prepareWebsiteBudget(key, 8, 1), false);
    assert.equal(prepareWebsiteBudget(previous, 8, 1), false);
    now += 86400000;
  }
  assert.equal(prepareWebsiteBudget(previous, 8, 2), false);
});
