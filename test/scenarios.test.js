// Required verification scenarios + supporting checks. Run: npm test
// Fixtures use fictional tickers (TST*) so nothing here depends on demo or live data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { scoreDividend } from '../src/scoring/dividend.js';
import { computeRankings, diffRankings, retainOnFailure } from '../src/pipeline.js';
import { updatePick, migratePick, windowSummary } from '../src/performance.js';
import { normalizeDividends, annualAndTTM } from '../src/providers/live.js';
import { addDays, iso } from '../src/util.js';
import { nextTradingDay, isTradingDay } from '../src/calendar.js';

const scoring = JSON.parse(fs.readFileSync('config/scoring.json', 'utf8'));
const AS_OF = '2026-12-10';

function history({ end = AS_OF, days = 400, start = 100, endPrice = start, vol = 2e6 } = {}) {
  const dates = [];
  for (let d = end; dates.length < days; d = addDays(d, -1)) if (isTradingDay(d)) dates.unshift(d);
  return dates.map((d, i) => {
    const c = start + ((endPrice - start) * i) / (dates.length - 1) + Math.sin(i / 3) * 0.3;
    return { d, c, h: c * 1.01, l: c * 0.99, v: vol };
  });
}
function quarterly(amount, years, growth = 0.06, end = AS_OF) {
  const out = [];
  const y0 = Number(end.slice(0, 4));
  for (let y = y0 - years; y <= y0; y++) for (const m of ['02-10', '05-10', '08-10', '11-10']) {
    const d = `${y}-${m}`;
    if (d > end) continue;
    out.push({ exDate: d, amount: +(amount / (1 + growth) ** (y0 - y)).toFixed(4), kind: 'regular' });
  }
  return out;
}
function snap(t, o = {}) {
  const rev = o.revenue ?? 10e9, g = o.revGrowth ?? 0.05, om = o.opMargin ?? 0.2;
  const annual = [0, 1, 2, 3, 4].map((k) => {
    const r = rev / (1 + g) ** (4 - k);
    return { fy: 2021 + k, revenue: r, grossProfit: r * (o.grossMargin ?? 0.5), operatingIncome: r * om, netIncome: r * om * 0.8, ocf: r * om * 0.95, capex: r * 0.04, dividendsPaid: o.dividendsPaid ?? 0 };
  });
  const L = annual.at(-1);
  const hist = o.history ?? history({ start: o.price ?? 100, endPrice: o.price ?? 100 });
  return {
    ticker: t, name: t, sector: 'Technology', industry: 'Test', type: o.type ?? 'operating', peers: o.peers ?? [],
    asOf: AS_OF, price: { last: hist.at(-1).c, date: hist.at(-1).d, history: hist }, marketCap: o.marketCap ?? 30e9,
    balance: { totalDebt: 2e9, cash: 1e9, equity: 8e9 },
    financials: o.financials === null ? null : { annual, ttm: { revenue: L.revenue, operatingIncome: L.operatingIncome, netIncome: o.netIncome ?? L.netIncome, ocf: o.ocf ?? L.ocf, capex: L.capex, dividendsPaid: o.dividendsPaid ?? 0 }, latestEnd: '2026-09-30' },
    dividends: o.dividends ?? [], earnings: o.earnings ?? null, events: o.events ?? [],
    inputs: inputsFor(hist, o),
  };
}
/** Input metadata as the live provider produces it: status, source, observation date (bar date / period end), fetch time. */
function inputsFor(hist, o = {}) {
  const ok = (observedAt, extra = {}) => ({ status: 'ok', source: 'fixture', observedAt, fetchedAt: `${AS_OF}T22:00:00Z`, note: null, ...extra });
  const finEnd = o.finEnd ?? '2026-09-30';
  const fin = o.financials === null ? { status: 'missing', note: 'not reported' } : ok(finEnd, { basis: 'ttm' });
  const divs = o.dividends ?? [];
  return {
    prices: ok(hist.at(-1).d), dividends: o.dividendStatus ? { ...ok(null), status: o.dividendStatus } : divs.length ? ok(divs.at(-1).exDate) : { ...ok(null), status: 'empty' },
    financials: fin, dividendFinancials: fin, balance: o.financials === null ? { status: 'missing' } : ok(finEnd), marketCap: ok(hist.at(-1).d), catalysts: ok(AS_OF), ...(o.inputs || {}),
  };
}
const market = () => ({ spy: history({ days: 300, start: 500, endPrice: 560 }), sectorHist: { Technology: history({ days: 300, start: 200, endPrice: 210 }) }, sectorEtf: { Technology: 'XLK' } });
const wl = (...t) => t.map((ticker) => ({ ticker }));
const newPick = (category, ticker, published) => migratePick({ v: 2, id: `${category}-${ticker}-${published}`, category, ticker, published, mode: 'demo', entry: { targetDate: nextTradingDay(published), status: 'pending' }, basis: { factor: 1 }, spyBasis: { factor: 1 }, dividends: {}, spyDividends: {}, windows: {} });

