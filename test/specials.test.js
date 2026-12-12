import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { scoreDividend } from '../src/scoring/dividend.js';
import { normalizeDividends } from '../src/providers/live.js';

const cfg = JSON.parse(fs.readFileSync('config/scoring.json')).dividend;

// Nasdaq COST ex-dates and amounts from the published 2026-12-11 snapshot (27856a2).
const cash = [
  ['2013-08-07', 0.31], ['2013-11-13', 0.31],
  ['2014-02-12', 0.31], ['2014-05-14', 0.355], ['2014-07-09', 0.355], ['2014-11-12', 0.355],
  ['2015-02-05', 5], ['2015-02-11', 0.355], ['2015-04-29', 0.4], ['2015-08-12', 0.4], ['2015-11-10', 0.4],
  ['2016-02-10', 0.4], ['2016-04-27', 0.45], ['2016-08-10', 0.45], ['2016-11-02', 0.45],
  ['2017-02-08', 0.45], ['2017-05-08', 7], ['2017-05-10', 0.5], ['2017-08-16', 0.5], ['2017-11-16', 0.5],
  ['2018-02-15', 0.5], ['2018-05-10', 0.57], ['2018-08-30', 0.57], ['2018-11-08', 0.57],
  ['2019-02-07', 0.57], ['2019-05-09', 0.65], ['2019-08-29', 0.65], ['2019-10-31', 0.65],
  ['2020-02-06', 0.65], ['2020-04-30', 0.7], ['2020-07-30', 0.7], ['2020-10-29', 0.7], ['2020-12-01', 10],
  ['2021-02-04', 0.7], ['2021-04-29', 0.79], ['2021-07-29', 0.79], ['2021-10-28', 0.79],
  ['2022-02-03', 0.79], ['2022-04-28', 0.9], ['2022-07-28', 0.9], ['2022-10-27', 0.9],
  ['2023-02-02', 0.9], ['2023-05-04', 1.02], ['2023-08-24', 1.02], ['2023-11-02', 1.02], ['2023-12-27', 15],
  ['2024-02-01', 1.02], ['2024-04-25', 1.16], ['2024-07-26', 1.16], ['2024-11-01', 1.16],
  ['2025-02-07', 1.16], ['2025-05-02', 1.3], ['2025-08-01', 1.3], ['2025-10-31', 1.3],
  ['2026-01-30', 1.3], ['2026-05-01', 1.47], ['2026-07-24', 1.47], ['2026-10-30', 1.47], ['2026-11-24', 30],
].map(([exDate, amount]) => ({ exDate, amount, kind: 'regular', label: 'Cash', splitAdjusted: null }));

test('cached Cash payments exclude both historical and latest COST specials from scoring', () => {
  const snapshot = { ticker: 'COST', type: cfg.eligibleTypes[0], price: { last: 1066.32 }, dividends: cash };
  const result = scoreDividend(snapshot, cfg, '2026-12-11');
  assert.equal(result.metrics.yield, 5.88 / 1066.32);
  assert.equal(result.metrics.growth5y, 0.1322);
  assert.deepEqual(result.factors[3].details.cuts, []);
  assert.deepEqual(result.factors[0].details.specialsExcluded.map(d => d.amount), [5, 7, 10, 15, 30]);
  assert.equal(result.factors[3].points, 11.2);
  assert.equal(cash.at(-1).kind, 'regular');
});

test('provider inference preserves a sustained raise and an on-time latest raise', () => {
  // Synthetic quarterly series with a large step up like NVDA.
  const rows = [1, 1, 1, 1, 25, 25].map((dividend, i) => ({
    dividend, date: new Date(Date.UTC(2024, i * 3, 1)).toISOString().slice(0, 10),
  }));
  for (const n of [5, 6]) assert.ok(normalizeDividends(rows.slice(0, n)).every(d => d.kind === 'regular'));
  const extra = { date: '2024-11-01', dividend: 25 };
  assert.equal(normalizeDividends([...rows.slice(0, 4), extra]).at(-1).kind, 'special');
});
