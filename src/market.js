// Market outlook: a transparent indicator score plus historical base rates.
// It does NOT forecast prices; it summarizes conditions and what the S&P 500 did next in similar past conditions.
import { ramp, round, sma, ret, realizedVol, clamp } from './util.js';

const last = (series) => (series?.length ? series[series.length - 1] : null);
const valueAgo = (series, days) => {
  if (!series?.length) return null;
  const target = new Date(new Date(last(series).d).getTime() - days * 864e5).toISOString().slice(0, 10);
  let best = null;
  for (const x of series) { if (x.d <= target) best = x; else break; }
  return best?.v ?? null;
};

/** What the S&P 500 did over the next `fwd` trading days, on past days that looked like today. Pure (tested). */
export function baseRates(hist, fwd = 21) {
  if (!hist || hist.length < 260) return null;
  const bucket = (r) => (r < -0.05 ? 'down >5%' : r < 0 ? 'down 0–5%' : r < 0.05 ? 'up 0–5%' : 'up >5%');
  const cond = (i) => {
    const ma = sma(hist, 200, i);
    return { above: hist[i].c > ma, b: bucket(hist[i].c / hist[i - 20].c - 1) };
  };
  const now = cond(hist.length - 1);
  const all = [], match = [];
  for (let i = 200; i + fwd < hist.length; i++) {
    const r = hist[i + fwd].c / hist[i].c - 1;
    all.push(r);
    const c = cond(i);
    if (c.above === now.above && c.b === now.b) match.push(r);
  }
  const stats = (a) => {
    if (!a.length) return null;
    const s = a.slice().sort((x, y) => x - y);
    return { n: a.length, positive: round(a.filter((x) => x > 0).length / a.length, 3), median: round(s[Math.floor(s.length / 2)], 4), worst10: round(s[Math.floor(s.length * 0.1)], 4), best10: round(s[Math.floor(s.length * 0.9)], 4) };
  };
  return {
    horizonDays: fwd, from: hist[200].d, to: hist[hist.length - 1 - fwd]?.d,
    condition: `S&P 500 ${now.above ? 'above' : 'below'} its 200-day average and ${now.b} over the last 20 days`,
    similar: stats(match), allDays: stats(all),
  };
}

/**
 * @param spy     SPY daily history [{d,c}]
 * @param macro   { vix, curve, hy } each a FRED-style series [{d, v}] (any may be missing)
 * @param snaps   watchlist snapshots (for breadth)
 * @param cfg     scoring.market
 */
