// Emerging industries (3–10 years): rank themes by cited evidence of demand, potential scale and adoption risk,
// then assess 2–4 companies per theme on exposure, valuation risk and execution risk.
import { ramp, round, clamp, daysBetween, cagr } from '../util.js';

export function scoreTheme(t, cfg, asOf) {
  const W = cfg.weights;
  const out = { id: t.id, name: t.name, factors: [], flags: [], evidence: t.evidence || [], filingMentions: t.filingMentions || null, risks: t.risks || [], tam: t.tam };
  const cited = out.evidence.filter((e) => e.url);
  if (cited.length < cfg.minEvidence) out.flags.push({ level: 'bad', text: `Only ${cited.length} cited evidence item(s); needs ${cfg.minEvidence}` });

  // Demand evidence
  let w = 0;
  for (const e of cited) {
    const age = e.date ? Math.max(0, daysBetween(e.date, asOf)) : cfg.evidenceHalfLifeDays * 2;
    w += (cfg.evidenceTypeWeight[e.type] ?? 0.5) * 0.5 ** (age / cfg.evidenceHalfLifeDays);
  }
  const evF = 1 - Math.exp(-w / 3);
  let fmF = null, fmG = null;
  const fm = t.filingMentions?.byYear;
  if (fm) {
    const ys = Object.keys(fm).map(Number).sort();
    if (ys.length >= 3) { const a = fm[ys.at(-3)], b = fm[ys.at(-1)]; fmG = cagr(Math.max(a, 1), Math.max(b, 1), 2); fmF = ramp(fmG, 0, 0.3); }
  }
  const demandF = fmF == null ? evF : evF * 0.7 + fmF * 0.3;
  out.factors.push({ key: 'demand', label: 'Evidence of demand', weight: W.demand, fraction: demandF,
    details: { citedItems: cited.length, recencyWeightedEvidence: round(w, 2), filingMentionGrowth2y: round(fmG, 3), byType: cited.reduce((m, e) => ((m[e.type] = (m[e.type] || 0) + 1), m), {}) },
    rule: 'Cited items weighted by type (contracts/spending 1.0, adoption 0.9, investment/falling costs 0.7) with a 1-yr half-life; fraction = 1 − e^(−Σ/3). 30% from 2-yr growth in SEC filings mentioning the theme (0% → 0, 30%/yr → full).' });

  // Scale
  const usd = t.tam?.usd;
  const scaleF = usd ? ramp(Math.log10(usd), Math.log10(cfg.scale.zeroUsd), Math.log10(cfg.scale.fullUsd)) : 0.25;
  if (!usd) out.flags.push({ level: 'info', text: 'Market size unverified — add a sourced estimate in config/themes.json' });
  out.factors.push({ key: 'scale', label: 'Potential scale', weight: W.scale, fraction: scaleF, details: { tamUsd: usd ?? null, source: t.tam?.source ?? null, demo: !!t.tam?.demo }, rule: 'Log scale of sourced market size: $1B → 0, $200B → full. Unverified → 25%.' });

  // Risks
  const sev = (t.risks || []).reduce((a, r) => a + (r.severity ?? 0.3), 0);
  out.factors.push({ key: 'risk', label: 'Adoption risk (inverse)', weight: W.risk, fraction: clamp(1 - sev / 1.5), details: { totalSeverity: round(sev, 2) }, rule: '1 − (sum of risk severities ÷ 1.5).' });

  for (const f of out.factors) { f.available = true; f.points = round(f.fraction * f.weight, 2); }
  const sumW = Object.values(W).reduce((a, b) => a + b, 0);
  out.score = round((out.factors.reduce((a, f) => a + f.points, 0) / sumW) * 100, 1);
  out.qualifies = cited.length >= cfg.minEvidence && out.score >= cfg.minScore;
  out.reason = cited.length < cfg.minEvidence ? 'Insufficient cited evidence' : out.score < cfg.minScore ? `Score ${out.score} below minimum ${cfg.minScore}` : null;
  return out;
}

/** Company-level view inside a theme: exposure, valuation risk, execution risk, milestones, citations. */
export function assessThemeCompany(c, snap) {
  const out = { ticker: c.ticker, name: c.name, howEarns: c.howEarns, milestones: c.milestones || [], citations: [] };
  out.exposure = c.exposure?.pct != null
    ? { pct: c.exposure.pct, basis: c.exposure.basis, source: c.exposure.source, label: `${Math.round(c.exposure.pct * 100)}% of revenue (${c.exposure.basis || 'disclosed'})` }
    : { pct: null, label: 'Unknown — not verified from disclosures', source: null };
  if (c.exposure?.source) out.citations.push({ label: 'Exposure disclosure', url: c.exposure.source });
  if (!snap) { out.valuationRisk = { level: 'unknown', text: 'No financial data loaded' }; out.executionRisk = { level: 'unknown', text: 'No financial data loaded' }; return out; }
  for (const src of snap.sources || []) out.citations.push(src);
  const a = (snap.financials?.annual || []).slice().sort((x, y) => x.fy - y.fy);
  const last = a.at(-1), ttm = snap.financials?.ttm || {};
  const rev = ttm.revenue ?? last?.revenue, fcf = (ttm.ocf ?? last?.ocf) - (ttm.capex ?? last?.capex);
  const ps = rev > 0 ? snap.marketCap / rev : null;
  const revG = a.length >= 4 ? cagr(a.at(-4).revenue, last.revenue, 3) : null;
  out.metrics = { revenueTTM: rev, priceToSales: round(ps, 1), fcfTTM: fcf, revenueCagr3y: round(revG, 3), marketCap: snap.marketCap };
  out.valuationRisk = ps == null ? { level: 'high', text: 'Little or no revenue — valuation rests entirely on future milestones' }
    : ps > 15 ? { level: 'high', text: `P/S ${ps.toFixed(1)}× prices in years of rapid growth` }
    : ps > 6 ? { level: 'medium', text: `P/S ${ps.toFixed(1)}× requires growth to continue` }
    : { level: 'low', text: `P/S ${ps.toFixed(1)}×` };
  const cash = snap.balance?.cash ?? last?.cash;
  if (fcf < 0) {
    const runway = cash > 0 ? cash / -fcf : 0;
    out.executionRisk = { level: runway < 2 ? 'high' : 'medium', text: `Burning $${(-fcf / 1e6).toFixed(0)}M/yr; ~${runway.toFixed(1)} yrs of cash runway — dilution or financing risk` };
  } else out.executionRisk = { level: revG != null && revG < 0 ? 'medium' : 'low', text: `Self-funding (FCF $${(fcf / 1e6).toFixed(0)}M TTM)${revG != null ? `, revenue ${(revG * 100).toFixed(0)}%/yr over 3 yrs` : ''}` };
  return out;
}
