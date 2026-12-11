// Required verification scenarios + supporting checks. Run: npm test
// Fixtures use fictional tickers (TST*) so nothing here depends on demo or live data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { scoreDividend } from '../src/scoring/dividend.js';
import { impliedGrowth } from '../src/scoring/longTerm.js';
import { computeRankings, diffRankings, pickPerformance } from '../src/pipeline.js';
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
    dividends: o.dividends ?? [], earnings: o.earnings ?? null, catalysts: o.catalysts ?? [], events: o.events ?? [],
  };
}
const market = () => ({ spy: history({ days: 300, start: 500, endPrice: 560 }), sectorHist: { Technology: history({ days: 300, start: 200, endPrice: 210 }) }, sectorEtf: { Technology: 'XLK' } });
const wl = (...t) => t.map((ticker) => ({ ticker }));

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
  const after = { ...before, TSTX: snap('TSTX', { dividends: cut, dividendsPaid: 0.5e9, events: [{ date: cutDate, type: 'dividend_cut', title: 'Dividend cut 50%' }] }) };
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

test('3. a non-dividend payer can earn the long-term top spot', () => {
  const snaps = {
    TSTG: snap('TSTG', { revGrowth: 0.22, opMargin: 0.3, grossMargin: 0.75, marketCap: 60e9 }), // no dividends
    TSTD: snap('TSTD', { revGrowth: 0.03, opMargin: 0.15, grossMargin: 0.4, marketCap: 30e9, dividends: quarterly(0.8, 25, 0.06), dividendsPaid: 0.5e9 }),
  };
  const r = computeRankings(snaps, market(), scoring, AS_OF, wl('TSTG', 'TSTD'));
  assert.equal(r.long.top.ticker, 'TSTG');
  assert.equal(r.long.top.dividendBonus, 0);
  assert.equal(r.long.top.metrics.paysDividend, false);
  assert.match(r.long.top.dividendNote, /no penalty/);
  assert.ok(r.dividend.nonPayers.some((x) => x.ticker === 'TSTG'));
});

test('4. missing data results in "No qualifying pick"', () => {
  const snaps = {
    TSTM: snap('TSTM', { financials: null, dividends: quarterly(0.8, 10), history: history({ days: 40 }) }),
    TSTN: snap('TSTN', { financials: null, history: history({ days: 40 }) }),
  };
  const r = computeRankings(snaps, market(), scoring, AS_OF, wl('TSTM', 'TSTN'));
  for (const cat of ['short', 'long', 'dividend']) {
    assert.equal(r[cat].top, null, `${cat} should have no top pick`);
    assert.match(r[cat].noPick, /^No qualifying pick/);
  }
  assert.match(r.details.TSTM.dividend.reason, /Missing required data/);
  assert.ok(r.details.TSTM.dividend.flags.some((f) => f.level === 'missing'));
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
  assert.equal(r.long.separate[0].ticker, 'TSTK');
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
  const published = '2026-11-02';
  const series = { history: history({ days: 60, start: 100, endPrice: 110 }), dividends: [{ exDate: '2026-11-20', amount: 1, kind: 'regular' }] };
  const bench = { history: history({ days: 60, start: 500, endPrice: 510 }), dividends: [] };
  const p = pickPerformance({ entryDate: nextTradingDay(published) }, series, bench, AS_OF);
  const entry = series.history.find((x) => x.d >= nextTradingDay(published));
  assert.equal(p.entryDate, entry.d);
  assert.ok(Math.abs(p.totalReturn - ((series.history.at(-1).c + 1) / entry.c - 1)) < 1e-4);
  assert.equal(p.benchmark.from, p.entryDate);
  assert.ok(p.excess > 0);
});