export function computeOutlook(args) {
  const o = computeOutlookCore(args);
  o.simple = simpleOutlook(o);
  return o;
}
function computeOutlookCore({ spy, spyLong, macro = {}, snaps = [], cfg, asOf }) {
  const W = cfg.weights, R = cfg.rules;
  const factors = [];
  const add = (key, label, fraction, value, detail, rule) => factors.push({ key, label, weight: W[key], fraction, value, detail, rule, available: fraction != null, points: fraction == null ? 0 : round(fraction * W[key], 2) });

  // Trend
  if (spy?.length >= 200) {
    const px = last(spy).c, ma50 = sma(spy, 50), ma200 = sma(spy, 200), ma50ago = sma(spy, 50, spy.length - 21);
    const f = (px > ma200 ? 0.5 : 0) + (px > ma50 ? 0.25 : 0) + (ma50 > ma50ago ? 0.25 : 0);
    add('trend', 'Trend', f, px / ma200 - 1, `S&P 500 is ${Math.abs((px / ma200 - 1) * 100).toFixed(1)}% ${px > ma200 ? 'above' : 'below'} its 200-day average; 50-day average is ${ma50 > ma50ago ? 'rising' : 'falling'}.`,
      'Half for being above the 200-day average, a quarter for being above the 50-day, a quarter for a rising 50-day.');
  } else add('trend', 'Trend', null, null, 'Not enough S&P 500 history', '');

  // Breadth
  const withHist = snaps.filter((s) => s?.price?.history?.length >= 50);
  if (withHist.length >= 10) {
    const share = withHist.filter((s) => last(s.price.history).c > sma(s.price.history, 50)).length / withHist.length;
    add('breadth', 'Breadth', ramp(share, R.breadth.zero, R.breadth.full), share, `${Math.round(share * 100)}% of your ${withHist.length} stocks are above their 50-day average.`,
      `Share of watchlist stocks above their 50-day average: ${R.breadth.zero * 100}% → 0, ${R.breadth.full * 100}% → full.`);
  } else add('breadth', 'Breadth', null, null, 'Not enough stocks with price history', '');

  // Volatility (VIX, else realized)
  const vix = last(macro.vix)?.v;
  if (vix != null) add('volatility', 'Fear gauge (VIX)', ramp(vix, R.vix.zero, R.vix.full), vix, `VIX is ${vix.toFixed(1)} (${vix < 15 ? 'calm' : vix < 20 ? 'normal' : vix < 30 ? 'elevated' : 'high fear'}).`, `VIX ${R.vix.full} or lower → full, ${R.vix.zero}+ → 0.`);
  else if (spy?.length > 21) { const rv = realizedVol(spy, 20) * 100; add('volatility', 'Volatility', ramp(rv, R.vix.zero, R.vix.full), rv, `S&P 500 20-day volatility is ${rv.toFixed(0)}% annualized (VIX unavailable).`, 'Realized volatility on the VIX scale.'); }
  else add('volatility', 'Volatility', null, null, 'No volatility data', '');

  // Credit spreads
  const hy = last(macro.hy)?.v, hy1m = valueAgo(macro.hy, 30);
  if (hy != null) {
    const lvl = ramp(hy, R.hy.zero, R.hy.full), chg = hy1m != null ? ramp(hy - hy1m, R.hyChange.zero, R.hyChange.full) : lvl;
    add('credit', 'Credit stress', lvl * 0.6 + chg * 0.4, hy, `High-yield bond spreads are ${hy.toFixed(2)}%${hy1m != null ? `, ${hy > hy1m ? 'up' : 'down'} ${Math.abs(hy - hy1m).toFixed(2)} pts in a month` : ''}. Wider spreads mean lenders see more risk.`,
      `60% on spread level (${R.hy.full}% → full, ${R.hy.zero}% → 0), 40% on 1-month change.`);
  } else add('credit', 'Credit stress', null, null, 'Credit-spread data unavailable', '');

  // Yield curve
  const curve = last(macro.curve)?.v;
  if (curve != null) add('curve', 'Yield curve', ramp(curve, R.curve.zero, R.curve.full), curve, `10-year minus 2-year Treasury yield is ${curve.toFixed(2)} pts${curve < 0 ? ' (inverted — historically a recession warning)' : ''}.`, `${R.curve.zero} pts → 0, +${R.curve.full} pts → full.`);
  else add('curve', 'Yield curve', null, null, 'Treasury data unavailable', '');

  const avail = factors.filter((f) => f.available);
  const wsum = avail.reduce((a, f) => a + f.weight, 0);
  const score = wsum ? round((avail.reduce((a, f) => a + f.points, 0) / wsum) * 100, 0) : null;
  const label = score == null ? 'Unknown' : score >= cfg.constructiveAbove ? 'Constructive' : score <= cfg.cautiousBelow ? 'Cautious' : 'Neutral';
  const spyH = spy || [];
  return {
    asOf, score, label, factors, coverage: `${avail.length} of ${factors.length} indicators available`,
    index: spyH.length ? { last: last(spyH).c, date: last(spyH).d, r20: round(ret(spyH, 20), 4), r60: round(ret(spyH, 60), 4), drawdown: round(last(spyH).c / Math.max(...spyH.slice(-252).map((x) => x.c)) - 1, 4), ma50: round(sma(spyH, 50), 2), ma200: round(sma(spyH, 200), 2), history: spyH.slice(-260).map((x) => ({ d: x.d, c: x.c })) } : null,
    history: { month: baseRates(spyLong || spy, 21), quarter: baseRates(spyLong || spy, 63) },
    summary: score == null ? 'Not enough data.' : (() => { const o = avail.slice().sort((x, y) => y.points / y.weight - x.points / x.weight); return `Strongest signal: ${o[0].label}. Weakest: ${o.at(-1).label}.`; })(),
  };
}

