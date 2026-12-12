import test from 'node:test';
import assert from 'node:assert/strict';
import { caseInputs } from '../src/valuation-inputs.js';
import { verifyRows, verifyScreen } from '../src/valuation-verification.js';

// Synthetic SEC-style fragments only. A matching number in an adjacent column
// or unrelated row must not verify a source.
test('verification checks label, comparative column and outflow direction', () => {
  const rows = '<tr><td>Capital expenditures</td><td>(<b>1,235</b>)</td><td>(2)</td><td>(3)</td></tr>';
  const s = { key: '2025.capex', value: 1235 };
  assert.deepEqual(verifyRows(rows,[s]), []);
  assert.deepEqual(verifyRows(rows,[{...s,value:2}]), [s.key]);
  assert.deepEqual(verifyRows(rows.replace('Capital expenditures','Other'),[s]), [s.key]);
  assert.deepEqual(verifyRows(rows.replace('(','').replace(')',''),[s]), [s.key]);
});

test('only a reported dash verifies zero current maturities, missing table fails', () => {
  const s = {key:'bridge.currentDebt',value:0};
  assert.deepEqual(verifyRows('<tr>Current maturities of long-term debt &#8212; 8</tr>',[s]), []);
  assert.deepEqual(verifyRows('',[s]),[s.key]);
});


test('stale prices and sector exclusions cannot validate a reviewed screen', () => {
  const m = caseInputs();
  // Synthetic screen structure using the reviewed case values.
  const ranking = { top: { ticker: m.ticker, type:'operating', rank:1 }, asOf:m.asOf, generatedAt:m.snapshot.builtAt };
  const stock = { price:{ last:m.price,date:m.priceDate }, sources:[{label:m.priceSource,fetchedAt:m.priceFetchedAt}],
    dividends:[{kind:'regular',amount:1,exDate:'2026-01-01'}] };
  assert.equal(verifyScreen(m, ranking, stock),true);
  assert.equal(verifyScreen(m, ranking, null),false);
  assert.equal(verifyScreen(m, ranking, {...stock,dividends:[]}),false);
  ranking.top.type = 'bank';
  assert.equal(verifyScreen(m, ranking, stock),false);
  ranking.top.type = 'operating';
  stock.price.date = '2026-12-10';
  assert.equal(verifyScreen(m, ranking, stock),false);
});