// ---------------------------------------------------------------------------------------------
test('1. a falling share price raises dividend yield WITHOUT improving dividend coverage', () => {
  const divs = quarterly(0.75, 12, 0); // flat $3.00 annualized — only the price moves
  const base = snap('TSTA', { price: 100, dividends: divs, dividendsPaid: 0.6e9 });
  const fallen = snap('TSTA', { dividends: divs, dividendsPaid: 0.6e9, history: history({ start: 100, endPrice: 60 }) });
  const a = scoreDividend(base, scoring.dividend, AS_OF), b = scoreDividend(fallen, scoring.dividend, AS_OF);
  const f = (r, k) => r.factors.find((x) => x.key === k);

  assert.ok(f(b, 'yield').value > f(a, 'yield').value * 1.5, 'yield should rise ~67%');
  assert.ok(f(b, 'yield').points > f(a, 'yield').points, 'yield points rise');
  // Coverage is unchanged: same payout ratios, same FCF coverage, same points
  assert.deepEqual(f(b, 'payout').details.earningsPayout, f(a, 'payout').details.earningsPayout);
  assert.deepEqual(f(b, 'payout').details.fcfPayout, f(a, 'payout').details.fcfPayout);
  assert.equal(f(b, 'payout').points, f(a, 'payout').points);
  assert.equal(f(b, 'fcf').details.coverage, f(a, 'fcf').details.coverage);
  assert.equal(f(b, 'fcf').points, f(a, 'fcf').points);
  // The app explains where the yield increase came from
  assert.equal(f(b, 'yield').details.attribution.driver, 'lower share price');
  assert.match(f(b, 'yield').note, /share price fell.*does not improve dividend coverage/);
});

test('1b. yield-change attribution distinguishes a higher dividend, a lower price, or both', () => {
  const raised = snap('TSTR', { price: 100, dividends: quarterly(0.75, 12, 0.25), dividendsPaid: 0.6e9 });
  assert.equal(scoreDividend(raised, scoring.dividend, AS_OF).factors[0].details.attribution.driver, 'higher dividend');
  const both = snap('TSTB', { dividends: quarterly(0.75, 12, 0.25), dividendsPaid: 0.6e9, history: history({ start: 100, endPrice: 70 }) });
  assert.match(scoreDividend(both, scoring.dividend, AS_OF).factors[0].details.attribution.driver, /^both/);
});

test('2. a dividend cut updates the dividend ranking (and shows in "What changed?")', () => {
  const strong = quarterly(0.9, 25, 0.08), steady = quarterly(0.8, 25, 0.05);
  const before = { TSTX: snap('TSTX', { dividends: strong, dividendsPaid: 0.5e9 }), TSTY: snap('TSTY', { dividends: steady, dividendsPaid: 0.55e9 }) };
  const r1 = computeRankings(before, market(), scoring, AS_OF, wl('TSTX', 'TSTY'));
  assert.equal(r1.dividend.top.ticker, 'TSTX');

  const cutDate = '2026-12-08';
  const cut = [...strong, { exDate: cutDate, amount: 0.45, kind: 'regular' }];
  const after = { ...before, TSTX: snap('TSTX', { dividends: cut, dividendsPaid: 0.5e9, events: [{ publishedAt: cutDate, eventDate: cutDate, type: 'dividend_cut', title: 'Dividend cut 50%', verification: 'verified-text', direction: -1 }] }) };
  const r2 = computeRankings(after, market(), scoring, AS_OF, wl('TSTX', 'TSTY'));
  const x = r2.details.TSTX.dividend;
  assert.equal(r2.dividend.top.ticker, 'TSTY', 'cutter loses the top spot');
  assert.ok(x.score < r1.details.TSTX.dividend.score - 15, 'score falls materially');
  assert.equal(x.factors.find((f) => f.key === 'consistency').details.multiplier, scoring.dividend.rules.consistency.cutWithin3y);
  assert.equal(x.factors.find((f) => f.key === 'consistency').details.cuts.at(-1).date, cutDate);
  assert.ok(x.flags.some((f) => /Dividend cut/.test(f.text)));
  // change feed
  const { details: _d1, ...p } = r1; const { details: _d2, ...n } = r2;
  const changes = diffRankings(p, n, after, '2026-12-07');
  assert.ok(changes.some((c) => c.category === 'dividend' && c.kind === 'top_pick' && /TSTX → TSTY/.test(c.title)));
  const ev = changes.find((c) => c.category === 'dividend' && c.ticker === 'TSTX');
  assert.ok(ev.events.some((e) => e.type === 'dividend_cut'));
  assert.ok(ev.drivers.some((d) => d.key === 'consistency' && d.delta < 0));
});

test('4. missing data results in "No qualifying pick"', () => {
  const snaps = {
    TSTM: snap('TSTM', { financials: null, dividends: quarterly(0.8, 10), history: history({ days: 40 }) }),
    TSTN: snap('TSTN', { financials: null, history: history({ days: 40 }) }),
  };
  const r = computeRankings(snaps, market(), scoring, AS_OF, wl('TSTM', 'TSTN'));
  for (const cat of ['dividend']) {
    assert.equal(r[cat].top, null, `${cat} should have no top pick`);
    assert.match(r[cat].noPick, /^No qualifying pick/);
  }
  assert.match(r.details.TSTM.dividend.reason, /Excluded: .*financials missing|Missing required data/);
  assert.ok(r.details.TSTM.dividend.flags.some((f) => f.level === 'missing'));
  assert.ok(r.dividend.counts.excluded === 2 && r.dividend.counts.scanned === 2, 'counts show scanned / excluded');
});

