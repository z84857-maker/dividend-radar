// Acquisition pitch: target comparison on one price date, strategic fit with cited evidence, and the walk-away price.
// Walk-away equity value = standalone equity value + PV(after-tax synergies) − PV(after-tax integration costs)
//                          − value retained for the buyer (a share of the net synergy value). Pure.

/** PV of a three-year phase-in then perpetuity at growth g, discounted at r (end-of-year), for a run-rate amount. */
export function pvRamp(runRate, phase, r, g) {
  let pv = 0, last = 0;
  phase.forEach((p, i) => { last = runRate * p; pv += last / (1 + r) ** (i + 1); });
  const n = phase.length;
  pv += (last * (1 + g) / (r - g)) / (1 + r) ** n;
  return pv;
}
export function pvSchedule(amount, split, r) { return split.reduce((a, p, i) => a + amount * p / (1 + r) ** (i + 1), 0); }

/**
 * t: { revenue, sharesOut, price, marketCap }, buyer: { wacc, terminalGrowth, taxRate }, a: config.acquisition.
 * synergyScale: 1 = full projected synergies, 0.5 = half.
 */
export function walkAway(t, buyer, a, synergyScale = 1) {
  const runRatePreTax = a.runRateSynergyPctOfTargetRevenue * t.revenue * synergyScale;
  const afterTax = runRatePreTax * (1 - buyer.taxRate);
  const pvSyn = pvRamp(afterTax, [0.25, 0.75, 1], buyer.wacc, buyer.terminalGrowth);
  // integration costs are sized on full projected synergies (they are spent whether or not synergies arrive)
  const integPreTax = a.integrationCostMultiple * a.runRateSynergyPctOfTargetRevenue * t.revenue;
  const pvInteg = pvSchedule(integPreTax * (1 - buyer.taxRate), [0.6, 0.4], buyer.wacc);
  const net = pvSyn - pvInteg;
  const retained = Math.max(0, net) * a.buyerRetainedShare;
  const ceiling = t.marketCap + net - retained;
  return { synergyScale, runRatePreTax, runRateAfterTax: afterTax, pvSynergies: pvSyn, integrationPreTax: integPreTax, pvIntegration: pvInteg, netSynergyValue: net, retainedForBuyer: retained,
    standalone: t.marketCap, ceilingEquity: ceiling, ceilingPerShare: ceiling / t.sharesOut, ceilingPremium: ceiling / t.marketCap - 1 };
}
