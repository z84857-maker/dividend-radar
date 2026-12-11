// Short-term pick (1–8 weeks): catalysts, earnings/guidance, sector-relative momentum, volume, volatility,
// market regime — minus a penalty when the stock already ran ahead of its catalyst.
import { ramp, round, ret, sma, avgVolume, atrPct, realizedVol, lowestClose, daysBetween } from '../util.js';

export const ST_LABELS = {
  catalyst: 'Catalyst', earnings: 'Earnings', relMomentum: 'Momentum',
  volume: 'Volume', volatility: 'Volatility', market: 'Market',
};

export function marketRegime(spyHist, R) {
  if (!spyHist || spyHist.length < 200) return { fraction: null, details: { note: 'Benchmark history < 200 days' } };
  const last = spyHist.at(-1).c, ma200 = sma(spyHist, 200), r20 = ret(spyHist, 20), vol = realizedVol(spyHist, 20);
  const trend = last > ma200 ? 1 : 0;
  const fraction = trend * R.trendShare + ramp(r20, R.momentum.zero, R.momentum.full) * R.momentum.share + ramp(vol, R.vol.zero, R.vol.full) * R.vol.share;
  return { fraction, details: { spyAbove200dma: !!trend, spyReturn20d: round(r20, 4), spyRealizedVol20d: round(vol, 4), regime: trend && vol < 0.2 ? 'risk-on' : !trend ? 'risk-off (below 200-day)' : 'choppy' } };
}

