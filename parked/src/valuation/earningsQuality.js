// Earnings quality: standalone quarterly net income vs operating cash flow, each against the same quarter a year
// earlier. Cash-flow lines are reported year-to-date, so standalone quarters are derived by differencing
// (Q2 = H1 − Q1, Q3 = 9M − H1, Q4 = FY − 9M). Pure.
import { CONCEPTS, factsOf, daysBetween } from './dataset.js';

const DRIVERS = [
  // key, label, sign: cash effect = sign × reported IncreaseDecrease value (asset increases use cash; liability increases add cash)
  ['chgReceivables', 'Receivables', -1], ['chgContractAssets', 'Contract assets', -1], ['chgInventory', 'Inventories', -1],
  ['chgPayables', 'Accounts payable', 1], ['chgContractLiabilities', 'Contract liabilities (customer advances)', 1],
];

/** Year-to-date facts per fiscal year for a key: { fyStart: { quarter|half|nine|year: fact } } (latest filing ≤ asOf). */
function ytdByYear(cf, key, asOf, fyStarts) {
  const out = {};
  for (const concept of CONCEPTS[key].c) {
    for (const f of factsOf(cf, concept, asOf)) {
      if (!f.start) continue;
      const s = fyStarts.find((x) => Math.abs(daysBetween(x, f.start)) <= 4);
      if (!s || !['quarter', 'half', 'nine', 'year'].includes(f.kind)) continue;
      const slot = (out[s] ||= {});
      if (!slot[f.kind] || slot[f.kind].filed < f.filed) slot[f.kind] = f;
    }
    if (Object.keys(out).length) break;
  }
  return out;
}
/** Standalone quarter values (3-month facts) per fiscal year for flow keys reported quarterly (net income). */
function quarterFacts(cf, key, asOf) {
  for (const concept of CONCEPTS[key].c) {
    const q = factsOf(cf, concept, asOf).filter((f) => f.kind === 'quarter');
    if (q.length) return q;
  }
  return [];
}

