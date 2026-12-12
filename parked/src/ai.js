// AI layer: summarizes sources and explains how new information affects a thesis.
// It NEVER changes a score — rankings come only from the rules in config/scoring.json.
// With ANTHROPIC_API_KEY set it calls the Claude Messages API; otherwise it writes a rule-based explanation.
import crypto from 'node:crypto';

const hash = (o) => crypto.createHash('sha1').update(JSON.stringify(o)).digest('hex').slice(0, 16);
export const aiEnabled = () => !!process.env.ANTHROPIC_API_KEY;

async function claude(system, user, maxTokens = 400) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5', max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }),
    signal: AbortSignal.timeout(45000), // a stuck request must not hold up a refresh; callers fall back to rule-based text
  });
  if (!res.ok) throw new Error(`Anthropic ${res.status}`);
  const j = await res.json();
  return j.content?.map((c) => c.text || '').join('').trim();
}

const SYSTEM = 'You are a careful equity research assistant. Use only the facts provided. Do not invent numbers, events or sources. ' +
  'Say plainly when information is missing. 2–4 short sentences, no hype, no buy/sell instructions. The score is fixed by rules; explain, do not re-score.';

/** Explain a change (score move, rank move, new event) for one stock in one category. */
export async function explainChange(change, cache) {
  const key = hash(change);
  if (cache[key]) return cache[key];
  let text;
  if (aiEnabled()) {
    try {
      text = await claude(SYSTEM, `Category: ${change.category}\nTicker: ${change.ticker}\nWhat changed: ${change.title}\n` +
        `Score: ${change.from ?? 'n/a'} → ${change.to ?? 'n/a'}\nFactor point changes: ${JSON.stringify(change.drivers || [])}\n` +
        `New events/sources: ${JSON.stringify(change.events || [])}\nPrior thesis: ${change.thesis || 'n/a'}\n\nExplain how this affects the thesis.`);
      text = { by: 'ai', model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5', text };
    } catch (e) { text = null; }
  }
  if (!text) text = { by: 'rules', text: ruleExplain(change) };
  cache[key] = text;
  return text;
}

function ruleExplain(c) {
  const parts = [];
  if (c.drivers?.length) {
    const top = c.drivers.slice().sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 2);
    parts.push(`Score moved ${c.from ?? '—'} → ${c.to ?? '—'}, driven by ${top.map((d) => `${d.label} (${d.delta > 0 ? '+' : ''}${d.delta} pts)`).join(' and ')}.`);
  }
  for (const e of c.events || []) {
    if (e.type === 'dividend_cut') parts.push('A dividend cut lowers the regular run-rate, resets growth and triggers the consistency penalty — the income thesis is weakened.');
    else if (e.type === 'guidance_change') parts.push('Raised guidance supports the near-term catalyst case; watch whether the stock has already priced it in.');
    else if (e.type === 'major_contract' || e.type === 'major_contract') parts.push('A material contract (8-K Item 1.01) can add backlog visibility; size and margins determine whether it matters.');
    else if (e.type === 'earnings_surprise') parts.push('An earnings miss or lowered guidance undermines momentum-based theses until estimates reset.');
    else if (e.type === 'price_shock') parts.push('A sharp price drop raises the yield mechanically, but payout and free-cash-flow coverage are unchanged — this is not a safer dividend.');
  }
  if (!parts.length) parts.push(c.title);
  return parts.join(' ');
}

/** One-paragraph thesis for a finalist, built from the rule outputs (AI optional). */
export async function writeThesis(kind, r, cache) {
  const key = hash({ v: 2, kind, t: r.ticker, s: r.score, f: (r.factors || []).map((f) => [f.label, f.points]) });
  if (cache[key]) return cache[key];
  let out = null;
  if (aiEnabled()) {
    try { out = { by: 'ai', text: await claude(SYSTEM, `Write a ${kind} investment thesis summary for ${r.ticker} (${r.name}) using ONLY this rule output:\n${JSON.stringify({ score: r.score, factors: (r.factors || []).map((f) => ({ label: f.label, points: f.points, weight: f.weight, details: f.details })), flags: r.flags, narrative: r.narrative, risk: r.risk })}`) }; } catch { out = null; }
  }
  if (!out) {
    const best = (r.factors || []).filter((f) => f.available).sort((a, b) => b.points / b.weight - a.points / a.weight);
    const strong = best.slice(0, 2).map((f) => f.label.toLowerCase()), weak = best.at(-1)?.label.toLowerCase();
    out = { by: 'rules', text: `Strongest on ${strong.join(' and ')}. Weakest on ${weak}.` };
  }
  cache[key] = out;
  return out;
}