// ---------------------------------------------------------------------------------------------
test('special dividends are excluded from yield and growth', () => {
  const divs = [...quarterly(0.5, 6), { exDate: '2026-12-01', amount: 10, kind: 'special' }];
  const r = scoreDividend(snap('TSTS', { price: 100, dividends: divs, dividendsPaid: 0.4e9 }), scoring.dividend, AS_OF);
  assert.ok(Math.abs(r.factors[0].value - 0.02) < 0.001, 'yield = 4 × $0.50 / $100');
  assert.equal(r.factors[0].details.specialsExcluded.length, 1);
});

test('zero/negative denominators flag the payout ratio as unavailable', () => {
  const r = scoreDividend(snap('TSTL', { dividends: quarterly(0.5, 10), dividendsPaid: 0.4e9, netIncome: -1e8 }), scoring.dividend, AS_OF);
  const p = r.factors.find((f) => f.key === 'payout');
  assert.equal(p.details.earningsPayout, null);
  assert.match(p.details.earningsNote, /negative.*ratio undefined/);
  assert.ok(r.flags.some((f) => /ratio undefined/.test(f.text)));
});

test('banks and REITs are evaluated separately', () => {
  const snaps = { TSTK: snap('TSTK', { type: 'bank', dividends: quarterly(1, 20), dividendsPaid: 1e9 }) };
  const r = computeRankings(snaps, market(), scoring, AS_OF, wl('TSTK'));
  assert.equal(r.dividend.separate[0].ticker, 'TSTK');
});

test('dividend weights are configurable and change the ranking', () => {
  const hiYield = snap('TSTH', { price: 50, dividends: quarterly(0.9, 6, 0), dividendsPaid: 0.85e9 });
  const grower = snap('TSTW', { price: 200, dividends: quarterly(0.6, 25, 0.12), dividendsPaid: 0.3e9 });
  const snaps = { TSTH: hiYield, TSTW: grower };
  const s2 = structuredClone(scoring);
  s2.dividend.weights = { yield: 80, payout: 5, fcf: 5, consistency: 5, growth: 5 };
  s2.dividend.minScore = 0;
  const a = computeRankings(snaps, market(), { ...scoring, dividend: { ...scoring.dividend, minScore: 0 } }, AS_OF, wl('TSTH', 'TSTW'));
  const b = computeRankings(snaps, market(), s2, AS_OF, wl('TSTH', 'TSTW'));
  assert.equal(a.dividend.top.ticker, 'TSTW');
  assert.equal(b.dividend.top.ticker, 'TSTH');
});

test('pick performance includes dividends and compares with the benchmark over matching dates', () => {
  const published = '2025-11-03';
  const series = { history: history({ days: 330, start: 100, endPrice: 110 }), dividends: [{ exDate: '2026-11-20', amount: 1, kind: 'regular' }], dividendStatus: 'ok' };
  const bench = { history: history({ days: 330, start: 500, endPrice: 510 }), dividends: [], dividendStatus: 'ok' };
  const p = updatePick(newPick('dividend', 'TSTP', published), series, bench, AS_OF);
  const entry = series.history.find((x) => x.d === nextTradingDay(published));
  assert.equal(p.entry.status, 'locked');
  assert.equal(p.entry.date, entry.d);
  assert.equal(p.entry.spyDate, entry.d);
  assert.ok(Math.abs(p.sinceEntry.stockReturn - ((series.history.at(-1).c + 1) / entry.c - 1)) < 1e-4);
  assert.equal(p.sinceEntry.start, p.entry.date);
  assert.ok(p.sinceEntry.excess > 0);
  assert.ok(p.windows['1y'].available && p.windows['3y'].pending);
  const sum = windowSummary([p]).dividend;
  assert.deepEqual(sum.map((x) => x.n), [1, 0, 0]);
});

test('live parsers: FMP special-dividend labels and SEC TTM from year-to-date filings', () => {
  const d = normalizeDividends([{ date: '2026-03-01', adjDividend: 0.5, frequency: 'Quarterly' }, { date: '2026-04-01', adjDividend: 3, frequency: 'Special' }]);
  assert.deepEqual(d.map((x) => x.kind), ['regular', 'special']);
  const facts = [
    { start: '2025-01-01', end: '2025-12-31', val: 400, filed: '2026-02-10', form: '10-K', fp: 'FY' },
    { start: '2026-01-01', end: '2026-06-30', val: 220, filed: '2026-08-01', form: '10-Q', fp: 'Q2' },
    { start: '2025-01-01', end: '2025-06-30', val: 190, filed: '2025-08-01', form: '10-Q', fp: 'Q2' },
  ];
  const r = annualAndTTM(facts);
  assert.equal(r.ttm, 430);
  assert.equal(r.annual['2025'], 400);
});

