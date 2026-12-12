// Valuation workspace: model arithmetic, reverse DCF, verification against filing text, earnings-quality derivation,
// walk-away price, and look-ahead protection. Fictional fixtures only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runDcf, reverseDcf, sensitivities, waccFrom } from '../src/valuation/model.js';
import { verifyValue, htmlToText } from '../src/valuation/verify.js';
import { buildDataset, owcAt, factsOf } from '../src/valuation/dataset.js';
import { earningsQuality } from '../src/valuation/earningsQuality.js';
import { walkAway, pvRamp } from '../src/valuation/acquisition.js';

const base = { valuationDate: '2026-12-11', baseEnd: '2026-09-27', revenue: 80e9, owc: 0.5e9, cash: 6e9, debt: 20e9, otherClaims: 3e9, shares: 231e6, price: 600 };
const a = { revenueGrowth: 0.05, ebitMargin: 0.11, taxRate: 0.15, daPct: 0.022, capexPct: 0.024, owcPct: 0.006, wacc: 0.075, terminalGrowth: 0.025 };

test('DCF: UFCF = EBIT × (1 − t) + D&A − capex − ΔOWC, terminal value and equity bridge', () => {
  const r = runDcf(base, a);
  const y1 = r.years[0];
  assert.ok(Math.abs(y1.revenue - 84e9) < 1);
  assert.ok(Math.abs(y1.ufcf - (84e9 * 0.11 * 0.85 + 84e9 * 0.022 - 84e9 * 0.024 - (84e9 * 0.006 - 0.5e9))) < 1);
  assert.ok(Math.abs(y1.tau - (new Date('2027-09-27') - new Date('2026-12-11')) / 864e5 / 365.25) < 1e-9);
  const tv = r.years[4].ufcf * 1.025 / (0.075 - 0.025);
  assert.ok(Math.abs(r.tv - tv) < 1);
  assert.ok(Math.abs(r.equity - (r.ev + 6e9 - 20e9 - 3e9)) < 1);
  assert.ok(Math.abs(r.perShare - r.equity / 231e6) < 1e-9);
  assert.ok(r.tvShare > 0 && r.tvShare < 1);
});

test('DCF refuses a discount rate at or below terminal growth', () => {
  assert.match(runDcf(base, { ...a, wacc: 0.025 }).error, /must exceed terminal growth/);
});

test('reverse DCF: the solved growth reproduces the price within one cent; no solution is explained', () => {
  const r = reverseDcf(base, a);
  assert.equal(r.solved, true);
  assert.ok(r.check.withinOneCent);
  assert.ok(Math.abs(runDcf(base, { ...a, revenueGrowth: r.growth }).perShare - 600) < 0.01);
  const none = reverseDcf({ ...base, price: 1 }, a);
  assert.equal(none.solved, false);
  assert.match(none.reason, /above the price/);
});

test('sensitivities are sorted by swing and WACC components combine as expected', () => {
  const s = sensitivities(base, a);
  for (let i = 1; i < s.length; i++) assert.ok(s[i - 1].swing >= s[i].swing);
  const w = waccFrom({ riskFree: 0.04, beta: 1, erp: 0.05, preTaxCostOfDebt: 0.05, taxRate: 0.2, marketCap: 80, debt: 20 });
  assert.ok(Math.abs(w.wacc - (0.8 * 0.09 + 0.2 * 0.04)) < 1e-12);
});

test('verification finds the number next to its line label and names the statement', () => {
  const html = '<p>CONSOLIDATED STATEMENTS OF EARNINGS</p><p>(in millions)</p><table><tr><td>Net sales</td><td>$</td><td>75,048</td></tr><tr><td>Cost of sales</td><td>(65,000)</td></tr></table><p>Kratos style (in millions)</p><table><tr><td>Revenues</td><td>1,136.4</td></tr></table>';
  const t = htmlToText(html);
  const v = verifyValue(t, 75048e6, ['net sales']);
  assert.equal(v.status, 'verified'); assert.equal(v.reportedScale, 'millions'); assert.equal(v.section, 'Consolidated statement of earnings');
  assert.equal(verifyValue(t, 1136.4e6, ['revenue']).status, 'verified');
  assert.equal(verifyValue(t, 12345e6, ['net sales']).status, 'not-found');
  assert.equal(verifyValue(t, 65000e6, ['net sales']).status, 'verified'); // label within the window → still flagged by section, fine
});

