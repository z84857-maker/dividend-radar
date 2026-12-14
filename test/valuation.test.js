import { test } from 'node:test';
import assert from 'node:assert/strict';
import { valuation, coverage } from '../src/valuation.js';

test('first eligible ranked operating company has dated, independently sourced inputs', () => {
  const m = valuation();
  assert.equal(coverage.selected,'LMT');
  assert.equal(m.rank,1);
  assert.equal(m.price,610.34);
  assert.equal(m.priceDate,m.rankingDate);
  assert.deepEqual(m.historicals.map(x => x.owc),[2310,589,-926]);
  assert.equal(m.bridge.debt,20498);
  assert.equal(m.bridge.shares,231.00464);
  assert.equal(m.peers.length,3);
  assert.ok(m.sources.every(s => s.filed <= m.asOf && s.period <= m.asOf && s.url.startsWith('https://') && Number.isFinite(s.value)));
  assert.equal(m.peers.find(p=>p.ticker==='LHX').growth,Math.sqrt(21865/19419)-1);
});

test('working capital increase consumes cash, discounting starts at year one and pension reduces equity', () => {
  const m=valuation({growth:0,margin:.1,taxRate:.2,daRate:.02,capexRate:.02,owcRate:0,wacc:.1,terminalGrowth:0});
  assert.equal(m.forecast.length,5);
  const first=m.forecast[0];
  assert.equal(first.deltaOwc,926);
  assert.ok(Math.abs(first.ufcf-5077.84)<1e-8);
  assert.ok(Math.abs(first.pv-5077.84/1.1)<1e-8);
  assert.ok(Math.abs(m.enterpriseValue-(60038.4-926/1.1))<1e-8);
  assert.equal(m.equityValue,m.enterpriseValue+5960-20498-3938);
});

test('reverse solution reprices the original close holding other inputs fixed',()=>{
  for (const overrides of [{},{margin:.12,wacc:.08}]) {
    const m=valuation(overrides);
    assert.ok(m.reverse.solved);
    assert.ok(Math.abs(valuation({...overrides,growth:m.reverse.growth}).valuePerShare-610.34)<.01);
    assert.equal(m.mostInfluential,m.sensitivity[0].key);
    assert.equal(m.sensitivity.length,8);
    assert.ok(m.sensitivity.every((s,i,a)=>s.low<s.high && (!i||s.swing<=a[i-1].swing)));
  }
  assert.equal(valuation({margin:0,daRate:0,owcRate:0}).reverse.growth,null);
});

test('reject bad discounts, unknown or missing assumptions rather than coercing to zero',()=>{
  for(const invalid of [{wacc:.025},{terminalGrowth:.1},{growth:NaN},{margin:null},{evil:1},{growth:-1}])
    assert.throws(()=>valuation(invalid),RangeError);
});

test('sensitivity bounds avoid a floating point near-zero terminal spread', () => {
  const model=valuation({wacc:.07,terminalGrowth:.06});
  const rate=model.sensitivity.find(s=>s.key==='wacc');
  assert.ok(Math.abs(rate.low-.065)<1e-12);
  const other=valuation({wacc:.07,terminalGrowth:.065}).sensitivity.find(s=>s.key==='terminalGrowth');
  assert.ok(Math.abs(other.high-.0675)<1e-12);
  assert.throws(()=>valuation({wacc:.07, terminalGrowth:.06999999999999999}),RangeError);
});