test('free mode: Yahoo chart parser, split handling and inferred specials', async () => {
  const { parseChart, splitAdjust } = await import('../src/providers/yahoo.js');
  const t = (d) => Date.parse(`${d}T14:30:00Z`) / 1000;
  const j = { chart: { result: [{ meta: { gmtoffset: -18000 }, timestamp: [t('2026-12-09'), t('2026-12-10')], indicators: { quote: [{ open: [10, 11], high: [11, 12], low: [9, 10], close: [10.5, 11.5], volume: [100, 200] }] },
    events: { dividends: { a: { date: t('2026-02-10'), amount: 0.5 }, b: { date: t('2026-05-10'), amount: 0.5 }, c: { date: t('2026-06-01'), amount: 5 }, d: { date: t('2026-08-10'), amount: 0.5 }, e: { date: t('2026-11-10'), amount: 0.5 } } } }] } };
  const p = parseChart(j);
  assert.equal(p.history.at(-1).d, '2026-12-10');
  assert.deepEqual(p.dividends.map((d) => d.kind), ['regular', 'regular', 'special', 'regular', 'regular']);
  // unadjusted dividends across a 4:1 split get adjusted; already-adjusted ones are left alone
  const raw = [{ exDate: '2025-01-10', amount: 2 }, { exDate: '2025-04-10', amount: 2 }, { exDate: '2025-07-10', amount: 0.5 }, { exDate: '2025-10-10', amount: 0.5 }];
  assert.deepEqual(splitAdjust(raw, [{ date: '2025-06-01', ratio: 4 }]).map((d) => d.amount), [0.5, 0.5, 0.5, 0.5]);
  const adj = raw.map((d) => ({ ...d, amount: 0.5 }));
  assert.deepEqual(splitAdjust(adj, [{ date: '2025-06-01', ratio: 4 }]).map((d) => d.amount), [0.5, 0.5, 0.5, 0.5]);
});

test('a recent late-filing notice keeps a stock out of dividend picks', () => {
  const ev = [{ publishedAt: '2026-12-04', eventDate: '2026-12-04', type: 'late_filing', title: 'NT 10-Q: notice of late 10-Q filing', verification: 'verified-text', direction: -1 }];
  const snaps = {
    TSTG: snap('TSTG', { dividends: quarterly(0.8, 10), revGrowth: 0.22, opMargin: 0.3, grossMargin: 0.75, marketCap: 60e9, events: ev }),
    TSTD: snap('TSTD', { dividends: quarterly(0.8, 10), revGrowth: 0.08, opMargin: 0.25, grossMargin: 0.6, marketCap: 30e9 }),
  };
  const r = computeRankings(snaps, market(), scoring, AS_OF, wl('TSTG', 'TSTD'));
  assert.equal(r.dividend.top.ticker, 'TSTD');
  assert.match(r.details.TSTG.dividend.reason, /late SEC filing notice/);
  assert.match(r.dividend.table.find((x) => x.ticker === 'TSTG').exclusions.join(' '), /financials under review/);
});

import os from 'node:os';
import path from 'node:path';

test('V1. stale prices exclude a stock from every category', () => {
  const old = history({ end: '2026-11-20', days: 300 });
  const snaps = { TSTF: snap('TSTF', { history: old, dividends: quarterly(0.8, 10), dividendsPaid: 0.5e9 }), TSTO: snap('TSTO', { dividends: quarterly(0.8, 10), dividendsPaid: 0.5e9 }) };
  const r = computeRankings(snaps, market(), scoring, AS_OF, wl('TSTF', 'TSTO'));
  for (const cat of ['dividend']) {
    const row = r[cat].table.find((x) => x.ticker === 'TSTF');
    assert.ok(row.excluded, `${cat}: stale stock excluded`);
    assert.match(row.exclusions.join(' '), /stock prices stale \(last bar 2026-11-20\)/);
    assert.notEqual(r[cat].top?.ticker, 'TSTF');
  }
});

test('V2. stale cash flow hidden by a newer fact: periods are never mixed, and newer facts do not make old financials current', async () => {
  const { alignPeriods } = await import('../src/providers/live.js');
  const f = (ttm, ttmEnd, byEnd) => ({ status: 'ok', ttm, ttmEnd, basis: 'ttm', byEnd });
  const fields = {
    revenue: f(130, '2026-09-30', { '2024-12-31': 100, '2025-12-31': 120 }),
    operatingIncome: f(26, '2026-09-30', { '2024-12-31': 20, '2025-12-31': 24 }),
    netIncome: f(20, '2026-09-30', { '2024-12-31': 15, '2025-12-31': 18 }),
    ocf: f(17, '2025-12-31', { '2024-12-31': 15, '2025-12-31': 17 }), // cash flow stops at FY2025
    capex: f(5, '2026-09-30', { '2024-12-31': 4, '2025-12-31': 5 }),
  };
  const a = alignPeriods(fields, ['revenue', 'operatingIncome', 'netIncome', 'ocf', 'capex']);
  assert.equal(a.basis, 'fiscal-year');
  assert.equal(a.end, '2025-12-31');
  assert.deepEqual(a.values, { revenue: 120, operatingIncome: 24, netIncome: 18, ocf: 17, capex: 5 }, 'every ratio input from FY2025, not TTM revenue with FY cash flow');
  assert.match(a.note, /Fiscal-year fallback/);
  // a fresh price / share count cannot make 2025 financials look current
  const s = snap('TSTC', { dividends: quarterly(0.8, 10), finEnd: '2025-03-31' });
  const r = computeRankings({ TSTC: s }, market(), scoring, AS_OF, wl('TSTC'));
  assert.ok(r.dividend.table[0].excluded);
  assert.match(r.dividend.table[0].exclusions.join(' '), /payout\/coverage financials stale \(period ending 2025-03-31\)/);
});