/** Plain-English version of the outlook for readers new to markets. Pure, tested. */
export function simpleOutlook(o) {
  if (o.score == null) return { level: 'Unknown', tone: 'neutral', headline: 'Not enough information yet.', lines: [] };
  const L = o.score >= 65 ? ['Strong', 'good', 'Stock prices are rising broadly and the warning signs are quiet.']
    : o.score >= 50 ? ['Steady', 'good', 'The market is generally healthy, with a few areas of concern.']
    : o.score >= 40 ? ['Mixed', 'warn', 'Signals are split: some point to strength, others to caution.']
    : o.score >= 25 ? ['Weak', 'bad', 'Stock prices have been falling and investors are cautious.']
    : ['Very weak', 'bad', 'The market is under heavy pressure and stress indicators are high.'];
  const F = Object.fromEntries(o.factors.map((f) => [f.key, f]));
  const lines = [];
  if (F.trend?.available) {
    const r20 = o.index?.r20;
    const recent = r20 == null ? '' : r20 < -0.03 ? ' It fell noticeably over the past month.' : r20 > 0.03 ? ' It rose noticeably over the past month.' : ' The past month was roughly flat.';
    lines.push({ topic: 'Direction', text: (F.trend.value >= 0 ? 'The S&P 500 is above its average level of the past 200 trading days, which usually signals an upward trend.' : 'The S&P 500 is below its average level of the past 200 trading days, which usually signals a downward trend.') + recent });
  }
  if (F.breadth?.available) { const k = Math.round(F.breadth.value * 10); lines.push({ topic: 'Participation', text: `About ${k} in 10 stocks on your watchlist are trading above their recent average price. ${k >= 6 ? 'Gains are widespread.' : k <= 4 ? 'Weakness is widespread, not limited to a few companies.' : 'The picture is mixed across companies.'}` }); }
  if (F.volatility?.available) { const v = F.volatility.value; lines.push({ topic: 'Investor nerves', text: `The VIX, a measure of how much investors expect prices to swing, is ${v.toFixed(0)}. ${v < 15 ? 'That is low: investors are calm.' : v < 20 ? 'That is normal.' : v < 30 ? 'That is above normal: investors are uneasy.' : 'That is high: investors are fearful.'}` }); }
  if (F.credit?.available) lines.push({ topic: 'Lending conditions', text: F.credit.fraction >= 0.6 ? 'Riskier companies can still borrow at reasonable rates, a sign lenders are not worried about a downturn.' : 'Borrowing costs for riskier companies are rising, a sign lenders are becoming more cautious.' });
  if (F.curve?.available) lines.push({ topic: 'Interest rates', text: F.curve.value < 0 ? 'Short-term interest rates are higher than long-term rates (an "inverted yield curve"). Historically this has often come before an economic slowdown.' : 'Long-term interest rates are at or above short-term rates, which is the normal pattern and not a recession warning.' });
  const m = o.history?.month?.similar;
  const next = m ? `Historically, when the market looked like this, the S&P 500 was higher one month later in ${Math.round(m.positive * 100)}% of cases (${m.n} past instances since ${o.history.month.from.slice(0, 4)}). This is a historical tendency, not a forecast.` : null;
  return { level: L[0], tone: L[1], headline: L[2], lines, next };
}

export const clampScore = (x) => clamp(x, 0, 100);
