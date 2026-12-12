// Emerging industries (3–10 years). A theme qualifies only with ≥ minIndependent independent, dated, primary-source
// evidence items (different publishers, after collapsing repeated reports of the same event). SEC 10-K mention share
// (mentions ÷ total 10-K volume) is a supporting attention signal and can never satisfy the evidence requirement.
// Market size and company exposure stay unknown until a source supports a figure.
import { ramp, round, clamp, daysBetween } from '../util.js';

/** Valid primary-source items, de-duplicated by underlying event. Exported for tests. */
export function dedupeEvidence(items = []) {
  const valid = [], rejected = [];
  for (const e of items) {
    const missing = ['url', 'date', 'publisher', 'metric'].filter((k) => !e[k]).concat(e.value == null ? ['value'] : []).concat(!e.unit ? ['unit'] : []);
    if (missing.length || e.primary === false) { rejected.push({ ...e, rejected: e.primary === false ? 'not a primary source' : `missing ${missing.join(', ')}` }); continue; }
    valid.push(e);
  }
  const byEvent = new Map();
  for (const e of valid) {
    const k = e.eventKey || e.url;
    if (!byEvent.has(k)) byEvent.set(k, { ...e, alsoReportedBy: [] });
    else byEvent.get(k).alsoReportedBy.push({ publisher: e.publisher, url: e.url, date: e.date });
  }
  const events = [...byEvent.values()];
  const publishers = new Set(events.map((e) => e.publisher.trim().toLowerCase()));
  return { events, rejected, independent: publishers.size, duplicatesCollapsed: valid.length - events.length };
}

export function scoreTheme(t, cfg, asOf) {
  const W = cfg.weights;
  const ev = dedupeEvidence(t.evidence || []);
  const out = { id: t.id, name: t.name, factors: [], flags: [], evidence: ev.events, rejectedEvidence: ev.rejected, independentSources: ev.independent, duplicatesCollapsed: ev.duplicatesCollapsed, filingMentions: t.filingMentions || null, risks: t.risks || [], tam: t.tam };
  if (ev.independent < cfg.minIndependent) out.flags.push({ level: 'bad', text: `${ev.independent} independent primary source(s); needs ${cfg.minIndependent}` });
  if (ev.duplicatesCollapsed) out.flags.push({ level: 'info', text: `${ev.duplicatesCollapsed} repeated report(s) of the same event counted once` });

  // demand: de-duplicated primary evidence (type-weighted, recency-decayed) + normalized SEC attention (supporting)
  let w = 0;
  for (const e of ev.events) w += (cfg.evidenceTypeWeight[e.type] ?? 0.5) * 0.5 ** (Math.max(0, daysBetween(e.date, asOf)) / cfg.evidenceHalfLifeDays);
  const evF = 1 - Math.exp(-w / 2.5);
  const sh = t.filingMentions?.share;
  let attnF = null, attnG = null;
  if (sh) {
    const ys = Object.keys(sh).filter((k) => sh[k] != null).sort();
    if (ys.length >= 2 && sh[ys[0]] > 0) { attnG = sh[ys.at(-1)] / sh[ys[0]] - 1; attnF = ramp(attnG, 0, 0.5); }
  }
  const S = cfg.attentionShare;
  const demandF = attnF == null ? evF * (1 - S) : evF * (1 - S) + attnF * S;
  out.factors.push({ key: 'demand', label: 'Evidence of demand', weight: W.demand, fraction: demandF,
    details: { primaryEvents: ev.events.length, independentPublishers: ev.independent, recencyWeighted: round(w, 2), secMentionShareGrowth: round(attnG, 3) },
    rule: `De-duplicated primary evidence weighted by type (signed contracts/spending 1.0, adoption/deployed capacity 0.9, investment and falling unit costs 0.7), half-life ${cfg.evidenceHalfLifeDays} days: ${(1 - S) * 100}%. SEC 10-K mention share growth (supporting only): ${S * 100}%.` });

  // scale: sourced market size only
  const usd = t.tam?.usd && t.tam?.source ? t.tam.usd : null;
  out.factors.push({ key: 'scale', label: 'Potential scale', weight: W.scale, fraction: usd ? ramp(Math.log10(usd), Math.log10(cfg.scale.zeroUsd), Math.log10(cfg.scale.fullUsd)) : null,
    details: { tamUsd: usd, source: usd ? t.tam.source : null, note: usd ? null : 'Unknown — no sourced market-size estimate yet' },
    rule: 'Log scale of a sourced market-size estimate: $1B → 0, $200B → full. Unknown until a source is added (excluded from the score, not guessed).' });

  const sev = (t.risks || []).reduce((a, r) => a + (r.severity ?? 0.3), 0);
  out.factors.push({ key: 'risk', label: 'Adoption risk (inverse)', weight: W.risk, fraction: clamp(1 - sev / 1.5), details: { totalSeverity: round(sev, 2) }, rule: '1 − (sum of risk severities ÷ 1.5).' });

  for (const f of out.factors) { f.available = f.fraction != null; f.points = f.available ? round(f.fraction * f.weight, 2) : 0; }
  const availW = out.factors.filter((f) => f.available).reduce((a, f) => a + f.weight, 0);
  out.score = round((out.factors.reduce((a, f) => a + f.points, 0) / availW) * 100, 1);
  out.qualifies = ev.independent >= cfg.minIndependent && out.score >= cfg.minScore;
  out.reason = ev.independent < cfg.minIndependent ? `Needs ${cfg.minIndependent} independent primary sources (has ${ev.independent})` : out.score < cfg.minScore ? `Score ${out.score} below minimum ${cfg.minScore}` : null;
  return out;
}