test('V3. live mode without credentials is a configuration error, not a silent demo fallback', async () => {
  const { configError, refreshDaily } = await import('../src/pipeline.js');
  const saved = { m: process.env.DATA_MODE, u: process.env.SEC_USER_AGENT };
  process.env.DATA_MODE = 'live'; delete process.env.SEC_USER_AGENT;
  try {
    assert.match(configError(), /SEC_USER_AGENT/);
    await assert.rejects(() => refreshDaily({ log: () => {} }), /Live mode is requested/);
  } finally { process.env.DATA_MODE = saved.m ?? ''; if (saved.u) process.env.SEC_USER_AGENT = saved.u; if (!saved.m) delete process.env.DATA_MODE; }
});

async function withFetch(handler, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dr-'));
  const saved = { f: globalThis.fetch, d: process.env.DATA_DIR, k: process.env.FMP_API_KEY };
  process.env.DATA_DIR = dir; delete process.env.FMP_API_KEY;
  globalThis.fetch = async (url) => handler(String(url));
  try { return await fn(); } finally { globalThis.fetch = saved.f; if (saved.d) process.env.DATA_DIR = saved.d; else delete process.env.DATA_DIR; if (saved.k) process.env.FMP_API_KEY = saved.k; }
}
const resp = (status, body, headers = {}) => ({ status, ok: status >= 200 && status < 300, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body, text: async () => JSON.stringify(body) });

test('V4. a rate-limited dividend endpoint is reported as rate_limited and blocks dividend picks — never treated as "no dividend"', async () => {
  const { dividendHistory } = await import('../src/providers/live.js');
  const d = await withFetch(() => resp(429, {}, { 'retry-after': '0.01' }), () => dividendHistory('TSTQ'));
  assert.equal(d.status, 'rate_limited');
  assert.deepEqual(d.dividends, []);
  const s = snap('TSTQ', { dividends: [], dividendStatus: 'rate_limited', dividendsPaid: 0.5e9 });
  const r = computeRankings({ TSTQ: s }, market(), scoring, AS_OF, wl('TSTQ'));
  assert.ok(!r.dividend.nonPayers.some((x) => x.ticker === 'TSTQ'), 'not listed as a non-payer');
  const row = r.dividend.table.find((x) => x.ticker === 'TSTQ');
  assert.match(row.exclusions[0], /rate limited — cannot verify payments/);
  assert.equal(r.dividend.top, null);
});

const YAHOO_NO_DIVS = { chart: { result: [{ timestamp: [], indicators: { quote: [{}] }, events: {} }] } };

test('V5. an empty dividend response (successful answer, no rows) is "no regular dividend"', async () => {
  const { dividendHistory } = await import('../src/providers/live.js');
  const d = await withFetch((u) => (u.includes('yahoo') ? resp(200, YAHOO_NO_DIVS) : resp(200, { data: { dividends: { rows: [] } } })), () => dividendHistory('TSTE'));
  assert.equal(d.status, 'empty');
  const r = computeRankings({ TSTE: snap('TSTE', { dividends: [] }) }, market(), scoring, AS_OF, wl('TSTE'));
  assert.ok(r.dividend.nonPayers.some((x) => x.ticker === 'TSTE'));
});

test('V6. an old pick whose entry falls outside the history window keeps its entry and is flagged, never re-based', () => {
  const legacy = { id: 'dividend-TSTV-2024-03-01', category: 'dividend', ticker: 'TSTV', published: '2024-03-01', entryDate: nextTradingDay('2024-03-01'), entryPrice: 42.5, benchmark: { from: nextTradingDay('2024-03-01'), entry: 480 } };
  const series = { history: history({ days: 300, start: 60, endPrice: 70 }), dividends: [], dividendStatus: 'ok' };
  const bench = { history: history({ days: 300, start: 550, endPrice: 600 }), dividends: [], dividendStatus: 'ok' };
  assert.ok(series.history[0].d > legacy.entryDate, 'fixture: entry is outside the window');
  const p = updatePick(legacy, series, bench, AS_OF);
  assert.equal(p.entry.date, legacy.entryDate);
  assert.equal(p.entry.price, 42.5);
  assert.equal(p.entry.spyPrice, 480);
  assert.equal(p.entry.status, 'unverified');
  assert.match(p.entry.note, /outside the available price history/);
  // a pick whose entry session has not happened yet stays pending
  const pend = updatePick(newPick('dividend', 'TSTV', AS_OF), series, bench, AS_OF);
  assert.equal(pend.entry.status, 'pending');
  assert.equal(pend.entry.price ?? null, null);
});