export function scoreShortTerm(s, cfg, ctx) {
  const R = cfg.rules, W = cfg.weights, asOf = ctx.asOf;
  const out = { ticker: s.ticker, name: s.name, sector: s.sector, factors: [], flags: [], missing: [], metrics: {} };
  const h = s.price?.history || [];
  if (h.length < cfg.minHistoryDays) { out.missing.push(`${cfg.minHistoryDays} days of price history (have ${h.length})`); }
  const dollarVol = h.length >= 20 ? avgVolume(h, 20) * h.at(-1).c : null;
  if (dollarVol != null && dollarVol < cfg.minDollarVolume) { out.qualifies = false; out.reason = `Illiquid: 20-day avg dollar volume $${(dollarVol / 1e6).toFixed(0)}M < $${cfg.minDollarVolume / 1e6}M`; out.score = null; out.filtered = true; return out; }
  if (out.missing.length) { out.qualifies = false; out.score = null; out.reason = `Missing: ${out.missing.join('; ')}`; return out; }

  const add = (key, fraction, value, details, rule) => out.factors.push({ key, label: ST_LABELS[key], weight: W[key], fraction, value, details, rule });

  // Catalyst
  const window = cfg.windowDays;
  const cats = [...(s.catalysts || [])];
  if (s.earnings?.next?.date) cats.push({ date: s.earnings.next.date, title: 'Quarterly earnings report', kind: s.earnings.next.confirmed ? 'confirmed' : 'speculative', source: s.earnings.next.source || null });
  const upcoming = cats.map((c) => ({ ...c, inDays: daysBetween(asOf, c.date) })).filter((c) => c.inDays >= 1 && c.inDays <= window).sort((a, b) => a.inDays - b.inDays);
  const lastEarnDays = s.earnings?.last?.date ? daysBetween(s.earnings.last.date, asOf) : null;
  let catF = 0;
  for (const c of upcoming) catF = Math.max(catF, c.kind === 'confirmed' ? R.catalyst.confirmed : R.catalyst.speculative);
  const drift = lastEarnDays != null && lastEarnDays <= R.catalyst.postEarningsDriftDays && (s.earnings.last.surprisePct ?? 0) > 0;
  if (drift) catF = Math.max(catF, R.catalyst.postEarningsDrift);
  add('catalyst', catF, upcoming[0]?.inDays ?? null, { upcoming, postEarningsDrift: drift ? `Beat ${lastEarnDays} days ago — post-earnings drift window` : null },
    `Confirmed event within ${window} days → full; speculative only → ${R.catalyst.speculative * 100}%; fresh earnings beat (≤${R.catalyst.postEarningsDriftDays} days) → ${R.catalyst.postEarningsDrift * 100}%.`);

  // Earnings & guidance
  const L = s.earnings?.last;
  if (L && daysBetween(L.date, asOf) <= R.earnings.lookbackDays) {
    const sf = ramp(L.surprisePct ?? 0, R.earnings.surprise.zero, R.earnings.surprise.full);
    const gf = R.earnings.guidance[L.guidance || 'none'];
    add('earnings', sf * 0.5 + gf * 0.5, L.surprisePct, { reported: L.date, epsActual: L.epsActual, epsEstimate: L.epsEstimate, surprisePct: round(L.surprisePct, 4), guidance: L.guidance || 'not given' },
      `Half on EPS surprise (−5% → 0, +10% → full); half on guidance (raised ${R.earnings.guidance.raised}, maintained ${R.earnings.guidance.maintained}, none ${R.earnings.guidance.none}, lowered 0). Only reports within ${R.earnings.lookbackDays} days.`);
  } else add('earnings', 0.3, null, { note: 'No report in the last 90 days' }, 'No recent report → 30% neutral credit.');

  // Momentum vs sector
  let sec = ctx.sectorHist?.[s.sector], benchLabel = ctx.sectorEtf?.[s.sector];
  if (!(sec && sec.length > 60) && ctx.spy?.length > 60) { sec = ctx.spy; benchLabel = 'SPY (sector ETF unavailable)'; }
  const r20 = ret(h, 20), r60 = ret(h, 60);
  if (sec && sec.length > 60) {
    const rel20 = r20 - ret(sec, 20), rel60 = r60 - ret(sec, 60);
    const M = R.relMomentum;
    add('relMomentum', ramp(rel20, M.zero, M.full) * M.mix.d20 + ramp(rel60, M.zero, M.full) * M.mix.d60, rel20,
      { return20d: round(r20, 4), return60d: round(r60, 4), sectorEtf: benchLabel, rel20d: round(rel20, 4), rel60d: round(rel60, 4) }, 'Return minus sector-ETF return, 20d and 60d equally: −10pp → 0, +10pp → full.');
  } else { add('relMomentum', null, null, null, 'Needs sector ETF history'); out.missing.push('sector ETF history'); }

  // Volume
  const v20 = avgVolume(h, 20), v90 = avgVolume(h, 90);
  add('volume', v90 ? ramp(v20 / v90, R.volume.zero, R.volume.full) : null, v90 ? v20 / v90 : null, { avgVol20d: Math.round(v20), avgVol90d: v90 && Math.round(v90), dollarVolume20d: Math.round(dollarVol) }, '20-day ÷ 90-day average volume: 0.8× → 0, 1.5× → full. Liquidity filter: $50M/day.');

  // Volatility
  const atr = atrPct(h, 14);
  const V = R.volatility;
  const vf = atr == null ? null : atr < V.idealLow ? ramp(atr, 0, V.idealLow) : atr <= V.idealHigh ? 1 : ramp(atr, V.zeroAt, V.idealHigh);
  add('volatility', vf, atr, { atr14Pct: round(atr, 4) }, `ATR(14) as % of price: ${V.idealLow * 100}–${V.idealHigh * 100}% ideal (enough movement, controllable risk); ≥${V.zeroAt * 100}% → 0.`);

  // Market
  const mk = ctx.market;
  add('market', mk.fraction, mk.details?.regime, mk.details, 'Half: SPY above 200-day average; quarter: SPY 20-day return (−5% → 0, +4% → full); quarter: SPY 20-day realized vol (35% → 0, 12% → full).');

  for (const f of out.factors) { f.available = f.fraction != null; f.points = f.available ? round(f.fraction * f.weight, 2) : 0; }
  const sumW = Object.values(W).reduce((a, b) => a + b, 0);
  let score = (out.factors.reduce((a, f) => a + f.points, 0) / sumW) * 100;

  // Already moved?
  const E = R.extended, ma50 = sma(h, 50), last = h.at(-1).c;
  const relRun = out.factors.find((f) => f.key === 'relMomentum')?.details?.rel20d ?? 0;
  const extended = (r20 > E.ret20Above && relRun > E.relAbove) || (ma50 && last / ma50 - 1 > E.above50dma);
  if (extended) { score -= E.penalty; out.flags.push({ level: 'warn', text: `Already moved: +${(r20 * 100).toFixed(0)}% in 20 days, ${((last / ma50 - 1) * 100).toFixed(0)}% above 50-day average (−${E.penalty} pts)` }); }
  if (!upcoming.length && !drift) out.flags.push({ level: 'info', text: `No dated catalyst inside ${window} days` });

  // Risk & invalidation
  const swingLow = lowestClose(h, 20);
  const stop = Math.max(swingLow, last * (1 - 2 * (atr || 0.03)));
  out.risk = {
    downsideToStop: round(stop / last - 1, 4), stopLevel: round(stop, 2), ma50: round(ma50, 2),
    invalidation: `It closes below $${stop.toFixed(2)}${L?.guidance === 'raised' ? ', or the raised guidance is walked back' : ''}${upcoming[0] ? `, or the ${upcoming[0].title.toLowerCase()} disappoints` : ''}.`,
    mainRisk: extended ? 'It already ran up before the event, so good news may be priced in.' : mk.details?.regime?.startsWith('risk-off') ? 'A weak market can drag it down regardless of its own news.' : atr > 0.04 ? 'It swings a lot day to day.' : 'The event may already be priced in.',
  };
  out.extended = !!extended;
  out.score = round(Math.max(0, score), 1);
  const missingCore = out.factors.filter((f) => !f.available).map((f) => f.key);
  out.qualifies = !missingCore.length && out.score >= cfg.minScore;
  out.reason = missingCore.length ? `Missing: ${missingCore.join(', ')}` : out.score < cfg.minScore ? `Score ${out.score} below minimum ${cfg.minScore}` : null;
  out.metrics = { return20d: r20, atr, nextCatalyst: upcoming[0] || null, extendedPenalty: extended ? E.penalty : 0 };
  return out;
}