// minimal company-facts fixture: two fiscal years + YTD, filed on known dates
const F = (start, end, val, form, fp, filed, accn = `acc-${filed}`) => ({ start, end, val, form, fp, fy: Number(end.slice(0, 4)), filed, accn });
const cf = { facts: { 'us-gaap': {
  Revenues: { units: { USD: [F('2023-01-01', '2023-12-31', 100, '10-K', 'FY', '2024-02-01'), F('2024-01-01', '2024-12-31', 110, '10-K', 'FY', '2025-02-01'), F('2025-01-01', '2025-12-31', 121, '10-K', 'FY', '2026-02-01'), F('2026-01-01', '2026-09-30', 95, '10-Q', 'Q3', '2026-10-25'), F('2025-01-01', '2025-09-30', 88, '10-Q', 'Q3', '2026-10-25'), F('2026-01-01', '2026-12-31', 130, '10-K', 'FY', '2027-02-01')] } },
  NetIncomeLoss: { units: { USD: [F('2025-01-01', '2025-03-31', 10, '10-Q', 'Q1', '2025-04-25'), F('2026-01-01', '2026-03-31', 12, '10-Q', 'Q1', '2026-04-25'), F('2025-04-01', '2025-06-30', 10, '10-Q', 'Q2', '2025-07-25'), F('2026-04-01', '2026-06-30', 9, '10-Q', 'Q2', '2026-07-25')] } },
  NetCashProvidedByUsedInOperatingActivities: { units: { USD: [F('2025-01-01', '2025-03-31', 15, '10-Q', 'Q1', '2025-04-25'), F('2025-01-01', '2025-06-30', 30, '10-Q', 'Q2', '2025-07-25'), F('2026-01-01', '2026-03-31', 5, '10-Q', 'Q1', '2026-04-25'), F('2026-01-01', '2026-06-30', 35, '10-Q', 'Q2', '2026-07-25')] } },
  IncreaseDecreaseInContractWithCustomerAsset: { units: { USD: [F('2025-01-01', '2025-03-31', 1, '10-Q', 'Q1', '2025-04-25'), F('2025-01-01', '2025-06-30', 2, '10-Q', 'Q2', '2025-07-25'), F('2026-01-01', '2026-03-31', 9, '10-Q', 'Q1', '2026-04-25'), F('2026-01-01', '2026-06-30', 2, '10-Q', 'Q2', '2026-07-25')] } },
} } };

test('look-ahead: facts filed after the valuation date are never used', () => {
  assert.equal(factsOf(cf, 'Revenues', '2026-12-11').some((f) => f.filed > '2026-12-11'), false);
  const ds = buildDataset(cf, null, { cik: '1', company: 'Test Co', ticker: 'TST', asOf: '2026-12-11' });
  assert.deepEqual(ds.calendar.fyEnds, ['2023-12-31', '2024-12-31', '2025-12-31']);
  assert.equal(ds.ttm.parts.revenue.value, 121 + 95 - 88); // FY2025 + YTD 2026 − YTD 2025
});

test('earnings quality: standalone quarters derived from year-to-date cash flow; profit up / cash down is flagged', () => {
  const eq = earningsQuality(cf, {}, {}, { asOf: '2026-12-11' });
  const q2 = eq.quarters.find((x) => x.label === 'Q2 FY2026');
  assert.equal(q2.ocf, 35 - 5); assert.equal(q2.ocfBasis.derived, true);
  const q1 = eq.comparisons.find((x) => x.label === 'Q1 FY2026');
  assert.equal(q1.flag, true); assert.equal(q1.dNi, 2); assert.equal(q1.dOcf, -10);
  assert.equal(q1.driverDeltas[0].key, 'chgContractAssets'); // contract assets absorbed 8 more than a year earlier
  assert.equal(q1.classification, 'timing'); // contract assets returned cash the next quarter (+7)
});

test('walk-away price: half the synergies lowers the ceiling; integration costs are not halved', () => {
  const t = { revenue: 1000e6, sharesOut: 60e6, price: 90, marketCap: 5400e6 };
  const buyer = { wacc: 0.075, terminalGrowth: 0.025, taxRate: 0.15 };
  const cfgA = { runRateSynergyPctOfTargetRevenue: 0.03, integrationCostMultiple: 1, buyerRetainedShare: 0.5 };
  const full = walkAway(t, buyer, cfgA), half = walkAway(t, buyer, cfgA, 0.5);
  assert.ok(half.ceilingPerShare < full.ceilingPerShare && half.ceilingPerShare > 90);
  assert.equal(half.pvIntegration, full.pvIntegration);
  assert.ok(Math.abs(full.pvSynergies - pvRamp(30e6 * 0.85, [0.25, 0.75, 1], 0.075, 0.025)) < 1e-6);
  assert.ok(Math.abs(full.ceilingEquity - (5400e6 + (full.pvSynergies - full.pvIntegration) * 0.5)) < 1e-3);
});

import { needsReload, themeCompanyEntries } from '../src/pipeline.js';
test('theme companies are reloaded when a stored snapshot has no financials or is from another session', () => {
  assert.equal(needsReload(undefined, '2026-12-11'), true);
  assert.equal(needsReload({ asOf: '2026-12-11', financials: null, dataErrors: ['FMP 402'] }, '2026-12-11'), true);
  assert.equal(needsReload({ asOf: '2026-12-10', financials: { annual: [] } }, '2026-12-11'), true);
  assert.equal(needsReload({ asOf: '2026-12-11', financials: { annual: [] } }, '2026-12-11'), false);
  const e = themeCompanyEntries({ themes: { themes: [{ name: 'A', companies: [{ ticker: 'VRT', name: 'Vertiv' }] }], candidates: [{ name: 'B', companies: [{ ticker: 'VRT' }, { ticker: 'X' }] }] } });
  assert.deepEqual(e.map((x) => x.ticker), ['VRT', 'X']);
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