test('V7. stock/benchmark date mismatch makes a window unavailable instead of comparing different sessions', () => {
  const published = '2025-11-03';
  const series = { history: history({ days: 330, start: 100, endPrice: 110 }), dividends: [], dividendStatus: 'ok' };
  const entry = nextTradingDay(published);
  const wEnd = series.history.find((x) => x.d >= addDays(entry, 365)).d;
  const bench = { history: history({ days: 330, start: 500, endPrice: 510 }).filter((x) => x.d !== wEnd), dividends: [], dividendStatus: 'ok' };
  const p = updatePick(newPick('dividend', 'TSTX', published), series, bench, AS_OF);
  assert.equal(p.windows['1y'].available, false);
  assert.match(p.windows['1y'].reason, /SPY has no bar on/);
  assert.equal(p.sinceEntry.end, p.sinceEntry.end && bench.history.at(-1).d);
});

test('V8. a stock split combined with a dividend: one split-adjusted basis, dividend counted once', () => {
  const published = '2026-10-01';
  const entryD = nextTradingDay(published);
  const pre = history({ days: 80, start: 200, endPrice: 200 }).map((x) => ({ ...x, c: 200 }));
  const exDate = pre.find((x) => x.d > addDays(entryD, 10)).d;
  const bench = { history: history({ days: 80, start: 500, endPrice: 500 }).map((x) => ({ ...x, c: 500 })), dividends: [], dividendStatus: 'ok' };
  const asOf1 = pre.find((x) => x.d > exDate).d;
  let p = updatePick(newPick('dividend', 'TSTS', published), { history: pre.filter((x) => x.d <= asOf1), dividends: [{ exDate, amount: 1, kind: 'regular' }], dividendStatus: 'ok' }, { ...bench, history: bench.history.filter((x) => x.d <= asOf1) }, asOf1);
  assert.equal(p.entry.price, 200);
  // provider re-bases everything after a 2:1 split: old bars halve, the dividend is restated at $0.50
  const post = pre.map((x) => ({ ...x, c: x.d === AS_OF ? 105 : 100 }));
  p = updatePick(p, { history: post, dividends: [{ exDate, amount: 0.5, kind: 'regular' }], dividendStatus: 'ok' }, bench, AS_OF);
  assert.equal(p.entry.price, 200, 'saved entry is never replaced');
  assert.equal(p.basis.factor, 0.5);
  assert.equal(Object.keys(p.dividends).length, 1, 'dividend recorded once');
  assert.ok(Math.abs(p.sinceEntry.stockReturn - ((105 + 0.5) / 100 - 1)) < 1e-6);
});

const ev = (o) => ({ id: o.id || o.title, title: o.title || o.type, sources: [{ label: 'fixture', url: o.url || null }], ...o });

test('V13. a failed input refresh keeps the last good data with its original date, flagged as retained', () => {
  const prev = snap('TSTR');
  const next = { ...snap('TSTR'), price: { history: [] }, inputs: { ...prev.inputs, prices: { status: 'rate_limited', note: 'HTTP 429' } } };
  const r = retainOnFailure(next, prev);
  assert.equal(r.inputs.prices.retained, true);
  assert.equal(r.inputs.prices.observedAt, prev.inputs.prices.observedAt);
  assert.match(r.inputs.prices.note, /Refresh failed \(rate_limited/);
  assert.equal(r.price.history.length, prev.price.history.length);
});

test('V14. demo and live data are isolated on disk', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dr-iso-'));
  const saved = { d: process.env.DATA_DIR, m: process.env.DATA_MODE };
  process.env.DATA_DIR = dir;
  const store = await import('../src/store.js');
  const cfg = store.loadConfig();
  try {
    process.env.DATA_MODE = 'demo';
    const a = store.loadState(cfg); a.picks.push({ id: 'demo-pick' }); store.saveState(a);
    process.env.DATA_MODE = 'live';
    const b = store.loadState(cfg);
    assert.equal(b.picks.length, 0, 'live state does not see demo picks');
    assert.deepEqual(b.watchlist, a.watchlist, 'watchlist settings are shared');
    assert.ok(fs.existsSync(path.join(dir, 'demo', 'state.json')) && fs.existsSync(path.join(dir, 'settings.json')));
  } finally { if (saved.d) process.env.DATA_DIR = saved.d; else delete process.env.DATA_DIR; if (saved.m) process.env.DATA_MODE = saved.m; else delete process.env.DATA_MODE; }
});

test('V15. debt is read from whichever labels a company uses, on one balance-sheet date', async () => {
  const { alignBalance, debtFrom } = await import('../src/providers/live.js');
  const by = (o) => ({ status: 'ok', byEnd: o });
  // Home Depot style: noncurrent + current maturities + commercial paper on the latest quarter; a total only at fiscal year end
  const hd = alignBalance({
    debtTotal: by({ '2026-02-01': 50 }), debtNoncurrent: by({ '2026-02-01': 48, '2026-11-01': 45 }), debtCurrent: by({ '2026-02-01': 2, '2026-11-01': 3 }),
    shortTermDebt: by({ '2026-11-01': 1 }), cash: by({ '2026-02-01': 2, '2026-11-01': 4 }), equity: by({ '2026-02-01': 6, '2026-11-01': 9 }),
  });
  assert.equal(hd.asOf, '2026-11-01');
  assert.equal(hd.totalDebt, 49);
  assert.equal(hd.cash, 4);
  // Caterpillar style: quarterly debt only in company-specific labels -> latest date where all three exist, disclosed
  const cat = alignBalance({ debtNoncurrent: by({ '2025-12-31': 30 }), shortTermDebt: by({ '2025-12-31': 5 }), cash: by({ '2025-12-31': 7, '2026-09-30': 8 }), equity: by({ '2025-12-31': 20, '2026-09-30': 22 }) });
  assert.equal(cat.asOf, '2025-12-31');
  assert.equal(cat.totalDebt, 35);
  assert.match(cat.note, /using the balance sheet of 2025-12-31/);
  // no debt reported at all -> missing, never zero
  assert.equal(alignBalance({ cash: by({ '2026-09-30': 1 }), equity: by({ '2026-09-30': 2 }) }).status, 'missing');
  assert.equal(debtFrom(() => undefined).total, null);
});

