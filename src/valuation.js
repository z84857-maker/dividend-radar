import { caseInputs } from './valuation-inputs.js';
import { earningsQuality } from './earnings-quality.js';
export { coverage } from './valuation-inputs.js';

// Decimal rates. Last three entries are minimum, maximum and sensitivity step.
const parameters = {
  growth: ['Revenue growth', -.3, .5, .02],
  margin: ['Operating margin', -.5, 1, .01],
  taxRate: ['Tax rate', 0, 1, .02],
  daRate: ['D&A / revenue', 0, 1, .005],
  capexRate: ['Capex / revenue', 0, 1, .005],
  owcRate: ['Operating working capital / revenue', -1, 1, .01],
  wacc: ['WACC', .001, .5, .01],
  terminalGrowth: ['Perpetual growth', -.2, .2, .005],
};

// Subtracting a percentage-point shock can leave a rounding residual at equality.
const validSpread = (wacc, growth) => wacc - growth > 1e-12;

function assumptionsFor(rows, overrides) {
  const assumptions = {}, assumptionBasis = {};
  const historicalGrowth = Math.sqrt(rows[2].revenue / rows[0].revenue) - 1;
  function add(key, basis, values, defaultValue) {
    const [label, min, max] = parameters[key];
    const history = {};
    values.forEach((n, i) => { if (n != null) history[rows[i].year] = n; });
    assumptions[key] = defaultValue ?? values.reduce((s,n) => s+n, 0) / values.length;
    assumptionBasis[key] = { label, basis, history, min, max };
  }
  add('growth', 'FY2023–25 sales CAGR (two intervals)', rows.map((r,i) => i ? r.revenue/rows[i-1].revenue-1 : null), historicalGrowth);
  for (const [key, field] of Object.entries({ margin:'ebit', daRate:'da', capexRate:'capex', owcRate:'owc' })) {
    add(key, 'Mean of three fiscal year ratios to revenue', rows.map(r => r[field] / r.revenue));
  }
  add('taxRate', 'Mean effective tax rate (tax expense / pretax income)', rows.map(r => r.tax / r.pretax));
  add('wacc', 'Analyst assumption of 9% nominal USD discount rate', [], .09);
  add('terminalGrowth', 'Analyst assumption of 2.5% nominal long-run growth', [], .025);
  for (const [key, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(parameters, key)) throw new RangeError('Unknown assumption');
    const [label, min, max] = parameters[key];
    if (!Number.isFinite(value) || value < min || value > max)
      throw new RangeError(label + ' must be between ' + min * 100 + '% and ' + max * 100 + '%.');
    assumptions[key] = value;
  }
  if (!validSpread(assumptions.wacc, assumptions.terminalGrowth)) throw new RangeError('WACC must exceed perpetual growth.');
  return { assumptions, assumptionBasis, historicalGrowth };
}

function dcf(inputs, a) {
  const { historicals, asOf, price, bridge } = inputs;
  let { revenue, owc } = historicals.at(-1);
  const forecast = [];
  for (let i = 1; i <= 5; i++) {
    revenue *= 1 + a.growth;
    const ebit = revenue * a.margin, da = revenue * a.daRate, capex = revenue * a.capexRate;
    const deltaOwc = revenue * a.owcRate - owc;
    owc = revenue * a.owcRate;
    const ufcf = ebit * (1 - a.taxRate) + da - capex - deltaOwc;
    const pv = ufcf / (1 + a.wacc) ** i;
    forecast.push({ year: Number(asOf.slice(0,4)) + i, revenue, ebit, da, capex, owc, deltaOwc, ufcf, pv });
  }
  const terminalValue = forecast.at(-1).ufcf * (1 + a.terminalGrowth) / (a.wacc - a.terminalGrowth);
  const pvTerminal = terminalValue / (1 + a.wacc) ** 5;
  const enterpriseValue = forecast.reduce((s,r) => s + r.pv, pvTerminal);
  const equityValue = enterpriseValue + bridge.cash - bridge.debt - bridge.otherClaims;
  const valuePerShare = equityValue / bridge.shares;
  return { forecast, terminalValue, pvTerminal, enterpriseValue, equityValue, valuePerShare,
    upside: valuePerShare / price - 1, terminalShare: enterpriseValue ? pvTerminal / enterpriseValue : null };
}

// Scan for brackets before bisecting. High working-capital needs can produce
// non-monotone prices, so do not assume that growth always increases value.
function reverseDcf(inputs, a) {
  const [, min, max] = parameters.growth;
  const value = growth => dcf(inputs, { ...a, growth }).valuePerShare;
  const solution = (growth, price) => ({ min, max, solved: true, growth, price, error: price - inputs.price, message: null });
  let lo = min, left = value(lo);
  if (left === inputs.price) return solution(lo,left);
  for (let i = 1; i <= 160; i++) {
    let hi = min + (max-min) * i / 160;
    const right = value(hi);
    if (right === inputs.price) return solution(hi,right);
    if ((left < inputs.price) !== (right < inputs.price)) {
      for (let j = 0; j < 60; j++) {
        const mid = (lo + hi) / 2, price = value(mid);
        if (Math.abs(price - inputs.price) < 1e-8) return solution(mid,price);
        if ((left < inputs.price) === (price < inputs.price)) lo = mid;
        else hi = mid;
      }
      break;
    }
    lo = hi;
    left = right;
  }
  return { min, max, solved: false, growth: null, price: null, error: null,
    message: 'No matching price verified from −30% to +50% growth with the other assumptions held fixed.' };
}

function sensitivityFor(inputs, a) {
  return Object.entries(parameters).map(([key, [label,min,max,step]]) => {
    const base = a[key];
    let low = Math.max(min, base-step), high = Math.min(max, base+step);
    if (key === 'wacc' && !validSpread(low, a.terminalGrowth)) low = (base + a.terminalGrowth)/2;
    if (key === 'terminalGrowth' && !validSpread(a.wacc, high)) high = (base + a.wacc)/2;
    const lowValue = dcf(inputs, { ...a, [key]: low }).valuePerShare;
    const highValue = dcf(inputs, { ...a, [key]: high }).valuePerShare;
    return { key, label, base, low, high, lowValue, highValue, swing: Math.abs(highValue-lowValue) };
  }).sort((a,b) => b.swing-a.swing);
}

export function valuation(overrides = {}) {
  const inputs = caseInputs();
  const basis = assumptionsFor(inputs.historicals, overrides);
  const a = basis.assumptions;
  const sensitivity = sensitivityFor(inputs, a);
  return { ...inputs, ...basis, ...dcf(inputs, a), reverse: reverseDcf(inputs, a),
    sensitivity, mostInfluential: sensitivity[0].key, earningsQuality: earningsQuality(inputs.asOf) };
}