export function earningsQuality(cf, filings, mdna, { asOf, quarters = 12 } = {}) {
  // fiscal-year starts from annual 10-K revenue facts
  const rev = CONCEPTS.revenue.c.flatMap((c) => factsOf(cf, c, asOf)).filter((f) => f.kind === 'year');
  const fyStarts = [...new Set(rev.map((f) => f.start))].sort();
  const lastEnd = rev.map((f) => f.end).sort().at(-1);
  if (lastEnd) { const cur = new Date(new Date(`${lastEnd}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10); if (!fyStarts.some((x) => Math.abs(daysBetween(x, cur)) <= 4)) fyStarts.push(cur); } // current fiscal year (no 10-K yet)
  const ytd = { ni: ytdByYear(cf, 'netIncome', asOf, fyStarts), ocf: ytdByYear(cf, 'ocf', asOf, fyStarts), pension: ytdByYear(cf, 'pensionContrib', asOf, fyStarts) };
  for (const [k] of DRIVERS) ytd[k] = ytdByYear(cf, k, asOf, fyStarts);
  const ONE_TIME = ['oneTimePension', 'oneTimeImpairment', 'oneTimeRestructuring'];
  const oneTimeQ = Object.fromEntries(ONE_TIME.map((k) => [k, quarterFacts(cf, k, asOf)]));
  for (const k of ONE_TIME) ytd[k] = ytdByYear(cf, k, asOf, fyStarts);
  const niQ = quarterFacts(cf, 'netIncome', asOf);
  const src = (f) => (f ? { accn: f.accn, form: f.form, filed: f.filed, url: filings?.[f.accn]?.url || null, title: filings?.[f.accn]?.title || `Form ${f.form} filed ${f.filed}`, concept: f.concept, start: f.start, end: f.end, value: f.val } : null);
  const order = ['quarter', 'half', 'nine', 'year'];
  const derive = (slot, i) => {
    const cur = slot?.[order[i]], prev = i ? slot?.[order[i - 1]] : null;
    if (!cur || (i && !prev)) return null;
    return { value: cur.val - (prev ? prev.val : 0), derived: i > 0, formula: i ? `${order[i] === 'year' ? 'FY' : order[i] === 'nine' ? '9M YTD' : 'H1 YTD'} − ${order[i - 1] === 'nine' ? '9M YTD' : order[i - 1] === 'half' ? 'H1 YTD' : 'Q1'}` : 'Q1 as reported', sources: [src(cur), src(prev)].filter(Boolean), end: cur.end };
  };
  const qs = [];
  for (const s of fyStarts) {
    for (let i = 0; i < 4; i++) {
      const ocf = derive(ytd.ocf[s], i);
      if (!ocf) continue;
      // net income: 3-month fact when filed, otherwise derived from YTD
      const end = ocf.end;
      const qf = niQ.filter((f) => Math.abs(daysBetween(f.end, end)) <= 4).sort((a, b) => (a.filed < b.filed ? 1 : -1))[0];
      const ni = qf && i < 3 ? { value: qf.val, derived: false, formula: 'three-month figure as reported', sources: [src(qf)] } : derive(ytd.ni[s], i);
      if (!ni) continue;
      const drivers = {};
      for (const [k, label, sign] of DRIVERS) { const v = derive(ytd[k][s], i); if (v) drivers[k] = { label, cash: sign * v.value, sources: v.sources, formula: v.formula }; }
      const pen = derive(ytd.pension[s], i);
      if (pen) drivers.pension = { label: 'Pension contributions', cash: -pen.value, sources: pen.sources, formula: pen.formula };
      const oneTime = [];
      for (const k of ONE_TIME) {
        const qf3 = oneTimeQ[k].filter((f) => Math.abs(daysBetween(f.end, end)) <= 4).sort((a, b) => (a.filed < b.filed ? 1 : -1))[0];
        const v = qf3 && i < 3 ? { value: qf3.val, sources: [src(qf3)] } : derive(ytd[k][s], i);
        if (v && Math.abs(v.value) > 0) oneTime.push({ key: k, label: CONCEPTS[k].label, value: Math.abs(v.value), sources: v.sources });
      }
      const fy = Number(s.slice(0, 4)) + (s.slice(5) === '01-01' ? 0 : 1);
      const mainAccn = ocf.sources[0]?.accn;
      qs.push({ fy, q: i + 1, label: `Q${i + 1} FY${fy}`, end, ni: ni.value, ocf: ocf.value, niBasis: ni, ocfBasis: ocf, drivers, oneTime, filing: ocf.sources[0] || null, mdna: (mdna?.[mainAccn] || []).map((t) => ({ text: t, url: filings?.[mainAccn]?.url, title: filings?.[mainAccn]?.title })) });
    }
  }
  qs.sort((a, b) => (a.end < b.end ? -1 : 1));
  const recent = qs.slice(-quarters);
  // year-over-year comparisons and flags
  const rows = [];
  for (const q of recent) {
    const p = qs.find((x) => x.q === q.q && x.fy === q.fy - 1);
    if (!p) continue;
    const dNi = q.ni - p.ni, dOcf = q.ocf - p.ocf;
    const flag = dNi > 0 && dOcf < 0;
    const driverDeltas = Object.keys({ ...q.drivers, ...p.drivers }).map((k) => ({ key: k, label: (q.drivers[k] || p.drivers[k]).label, now: q.drivers[k]?.cash ?? null, prior: p.drivers[k]?.cash ?? null, delta: (q.drivers[k]?.cash ?? 0) - (p.drivers[k]?.cash ?? 0), sources: [...(q.drivers[k]?.sources || []), ...(p.drivers[k]?.sources || [])] }))
      .sort((a, b) => a.delta - b.delta);
    rows.push({ label: q.label, end: q.end, priorLabel: p.label, ni: q.ni, niPrior: p.ni, dNi, ocf: q.ocf, ocfPrior: p.ocf, dOcf, flag, driverDeltas, quarter: q, prior: p });
  }
  // classify flagged quarters: timing (reverses within the next two quarters) vs persistent vs unresolved
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r.flag) continue;
    const hurt = r.driverDeltas.filter((d) => d.delta < 0 && d.key !== 'pension');
    const explained = hurt.reduce((a, d) => a + d.delta, 0) + Math.min(0, r.driverDeltas.find((d) => d.key === 'pension')?.delta || 0);
    r.explainedShare = r.dOcf < 0 ? Math.min(1, explained / r.dOcf) : 0;
    const top = hurt.slice(0, 2);
    const later = qs.filter((x) => x.end > r.end).slice(0, 3);
    // one-time items: a disclosed non-cash charge in either quarter explains a profit swing that cash would not show
    const otNow = r.quarter.oneTime.reduce((a, x) => a + x.value, 0), otPrior = r.prior.oneTime.reduce((a, x) => a + x.value, 0);
    r.oneTime = { now: r.quarter.oneTime, prior: r.prior.oneTime, netEffectOnProfitChange: otPrior - otNow };
    const nextRows = rows.slice(i + 1, i + 4);
    if (!later.length) { r.classification = 'unresolved'; r.why = 'Most recent quarter: no later filing yet to show whether the cash arrives.'; continue; }
    // reversal: cash effect of the same drivers in the following quarters, measured against this quarter's shortfall
    const build = top.reduce((a, d) => a + (r.quarter.drivers[d.key]?.cash || 0), 0);
    const subsequent = top.reduce((a, d) => a + later.reduce((s, x) => s + (x.drivers[d.key]?.cash || 0), 0), 0);
    r.followUp = { quarters: later.map((x) => x.label), drivers: top.map((d) => ({ key: d.key, label: d.label, thisQuarter: r.quarter.drivers[d.key]?.cash ?? null, next: later.map((x) => x.drivers[d.key]?.cash ?? null) })), ocfYoYNext: nextRows.map((x) => ({ label: x.label, dOcf: x.dOcf, flag: x.flag })) };
    const repeats = nextRows.filter((x) => x.flag).length;
    const baseEffect = otPrior - otNow; // pre-tax charges in the prior-year quarter that did not recur
    if (baseEffect > 0.5 * r.dNi) { r.classification = 'one-time base effect'; r.why = `The profit increase mostly reflects a non-cash charge in ${r.priorLabel} (${r.prior.oneTime.map((x) => `${x.label.toLowerCase()} ${fmtM(x.value)}`).join(', ')}) that did not recur; cash flow never included it, so the divergence is not an accrual-quality warning.`; }
    else if (build < 0 && subsequent >= -0.5 * build) { r.classification = 'timing'; r.why = `${top.map((d) => d.label).join(' and ')} used ${fmtM(-build)} of cash in ${r.label}; the same lines returned ${fmtM(subsequent)} over ${later.map((x) => x.label).join(' and ')}, so most of the gap reversed.`; }
    else if (repeats >= 2 || (build < 0 && subsequent < 0)) { r.classification = 'persistent'; r.why = `Profit rose while operating cash flow fell, and ${repeats >= 2 ? `the same pattern recurred in ${repeats} of the next ${nextRows.length} quarters` : `${top.map((d) => d.label).join(' and ')} kept absorbing cash in the following quarters`}.`; }
    else { r.classification = 'unresolved'; r.why = r.explainedShare < 0.5 ? 'The reported working-capital lines explain less than half of the cash shortfall; the filings do not isolate the rest.' : 'The cash gap neither clearly reversed nor clearly recurred in the next two quarters.'; }
  }
  const flagged = rows.filter((r) => r.flag);
  return {
    quarters: qs.slice(-quarters - 4), comparisons: rows, flagged,
    examples: { persistent: flagged.filter((r) => r.classification === 'persistent').at(-1) || null, timing: flagged.filter((r) => r.classification === 'timing').at(-1) || null },
    method: 'Standalone quarters derived from year-to-date cash-flow statements (Q2 = H1 − Q1, Q3 = 9M − H1, Q4 = FY − 9M). A quarter is flagged when net income rose and operating cash flow fell versus the same quarter a year earlier. Working-capital lines are the cash-flow statement changes (cash effect: an increase in an asset uses cash). "Timing" means the lines that absorbed the cash returned at least half of it within the next three quarters; "one-time base effect" means a disclosed non-cash charge (pension settlement, impairment, restructuring) in the comparison quarter explains most of the profit change; "persistent" means the pattern recurred or the lines kept absorbing cash; otherwise "unresolved".',
  };
}
const fmtM = (v) => `$${(v / 1e6).toLocaleString('en-US', { maximumFractionDigits: 0 })}M`;