test('V16. a blank Nasdaq dividend page (every field N/A) is invalid, not "no dividend"; a real non-payer page is empty', async () => {
  const { dividendHistory, nasdaqBlankDividends } = await import('../src/providers/live.js');
  const blank = { data: { dividendHeaderValues: [{ label: 'Ex-Dividend Date', value: 'N/A' }, { label: 'P/E Ratio', value: 'N/A' }], dividends: { rows: null } } };
  const nonPayer = { data: { dividendHeaderValues: [{ label: 'Ex-Dividend Date', value: 'N/A' }, { label: 'P/E Ratio', value: '48.20' }], dividends: { rows: null } } };
  assert.equal(nasdaqBlankDividends(blank), true);
  assert.equal(nasdaqBlankDividends(nonPayer), false);
  const a = await withFetch((u) => (u.includes('yahoo') ? resp(200, YAHOO_NO_DIVS) : resp(200, blank)), () => dividendHistory('TSTB'));
  assert.equal(a.status, 'invalid');
  const b = await withFetch((u) => (u.includes('yahoo') ? resp(200, YAHOO_NO_DIVS) : resp(200, nonPayer)), () => dividendHistory('TSTN'));
  assert.equal(b.status, 'empty');
});

test('V17. when dividend providers fail, dividends declared in the company\'s filings verify payment, with Q4 derived from the 10-K', async () => {
  const { secQuarterlyDps } = await import('../src/providers/live.js');
  const f = (start, end, val, form) => ({ start, end, val, form, filed: addDays(end, 30) });
  const cf = { facts: { 'us-gaap': { CommonStockDividendsPerShareDeclared: { units: { 'USD/shares': [
    f('2025-01-01', '2025-03-31', 0.5, '10-Q'), f('2025-04-01', '2025-06-30', 0.5, '10-Q'), f('2025-07-01', '2025-09-30', 0.5, '10-Q'),
    f('2025-01-01', '2025-12-31', 2.05, '10-K'), f('2026-01-01', '2026-03-31', 0.53, '10-Q'), f('2026-04-01', '2026-06-30', 0.53, '10-Q'), f('2026-07-01', '2026-09-30', 0.53, '10-Q'),
  ] } } } } };
  const q = secQuarterlyDps(cf, AS_OF);
  assert.deepEqual(q.map((x) => [x.end, x.dps]), [['2025-09-30', 0.5], ['2025-12-31', 0.55], ['2026-03-31', 0.53], ['2026-06-30', 0.53], ['2026-09-30', 0.53]]);
  // such rows verify the dividend for eligibility but never enter the track record
  const s = snap('TSTD', { dividends: q.map((x) => ({ exDate: x.end, amount: x.dps, kind: 'regular', approxDate: true })), dividendsPaid: 0.5e9 });
  const r = computeRankings({ TSTD: s }, market(), scoring, AS_OF, wl('TSTD'));
  assert.ok(!r.dividend.table[0].excluded);
  assert.ok(r.details.TSTD.dividend.flags.some((x) => /verified from the company's filings/.test(x.text)));
  const pk = updatePick(newPick('dividend', 'TSTD', '2026-11-02'), { history: history({ days: 60 }), dividends: [{ exDate: '2026-11-20', amount: 0.53, kind: 'regular', approxDate: true }], dividendStatus: 'ok' }, { history: history({ days: 330, start: 500 }), dividends: [], dividendStatus: 'ok' }, AS_OF);
  assert.equal(Object.keys(pk.dividends).length, 0);
});

test('V18. filing dividends with bunched declarations (two in one quarter, none in the next) are not used', async () => {
  const { filingDividendsUsable } = await import('../src/providers/live.js');
  const reg = [['2025-12-31', 0.51], ['2026-03-31', 0.53], ['2026-06-30', 0.53], ['2026-09-30', 0.53]].map(([end, dps]) => ({ end, dps }));
  assert.equal(filingDividendsUsable(reg, AS_OF).ok, true);
  const bunched = [['2025-12-31', 1.41], ['2026-03-31', 1.41], ['2026-06-30', 3.14]].map(([end, dps]) => ({ end, dps }));
  assert.equal(filingDividendsUsable(bunched, AS_OF).ok, false);
  assert.match(filingDividendsUsable([...bunched, { end: '2026-09-30', dps: 0.0001 }], AS_OF).reason, /irregular/);
});

test('V19. a non-payer is confirmed from filings when providers are blank, but never when filings show dividends', async () => {
  const { filingsShowNoDividend } = await import('../src/providers/live.js');
  const ok = { status: 'ok', byEnd: { '2026-09-30': 100 } };
  assert.equal(filingsShowNoDividend({ quarterlyDps: [], dpsHistory: [], fields: { revenue: ok, dividendsPaid: { status: 'missing' } } }, AS_OF), true);
  assert.equal(filingsShowNoDividend({ quarterlyDps: [], dpsHistory: [], fields: { revenue: ok, dividendsPaid: { status: 'ok', byEnd: { '2026-06-30': 5e8 } } } }, AS_OF), false);
  assert.equal(filingsShowNoDividend({ quarterlyDps: [{ end: '2026-09-30', dps: 0.5 }], dpsHistory: [], fields: { revenue: ok } }, AS_OF), false);
  assert.equal(filingsShowNoDividend({ quarterlyDps: [], dpsHistory: [], fields: { revenue: { status: 'missing' } } }, AS_OF), false);
});

test('V20. when FMP and Nasdaq fail, Yahoo dividend events are used and labeled', async () => {
  const { dividendHistory } = await import('../src/providers/live.js');
  const ychart = { chart: { result: [{ timestamp: [], indicators: { quote: [{}] }, events: { dividends: { a: { date: 1735689600, amount: 1.41 }, b: { date: 1743465600, amount: 1.41 } } } }] } };
  const d = await withFetch((u) => (u.includes('yahoo') ? resp(200, ychart) : resp(429, {})), () => dividendHistory('TSTY'));
  assert.equal(d.status, 'ok'); assert.equal(d.source, 'yahoo'); assert.equal(d.dividends.length, 2); assert.match(d.note, /Yahoo/);
});
import { withCapex, mergeCompanyFacts } from '../src/providers/live.js';
test('core figures stand when capex is not reported; capex stays unknown, never zero', () => {
  const core = { status: 'ok', end: '2026-09-30', values: { revenue: 100, operatingIncome: 20, netIncome: 15, ocf: 25 } };
  const none = withCapex(core, { status: 'missing' });
  assert.equal(none.status, 'ok'); assert.equal(none.values.capex, null); assert.match(none.note, /not computed/);
  const some = withCapex(core, { status: 'ok', ttmEnd: '2026-09-30', ttm: 7 });
  assert.equal(some.values.capex, 7);
});
test('a reorganized registrant keeps its own facts and gains the predecessor\'s earlier periods', () => {
  const cur = { entityName: 'New', facts: { 'us-gaap': { Revenues: { units: { USD: [{ start: '2026-01-01', end: '2026-09-30', val: 3, form: '10-Q' }] } } } } };
  const old = { entityName: 'Old', facts: { 'us-gaap': { Revenues: { units: { USD: [{ start: '2025-01-01', end: '2025-12-31', val: 4, form: '10-K' }, { start: '2026-01-01', end: '2026-09-30', val: 99, form: '10-Q' }] } } } } };
  const m = mergeCompanyFacts(cur, old).facts['us-gaap'].Revenues.units.USD;
  assert.equal(m.length, 2); assert.equal(m.find((x) => x.end === '2026-09-30').val, 3);
});

test('FMP identifies adjusted amounts and raw fallback rows separately', () => {
  const rows = normalizeDividends([
    { date: '2020-01-01', adjDividend: 0.25, dividend: 1 },
    { date: '2020-04-01', dividend: 0.25 },
  ]);
  assert.deepEqual(rows.map(r => [r.amount, r.splitAdjusted]), [[0.25, true], [0.25, false]]);
});

test('split transformations identify adjusted rows without changing later source amounts', async () => {
  const { splitAdjust } = await import('../src/providers/yahoo.js');
  const { mergeDividendHistory } = await import('../src/providers/live.js');
  const rows = splitAdjust([{ exDate: '2020-01-01', amount: 2 }, { exDate: '2021-01-01', amount: 1 }], [{ date: '2020-06-01', ratio: 2 }]);
  assert.deepEqual(rows.map(d => d.splitAdjusted), [true, null]);
  const history = mergeDividendHistory([{ exDate: '2021-01-01', kind: 'regular', amount: 1 }], [{ end: '2019-12-31', dps: 2 }, { end: '2021-12-31', dps: 2 }]);
  assert.ok(history[0].synthetic && history[0].splitAdjusted);
});

test('growth metadata never assumes that mixed or legacy histories are adjusted', () => {
  const dividends = quarterly(0.8, 10);
  for (const flag of [null, true, false, 'mixed']) {
    const rows = dividends.map((row, i) => ({ ...row, splitAdjusted: flag === 'mixed' ? i % 2 === 0 : flag }));
    const result = scoreDividend(snap('TSTX', { dividends: rows }), scoring.dividend, AS_OF);
    const growth = result.factors.find(f => f.key === 'growth');
    assert.equal(growth.details.splitAdjusted, flag === 'mixed' ? null : flag);
    if (flag !== true) assert.doesNotMatch(growth.details.basis + growth.rule, /split-adjusted/);
  }
});