/** Company view inside a theme: how it earns from the theme, next milestone, main execution risk, exposure if disclosed. */
export function assessThemeCompany(c, snap) {
  const out = { ticker: c.ticker, name: c.name, howEarns: c.howEarns, milestone: c.milestone || null, milestones: c.milestone ? [c.milestone] : [], executionRiskNote: c.executionRisk || null, citations: [] };
  out.exposure = c.exposure?.pct != null && c.exposure?.source
    ? { pct: c.exposure.pct, basis: c.exposure.basis, source: c.exposure.source, label: `${Math.round(c.exposure.pct * 100)}% of revenue (${c.exposure.basis || 'disclosed'})` }
    : { pct: null, label: 'Unknown — not verified from disclosures', source: null };
  if (out.exposure.source) out.citations.push({ label: 'Exposure disclosure', url: out.exposure.source });
  if (!snap || !snap.financials) { out.valuationRisk = { level: 'unknown', text: 'No financial data loaded' }; out.executionRisk = { level: 'unknown', text: c.executionRisk || 'No financial data loaded' }; return out; }
  for (const src of snap.sources || []) out.citations.push(src);
  const a = (snap.financials?.annual || []).slice().sort((x, y) => x.fy - y.fy);
  const last = a.at(-1), ttm = snap.financials?.ttm || null;
  const P = ttm && ttm.revenue != null && ttm.ocf != null && ttm.capex != null ? ttm : last;
  const rev = P?.revenue, fcf = P && P.ocf != null && P.capex != null ? P.ocf - P.capex : null;
  const ps = rev > 0 && snap.marketCap ? snap.marketCap / rev : null;
  out.metrics = { revenueTTM: rev, priceToSales: round(ps, 1), fcfTTM: fcf, marketCap: snap.marketCap };
  out.valuationRisk = ps == null ? { level: 'high', text: 'Little or no revenue — valuation rests on future milestones' } : ps > 15 ? { level: 'high', text: `P/S ${ps.toFixed(1)}× prices in years of rapid growth` } : ps > 6 ? { level: 'medium', text: `P/S ${ps.toFixed(1)}× requires growth to continue` } : { level: 'low', text: `P/S ${ps.toFixed(1)}×` };
  const cash = snap.balance?.cash ?? null;
  if (fcf != null && fcf < 0) {
    const runway = cash > 0 ? cash / -fcf : 0;
    out.executionRisk = { level: runway < 2 ? 'high' : 'medium', text: `${c.executionRisk ? c.executionRisk + '. ' : ''}Burning $${(-fcf / 1e6).toFixed(0)}M/yr; ~${runway.toFixed(1)} yrs of cash runway` };
  } else out.executionRisk = { level: 'low', text: c.executionRisk || 'Self-funding' };
  return out;
}