test('reverse DCF returns the growth a price implies', () => {
  const g = impliedGrowth(100e9, 4e9, 0.09, 0.03, 10);
  assert.ok(g > 0 && g < 0.15);
  assert.equal(impliedGrowth(100e9, -1e9, 0.09, 0.03, 10), null);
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

test('a recent late-filing notice keeps a stock out of long-term and dividend picks', () => {
  const ev = [{ date: '2026-12-04', type: 'late_filing', title: 'NT 10-Q: notice of late 10-Q filing' }];
  const snaps = {
    TSTG: snap('TSTG', { revGrowth: 0.22, opMargin: 0.3, grossMargin: 0.75, marketCap: 60e9, events: ev }),
    TSTD: snap('TSTD', { revGrowth: 0.08, opMargin: 0.25, grossMargin: 0.6, marketCap: 30e9 }),
  };
  const r = computeRankings(snaps, market(), scoring, AS_OF, wl('TSTG', 'TSTD'));
  assert.equal(r.long.top.ticker, 'TSTD');
  assert.match(r.details.TSTG.long.reason, /financials under review/);
});

test('market outlook: base rates, FRED parsing and indicator score', async () => {
  const { baseRates, computeOutlook } = await import('../src/market.js');
  const { parseFredCsv } = await import('../src/providers/live.js');
  assert.deepEqual(parseFredCsv('observation_date,VIXCLS\n2026-12-09,18.5\n2026-12-10,.\n'), [{ d: '2026-12-09', v: 18.5 }]);
  const up = history({ days: 600, start: 100, endPrice: 200 });
  const br = baseRates(up, 21);
  assert.ok(br.similar.n > 0 && br.allDays.n >= br.similar.n);
  assert.match(br.condition, /above its 200-day/);
  const day = (i) => addDays(AS_OF, -i);
  const calm = { vix: [{ d: day(1), v: 13 }], curve: [{ d: day(1), v: 1.2 }], hy: [{ d: day(40), v: 3.2 }, { d: day(1), v: 3.0 }] };
  const scared = { vix: [{ d: day(1), v: 35 }], curve: [{ d: day(1), v: -0.8 }], hy: [{ d: day(40), v: 4.5 }, { d: day(1), v: 6.5 }] };
  const down = history({ days: 600, start: 200, endPrice: 120 });
  const good = computeOutlook({ spy: up, macro: calm, snaps: [], cfg: scoring.market, asOf: AS_OF });
  const bad = computeOutlook({ spy: down, macro: scared, snaps: [], cfg: scoring.market, asOf: AS_OF });
  assert.equal(good.label, 'Constructive');
  assert.equal(bad.label, 'Cautious');
  assert.ok(good.factors.find((f) => f.key === 'breadth').available === false); // no snaps → marked unavailable, not guessed
});

test('plain-English market summary and analyst stock analytics', async () => {
  const { computeOutlook } = await import('../src/market.js');
  const { stockAnalytics, rsi } = await import('../src/analytics.js');
  const day = (i) => addDays(AS_OF, -i);
  const bad = computeOutlook({ spy: history({ days: 600, start: 200, endPrice: 120 }), macro: { vix: [{ d: day(1), v: 35 }], curve: [{ d: day(1), v: -0.8 }], hy: [{ d: day(1), v: 6.5 }] }, cfg: scoring.market, asOf: AS_OF });
  assert.match(bad.simple.level, /Weak|Very weak/);
  assert.ok(bad.simple.lines.some((l) => /fearful/.test(l.text)));
  assert.ok(bad.simple.lines.every((l) => !/\p{Extended_Pictographic}/u.test(l.text)), 'no emoji');
  const s = snap('TSTA', { price: 100, dividends: quarterly(0.5, 6, 0.05), dividendsPaid: 0.4e9 });
  const a = stockAnalytics(s, history({ days: 400, start: 500, endPrice: 520 }), scoring);
  assert.ok(a.valuation.pe > 0 && a.valuation.evEbit > 0 && a.valuation.reverseDcf.sensitivity.length === 4);
  assert.ok(a.price.beta != null && a.price.rsi14 >= 0 && a.price.rsi14 <= 100);
  assert.equal(a.fundamentals.at(-1).period, 'TTM');
  assert.ok(a.dividendHistory.length >= 6);
  assert.equal(rsi([{ c: 1 }, { c: 2 }], 1), 100);
});
