import test from 'node:test';
import assert from 'node:assert/strict';
import { earningsQuality } from '../src/earnings-quality.js';

test('standalone quarters use the prior YTD, including FY less nine months for Q4', () => {
  const rows = earningsQuality('2026-12-11');
  assert.equal(rows.length, 15);
  assert.equal(rows[0].flag, null);
  assert.deepEqual(rows.filter(r => r.flag).map(r => r.end), ['2025-03-30', '2026-09-27']);
  const q4 = rows.find(r => r.end === '2025-12-31');
  assert.deepEqual([q4.netIncome, q4.ocf, q4.netIncomeChange, q4.ocfChange], [1344, 3219, 817, 2196]);
  const q = rows.at(-1);
  assert.deepEqual([q.netIncome, q.ocf, q.netIncomeChange, q.ocfChange], [1845, 3438, 226, -290]);
  assert.deepEqual([q.receivables, q.inventory, q.payables, q.contractAssets], [260, 424, 79, -861]);
  assert.match(q.assessment, /unresolved/i);
  assert.match(q.url, /000162828026066928\/lmt-20260927.htm$/);
});

test('neither results nor later evidence leak before filing', () => {
  assert.deepEqual(earningsQuality('2023-04-17'), []);
  const q = earningsQuality('2025-07-21').at(-1);
  assert.equal(q.end, '2025-03-30');
  assert.deepEqual([q.netIncomeChange, q.ocfChange], [167, -226]);
  assert.equal(q.followUp.length, 0);
  const later = earningsQuality('2026-07-23').find(r => r.end === q.end);
  assert.equal(later.followUp.at(-1).filed, '2026-07-23');
  assert.ok(later.followUp.every(x => x.filed <= '2026-07-23' && x.url.startsWith('https://www.sec.gov/')));
});

test('a timing designation requires evidence in later filings', () => {
  const rows = earningsQuality('2026-12-11');
  assert.deepEqual(rows.filter(r => r.flag).map(r => r.status), ['timing', 'unresolved']);
  assert.equal(earningsQuality('2025-04-22').at(-1).status, 'unresolved');
  assert.match(rows.at(-1).summary, /no persistent divergence/i);
});
