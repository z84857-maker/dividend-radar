import { viewValuation } from './valuation.js';
import { STATIC, apiUrl, READ_ONLY } from './static.js';
// Dividend Radar dashboard — vanilla JS, hash routing, renders JSON from the local API.
const $ = (s) => document.querySelector(s);
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x, d = 1) => (x == null || !isFinite(x) ? '—' : `${(x * 100).toFixed(d)}%`);
const spct = (x, d = 1) => (x == null || !isFinite(x) ? '—' : `<span class="${x >= 0 ? 'pos' : 'neg'}">${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)}%</span>`);
const money = (x) => { if (x == null || !isFinite(x)) return '—'; const a = Math.abs(x), s = x < 0 ? '−' : ''; return a >= 1e12 ? `${s}$${(a / 1e12).toFixed(2)}T` : a >= 1e9 ? `${s}$${(a / 1e9).toFixed(1)}B` : a >= 1e6 ? `${s}$${(a / 1e6).toFixed(0)}M` : `${s}$${a.toFixed(2)}`; };
const num = (x, d = 2) => (x == null || !isFinite(x) ? '—' : Number(x).toFixed(d));
const tk = (t) => `<a class="tick" href="#/stock/${esc(t)}">${esc(t)}</a>`;
const get = (u) => fetch(apiUrl(u)).then((r) => { if (STATIC && !r.ok) throw new Error('This page is not included in the website snapshot. Run the app locally to see every ticker.'); return r.json(); });
const post = (u, b) => STATIC ? Promise.resolve(READ_ONLY) : fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
function toast(msg) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = msg; document.body.append(d); setTimeout(() => d.remove(), 3500); }

let STATE = null;
const fmtDate = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
async function loadStatus() {
  STATE = await get('/api/state');
  $('#demo-banner').hidden = STATE.mode !== 'demo';
  const ce = $('#config-error'); ce.hidden = !STATE.configError; ce.textContent = STATE.configError ? `Configuration error: ${STATE.configError}` : '';
  const L = STATE.lastDaily;
  $('#statusline').innerHTML = [
    STATE.marketLevel ? `<a class="wchip ${esc(STATE.marketLevel.tone)}" href="#/market">Market: <b>${esc(STATE.marketLevel.level)}</b></a>` : '',
    `<span><b>${STATE.mode === 'demo' ? 'Demo data' : 'Live data'}</b> · prices as of <b>${fmtDate(L?.asOf)}</b></span>`,
    L ? `<span class="muted">updated ${new Date(L.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>` : '',
    ...STATE.staleness.map((x) => `<span class="warn">${esc(x)}</span>`),
    STATE.busy ? `<span class="warn">Refreshing…</span>` : '',
  ].join('');
}

// ---------- plain-English helpers ----------
const GLOSSARY = {
  'Score': 'A 0–100 rating built from fixed rules. Higher is better. A stock needs a minimum score and complete data to be picked.',
  'S&P 500': 'An index of 500 large U.S. companies, the standard measure of how the overall U.S. stock market is doing.',
  '200-day average': 'The average closing price over roughly the past 10 months. Trading above it usually means an upward trend; below it, a downward trend.',
  'Catalyst': 'A scheduled event that can move a stock, such as an earnings report or investor day.',
  'Earnings report': 'The quarterly update in which a company reports its sales and profits. Beating or missing expectations often moves the price.',
  'Momentum': 'Whether a stock has been rising faster or slower than similar companies recently.',
  'Volatility': 'How much a stock\u2019s price typically swings. Higher volatility means bigger ups and downs.',
  'Revenue': 'Total sales a company brings in before any costs.',
  'Profit margin': 'The share of each sales dollar left as profit after running the business.',
  'Free cash flow': 'Cash a company has left after paying to run and maintain the business. It funds dividends, buybacks and debt repayment.',
  'Moat': 'Lasting advantages, such as a strong brand, that protect a company\u2019s profits from competitors.',
  'Return on capital': 'How much profit a company earns on the money invested in it. Higher means the business uses money efficiently.',
  'Valuation': 'Whether the share price is expensive or cheap relative to what the business earns and how fast it grows.',
  'Dividend': 'Cash a company pays its shareholders, usually every quarter.',
  'Yield': 'The yearly dividend as a percentage of the share price. A 3% yield pays $3 a year per $100 invested.',
  'Payout': 'The share of profit paid out as dividends. Very high payouts can be hard to sustain.',
  'Track record': 'How many years in a row the company has paid a dividend without cutting it.',
  'VIX': 'A measure of how much investors expect stock prices to swing over the next month, often called the market\u2019s fear gauge.',
  'Yield curve': 'The gap between long-term and short-term interest rates. When short-term rates are higher, it has often signaled a coming slowdown.',
  'Credit spreads': 'The extra interest riskier companies pay to borrow. Rising spreads mean lenders are getting nervous.',
  'Exposure': 'How much of a company\u2019s sales come from a particular industry or trend.',
  'SEC filing': 'Official reports companies must file with the U.S. Securities and Exchange Commission, such as quarterly results.',
};
function explainer(what, now, terms = []) {
  return `<div class="explain"><div class="exrow"><span class="exlabel">What this shows</span><p>${what}</p></div>
    ${now ? `<div class="exrow"><span class="exlabel">Right now</span><p>${now}</p></div>` : ''}
    ${terms.length ? `<details class="terms"><summary>Key terms</summary><dl>${terms.map((t) => `<dt>${esc(t)}</dt><dd>${esc(GLOSSARY[t] || '')}</dd>`).join('')}</dl></details>` : ''}</div>`;
}
const listNames = (arr) => arr.length <= 1 ? (arr[0] || '') : `${arr.slice(0, -1).join(', ')} and ${arr.at(-1)}`;

// ---------- shared pieces ----------
function bars(factors) {
  return `<div class="bars">${(factors || []).map((f) => {
    const w = f.weight || 1, frac = f.available === false ? 0 : (f.points || 0) / w;
    return `<div class="bar ${f.available === false ? 'na' : ''}" title="${esc(f.rule || '')}"><span class="label">${esc(f.label)}</span>
      <span class="track"><span class="fill ${frac >= 0.7 ? 'hi' : frac < 0.35 ? 'lo' : ''}" style="width:${Math.round(frac * 100)}%"></span></span></div>`;
  }).join('')}</div>`;
}
const flagsHtml = (flags) => { const f = (flags || []).filter((x) => x.level !== 'info'); return f.length ? `<div class="flags">${f.map((x) => `<span class="flag ${esc(x.level)}">${esc(x.text)}</span>`).join('')}</div>` : ''; };
const thesisHtml = (t) => (t ? `<p class="summary">${esc(t.text)}</p>` : '');
const scoreBox = (s) => `<div class="score"><div class="big">${s == null ? '—' : Math.round(s)}</div><div class="of">score</div></div>`;
const facts = (rows) => `<dl class="facts">${rows.filter(Boolean).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
const more = (html) => `<details class="more"><summary>More details</summary>${html}</details>`;

function head(horizon, title, question, right = '') {
  return `<div class="pagehead"><div><div class="horizon">${horizon}</div><h1>${title}</h1><div class="q">${question}</div></div><div>${right}</div></div>`;
}
function coverage(r) {
  const c = r?.counts;
  if (!c) return '';
  const reasons = c.reasons || [];
  return `<div class="coverage"><span>Market date <b>${fmtDate(r.marketDate || r.asOf)}</b></span><span><b>${c.scanned}</b> scanned</span><span><b>${c.eligible}</b> passed data checks</span><span><b>${c.excluded}</b> excluded</span>${c.belowMinScore != null ? `<span><b>${c.belowMinScore}</b> below minimum score</span>` : ''}
    ${reasons.length ? `<details><summary>Why stocks were excluded</summary><ul class="tight small">${reasons.map((x) => `<li>${esc(x.reason)} — ${x.count} (${x.tickers.slice(0, 8).map(esc).join(', ')}${x.tickers.length > 8 ? '…' : ''})</li>`).join('')}</ul></details>` : ''}</div>`;
}
function noPick(r, why) {
  return `<div class="nopick"><h2>No qualifying pick</h2>${why ? `<p>${esc(why)}</p>` : ''}<p class="muted small">${esc(r?.noPick || 'Press Refresh to build rankings.')}</p></div>`;
}
function card(x, i, body) {
  return `<div class="card ${i === 0 ? 'top' : ''}"><div class="place">${i === 0 ? 'Top-ranked on your watchlist' : `#${i + 1}`}</div>
    <div class="cardhead"><div><h3><a href="#/stock/${esc(x.ticker)}">${esc(x.name)}</a></h3><div class="muted">${esc(x.ticker)} · ${esc(x.industry || x.sector || '')}</div></div>${scoreBox(x.score)}</div>
    ${thesisHtml(x.thesis)}${body}</div>`;
}
let VALUATION_ELIGIBLE = new Set();
async function loadValuationEligible() { try { const v = await get('/api/valuation'); VALUATION_ELIGIBLE = new Set([v.ticker].filter(Boolean)); } catch { /* optional */ } }
function rankingTable(r, cols) {
  if (!r?.table?.length) return '';
  const row = (x) => `<tr class="${x.qualifies ? '' : 'dim'}"><td class="rk">${x.rank ?? ''}</td><td><a class="stock" href="#/stock/${esc(x.ticker)}"><b>${esc(x.ticker)}</b> <span>${esc(x.name)}</span></a></td>
      <td class="n"><span class="sbar"><i style="width:${Math.max(0, Math.min(100, x.score ?? 0))}%"></i></span> ${x.score == null ? '—' : Math.round(x.score)}</td>
      ${cols.map((c) => `<td class="n">${c[1](x.metrics || {}, x)}</td>`).join('')}
      <td class="st">${VALUATION_ELIGIBLE.has(x.ticker) && x.qualifies ? `<a class="vbtn" href="#/valuation/${esc(x.ticker)}">Analyze valuation</a> ` : ''}${x.qualifies ? '<span class="ok">Qualifies</span>' : x.excluded ? `<span class="muted" title="${esc(x.exclusions.join('; '))}">Excluded: ${esc(shortReason(x.exclusions[0]))}</span>` : `<span class="muted">${esc(shortReason(x.reason))}</span>`}</td></tr>`;
  const top = r.table.slice(0, 10), rest = r.table.slice(10);
  const thead = `<thead><tr><th></th><th>Stock</th><th class="n">Score</th>${cols.map((c) => `<th class="n">${c[0]}</th>`).join('')}<th>Status</th></tr></thead>`;
  return `<section class="block"><h2>All stocks</h2><div class="tablewrap"><table>${thead}<tbody>${top.map(row).join('')}</tbody>
    ${rest.length ? `<tbody class="rest" hidden>${rest.map(row).join('')}</tbody>` : ''}</table>
    ${rest.length ? `<button class="showall" onclick="this.previousElementSibling.querySelector('.rest').hidden=false;this.remove()">Show all ${r.table.length}</button>` : ''}</div></section>`;
}
const VER = { confirmed: ['Confirmed', 'good'], estimated: ['Estimated', 'unknown'], 'verified-text': ['Verified from filing', 'good'], possible: ['Possible — not verified', 'warn'] };
const verChip = (v) => { const [t, c] = VER[v] || [v || 'unknown', 'unknown']; return `<span class="chip ${c}">${esc(t)}</span>`; };
const srcLinks = (arr) => (arr || []).map((x) => (x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.label || 'source')}</a>` : esc(x.label || 'no link'))).join(' · ');
const pts = (p) => (p == null ? '' : `<span class="mono ${p > 0 ? 'pos' : p < 0 ? 'neg' : 'muted'}">${p > 0 ? '+' : ''}${num(p, 1)} pts</span>`);
function eventList(evs) {
  if (!evs?.length) return '<p class="muted small">None</p>';
  return `<ul class="tight small evlist">${evs.map((e) => `<li><span class="muted">${esc(e.eventDate || e.publishedAt)}</span> ${esc(e.title)} ${verChip(e.verification)} ${pts(e.points)}${e.reason ? ` <span class="muted">(${esc(e.reason)})</span>` : ''}
    <div class="muted">${esc((e.type || '').replace(/_/g, ' '))} · published ${esc(e.publishedAt || '—')} · ${srcLinks(e.sources || (e.source ? [e.source] : []))}</div>${e.quote ? `<div class="quote">“${esc(e.quote)}”</div>` : ''}</li>`).join('')}</ul>`;
}
function driverText(d) {
  return ({ 'higher dividend': 'dividend raised', 'lower share price': 'price fell', 'lower dividend': 'dividend cut', 'higher share price': 'price rose' })[d]
    || (d.startsWith('both (higher') ? 'dividend raised and price fell' : d.startsWith('both (lower') ? 'dividend cut and price rose' : d);
}
function shortReason(r) {
  if (!r) return '';
  if (/below minimum/.test(r)) return 'Below minimum score';
  if (/stale/.test(r)) return r.replace(/\s*\(.*$/, '');
  if (/rate limited|unavailable|invalid/.test(r)) return r.replace(/\s*\(.*$/, '').slice(0, 48);
  if (/Late .* notice/.test(r)) return 'Late SEC filing — on hold';
  if (/Missing|missing/.test(r)) return 'Missing data';
  if (/separately|don't apply/.test(r)) return 'Bank/REIT — not scored here';
  if (/Illiquid/.test(r)) return 'Too illiquid';
  return r.length > 40 ? r.slice(0, 40) + '…' : r;
}

// ---------- category views ----------
async function viewShort() {
  const r = await get('/api/rankings/short');
  const m = r?.market;
  const body = (x) => {
    const cats = x.factors.find((f) => f.key === 'catalyst')?.details;
    const c = cats?.upcoming?.[0];
    return bars(x.factors) + facts([
      ['Next catalyst', c ? `${esc(c.title)}, ${fmtDate(c.eventDate)} ${verChip(c.verification)}` : 'None scheduled'],
      ['Main risk', esc(x.risk?.mainRisk)],
      ['Exit if', esc(x.risk?.invalidation)],
    ]) + flagsHtml(x.flags) + more(`<h4>Upcoming events</h4>${eventList(cats?.upcoming)}<h4>Recent developments</h4>${eventList(x.factors.find((f) => f.key === 'developments')?.details?.events)}`);
  };
  const regime = m ? (m.regime.startsWith('risk-on') ? 'healthy' : m.regime.startsWith('risk-off') ? 'weak (S&P 500 below its 200-day average)' : 'choppy') : null;
  const nowS = r?.top ? `${esc(r.top.name)} ranks first with a score of ${Math.round(r.top.score)}. ${r.top.metrics?.nextCatalyst ? `Its next event is ${esc(r.top.metrics.nextCatalyst.title.toLowerCase())} on ${fmtDate(r.top.metrics.nextCatalyst.date)} (${r.top.metrics.nextCatalyst.kind === 'confirmed' ? 'confirmed by the company' : 'date estimated'}).` : ''}`
    : `No stock qualifies today. ${regime?.startsWith('weak') ? 'The overall market is in a downtrend, which lowers every short-term score. Short-term trades tend to work better when the market is rising.' : 'None of the stocks combine a near-term event with strong recent performance.'}`;
  app.innerHTML = head('1–8 weeks', 'Short-term', 'Stocks with an upcoming event that could move the price, that are outperforming similar companies, in a supportive market.',
    m ? `<div class="pill ${regime.startsWith('healthy') ? 'good' : 'warn'}">Market: ${esc(regime.split(' (')[0])}</div>` : '')
    + explainer('Candidates for a trade lasting a few weeks. Each pick lists the event that could move it, the main risk, and the price at which the idea is considered wrong.', nowS, ['Score', 'Catalyst', 'Earnings report', 'Momentum', 'Volatility', '200-day average'])
    + coverage(r) + (r?.top ? `<div class="grid3">${[r.top, ...r.runnersUp].map((x, i) => card(x, i, body(x))).join('')}</div>` : noPick(r, regime?.startsWith('weak') ? `The market is ${regime}, which lowers every short-term score.` : null))
    + rankingTable(r, [['20-day move', (m) => spct(m.return20d)], ['Next catalyst', (m) => (m.nextCatalyst ? fmtDate(m.nextCatalyst.date) : '—')]]);
}

async function viewLong() {
  const r = await get('/api/rankings/long');
  const body = (x) => bars(x.factors) + facts([
    ['Period', x.period ? `${x.period.basis === 'ttm' ? 'Trailing 12 months' : 'Fiscal year'} ending ${esc(x.period.end || '—')}` : '—'],
    ['Growth', `Revenue ${pct(x.metrics.revenueCagr3y, 0)}/yr over 3 years`],
    ['Price implies', x.metrics.impliedGrowth == null ? 'Not measurable (negative cash flow)' : `${pct(x.metrics.impliedGrowth, 0)}/yr growth for 10 years`],
    ['Dividend', x.metrics.paysDividend ? 'Pays one' : 'None'],
  ]) + flagsHtml(x.flags) + more(`<p>${esc(x.narrative?.growth)}</p><p>${esc(x.narrative?.expectations)}</p>
    ${x.narrative?.risks?.length ? `<h4>Risks</h4><ul class="tight">${x.narrative.risks.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
    <h4>Vs. peers</h4>${x.peers?.length ? `<table class="mini"><thead><tr><th></th><th class="n">Score</th><th class="n">Growth</th><th class="n">Margin</th></tr></thead><tbody>
      <tr><td><b>${esc(x.ticker)}</b></td><td class="n">${Math.round(x.score)}</td><td class="n">${pct(x.metrics.revenueCagr3y, 0)}</td><td class="n">${pct(x.metrics.operatingMargin, 0)}</td></tr>
      ${x.peers.map((p) => `<tr><td><a href="#/stock/${esc(p.ticker)}">${esc(p.ticker)}</a></td><td class="n">${p.score == null ? '—' : Math.round(p.score)}</td><td class="n">${pct(p.revenueCagr3y, 0)}</td><td class="n">${pct(p.operatingMargin, 0)}</td></tr>`).join('')}</tbody></table>` : `<p class="muted">${esc(x.peersNote || 'No peers')}</p>`}`);
  const nowL = r?.top ? `${esc(r.top.name)} ranks first (${Math.round(r.top.score)}), followed by ${listNames(r.runnersUp.map((x) => esc(x.name)))}. ${esc(r.top.thesis?.text || '')}` : 'No company currently meets the minimum score with complete data.';
  app.innerHTML = head('3–5 years', 'Long-term', 'Growing, profitable businesses at a price that doesn’t already assume perfection. Dividend payers and non-payers compete equally.')
    + explainer('Companies that could be worth owning for several years. The score rewards growing sales, healthy profits, real cash generation, manageable debt and a reasonable price.', nowL, ['Score', 'Revenue', 'Profit margin', 'Free cash flow', 'Moat', 'Return on capital', 'Valuation', 'SEC filing'])
    + coverage(r) + (r?.top ? `<div class="grid3">${[r.top, ...r.runnersUp].map((x, i) => card(x, i, body(x))).join('')}</div>` : noPick(r))
    + rankingTable(r, [['Revenue growth', (m) => pct(m.revenueCagr3y, 0)], ['Profit margin', (m) => pct(m.operatingMargin, 0)]]);
}

async function viewDividends() {
  const r = await get('/api/rankings/dividend');
  const body = (x) => {
    const F = Object.fromEntries(x.factors.map((f) => [f.key, f]));
    const pay = F.payout?.details, fcf = F.fcf?.details, con = F.consistency?.details, gr = F.growth?.details, at = F.yield?.details?.attribution;
    return bars(x.factors) + facts([
      ['Yield', `${pct(F.yield?.value, 1)}${at && at.driver !== 'little changed' ? ` <span class="muted">(${at.change >= 0 ? 'up' : 'down'} from ${pct(at.prevYield, 1)}: ${esc(driverText(at.driver))})</span>` : ''}`],
      ['Pays out', pay?.earningsPayout != null ? `${pct(pay.earningsPayout, 0)} of profit` : '<span class="neg">More than it earns</span>'],
      ['Track record', `${con?.consecutiveYears} years${con?.cuts?.length ? `, <span class="neg">cut ${fmtDate(con.cuts.at(-1).date)}</span>` : ', no cuts'}`],
      ['Raises', `${pct(gr?.growth5y ?? gr?.growth3y, 0)}/yr (5-yr avg)`],
    ]) + (F.yield?.note ? `<p class="note">${esc(F.yield.note)}</p>` : '') + flagsHtml(x.flags) + more(facts([
      ['Annual dividend', `${money(F.yield?.details?.annualizedRegularDividend)} per share`],
      ['Payout of free cash flow', pay?.fcfPayout != null ? pct(pay.fcfPayout, 0) : esc(pay?.fcfNote || '—')],
      ['Free cash flow', money(fcf?.fcfTTM)],
      ['Left after dividends', money(fcf?.cashAfterDividends)],
      ['Dividend growth', `1y ${pct(gr?.growth1y, 0)} · 3y ${pct(gr?.growth3y, 0)} · 5y ${pct(gr?.growth5y, 0)}`],
    ]));
  };
  const nowD = r?.top ? `${esc(r.top.name)} ranks first (${Math.round(r.top.score)}), followed by ${listNames(r.runnersUp.map((x) => esc(x.name)))}. A high yield alone is not enough: the score also checks that the dividend is affordable and has a long, growing history.` : 'No company currently meets the minimum score with complete data.';
  app.innerHTML = head('Income', 'Dividends', 'Companies that pay, can afford to pay, have the cash, have always paid, and keep raising it.')
    + explainer('Companies that pay shareholders regular cash, ranked by how much they pay, how safe the payment is, and how reliably it grows.', nowD, ['Dividend', 'Yield', 'Payout', 'Free cash flow', 'Track record'])
    + coverage(r) + (r?.top ? `<div class="grid3">${[r.top, ...r.runnersUp].map((x, i) => card(x, i, body(x))).join('')}</div>` : noPick(r))
    + rankingTable(r, [['Yield', (m) => pct(m.yield, 1)], ['Years paid', (m) => m.consecutiveYears ?? '—']])
    + ((r?.separate?.length || r?.nonPayers?.length) ? `<p class="muted small" style="margin-top:12px">Not ranked here: ${[...(r.separate || []).map((x) => `${esc(x.ticker)} (bank/REIT)`), ...(r.nonPayers || []).map((x) => `${esc(x.ticker)} (no dividend)`)].join(', ')}.</p>` : '');
}

async function viewEmerging() {
  const r = await get('/api/rankings/themes');
  const ev = (t) => `<table class="mini evtable"><thead><tr><th>Measure</th><th class="n">Value</th><th>Date</th><th>Publisher</th></tr></thead><tbody>${t.evidence.map((e) => `<tr><td>${e.url ? `<a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.metric)}</a>` : esc(e.metric)}${e.alsoReportedBy?.length ? ` <span class="muted small">(also reported by ${e.alsoReportedBy.map((x) => esc(x.publisher)).join(', ')}; counted once)</span>` : ''}</td><td class="n">${esc(Number(e.value).toLocaleString())} ${esc(e.unit)}</td><td>${fmtDate(e.date)}</td><td>${esc(e.publisher)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No sourced evidence yet</td></tr>'}</tbody></table>`;
  const comp = (c) => `<div class="comp"><div class="row"><a href="#/stock/${esc(c.ticker)}"><b>${esc(c.name)}</b></a><span class="muted">${esc(c.ticker)}</span></div>
      ${facts([['How it earns from this', esc(c.howEarns)], ['Next milestone', esc(c.milestone || 'Not set')], ['Main execution risk', esc(c.executionRiskNote || c.executionRisk?.text || 'Not set')], ['Exposure', c.exposure.pct != null ? esc(c.exposure.label) : 'Unknown — not verified from disclosures']])}
      <div class="chips"><span class="chip ${c.valuationRisk.level}">valuation risk ${c.valuationRisk.level}</span><span class="chip ${c.executionRisk.level}">execution risk ${c.executionRisk.level}</span></div>
      ${more(`<p class="small">${esc(c.valuationRisk.text)}. ${esc(c.executionRisk.text)}.</p><p class="small src">Sources: ${srcLinks(c.citations) || 'none'}</p>`)}</div>`;
  const fm = (t) => { const f = t.filingMentions; if (!f?.byYear) return '<span class="muted">not available</span>'; return Object.keys(f.byYear).sort().map((y) => `${y}: ${f.byYear[y]}${f.share?.[y] != null ? ` (${(f.share[y] * 100).toFixed(1)}% of 10-Ks)` : ''}`).join(' · '); };
  const th = (t) => `<div class="card theme ${t.rank === 1 ? 'top' : ''}">
    <div class="cardhead"><div><div class="place">${t.rank ? `Theme #${t.rank}` : 'Does not qualify'}${t.promoted ? ' · promoted from review queue' : ''}</div><h3>${esc(t.name)}</h3></div>${scoreBox(t.score)}</div>
    ${!t.qualifies ? `<p class="note">${esc(t.reason || 'Not enough evidence yet')}</p>` : ''}
    <p class="small"><b>${t.independentSources}</b> independent primary source(s), ${t.evidence.length} distinct event(s)${t.duplicatesCollapsed ? `, ${t.duplicatesCollapsed} repeat report(s) counted once` : ''}. Market size: ${t.tam?.usd && t.tam?.source ? money(t.tam.usd) : 'unknown until sourced'}.</p>
    ${ev(t)}
    <p class="small muted">SEC 10-K mentions (supporting signal only): ${fm(t)}</p>
    ${bars(t.factors)}
    <div class="comps">${t.companies.map(comp).join('')}</div>
    ${t.releases?.length ? more(`<h4>Related company releases</h4><ul class="tight small">${t.releases.map((x) => `<li>${esc(x.date)} ${esc(x.ticker)}: ${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a>` : esc(x.title)}</li>`).join('')}</ul>`) : ''}
    ${more(`<h4>Risks</h4><ul class="tight">${t.risks.map((x) => `<li>${esc(x.text)}</li>`).join('')}</ul>`)}</div>`;
  const q = (r?.list || []).filter((t) => t.qualifies);
  const queue = r?.reviewQueue || [];
  const nowE = q.length ? `${esc(q[0].name)} has the strongest documented evidence of demand right now.` : 'No theme has two independent, dated primary sources yet.';
  const err = STATE?.lastThemes?.error;
  app.innerHTML = head('3–10 years', 'Emerging industries', 'Growing industries and the public companies positioned to benefit, ranked by documented evidence. Updated weekly.')
    + explainer('A theme is ranked only when at least two independent publishers have reported dated, measured evidence (for example, gigawatts installed or prices paid). Reports of the same event count once. Mentions in SEC annual reports, adjusted for the number of reports filed, are shown as a supporting signal only. Market size and each company’s exposure stay unknown until a source supports a number.', nowE, ['Score', 'Exposure', 'Valuation', 'SEC filing'])
    + (err ? `<div class="flags"><span class="flag ${err.partial ? 'stale' : 'bad'}">Scan ${err.partial ? 'partly failed' : 'failed'} on ${esc(err.asOf)}: ${esc(err.errors.join('; ').slice(0, 300))}${err.partial ? '' : ` — showing verified results from ${esc(STATE.lastThemes.asOf)}`}</span></div>` : '')
    + (r?.counts ? `<div class="coverage"><span>Scan date <b>${fmtDate(r.asOf)}</b></span><span><b>${r.counts.eligible}</b> qualifying theme(s)</span><span><b>${r.counts.candidates}</b> candidate(s) in review</span></div>` : '')
    + (r?.list?.length ? r.list.map(th).join('') : noPick(r))
    + (queue.length ? `<section class="block"><h2>Review queue</h2><p class="muted small">Candidate themes surfaced by the weekly scan. A candidate is promoted only after it has two independent, dated primary sources — add them in config/themes.json.</p><div class="tablewrap"><table><thead><tr><th>Candidate</th><th>Status</th><th>10-K mentions (share of filings)</th><th class="n">Sources</th><th>Links</th></tr></thead><tbody>
      ${queue.map((c) => `<tr><td><b>${esc(c.name)}</b></td><td>${esc(c.status)}</td><td class="small">${fm(c)}${c.shareGrowth != null ? ` · change ${spct(c.shareGrowth, 0)}` : ''}</td><td class="n">${c.independentSources}</td><td class="small">${c.filingMentions?.url ? `<a href="${esc(c.filingMentions.url)}" target="_blank" rel="noopener">SEC search</a>` : ''}${(c.releases || []).slice(0, 2).map((x) => (x.url ? ` · <a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.ticker)} ${esc(x.date)}</a>` : '')).join('')}</td></tr>`).join('')}</tbody></table></div></section>` : '');
}

// ---------- market outlook ----------
function chartSpy(idx) {
  const h = idx?.history || [];
  if (h.length < 2) return '';
  const W = 800, H = 160, c = h.map((x) => x.c), lo = Math.min(...c), hi = Math.max(...c);
  const y = (v) => H - 8 - ((v - lo) / (hi - lo || 1)) * (H - 16);
  const d = c.map((v, i) => `${i ? 'L' : 'M'}${((i / (c.length - 1)) * W).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const line = (v, cls, lbl) => (v >= lo && v <= hi ? `<line x1="0" x2="${W}" y1="${y(v)}" y2="${y(v)}" class="${cls}"/><text x="${W - 4}" y="${y(v) - 4}" text-anchor="end" class="lbl">${lbl}</text>` : '');
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:160px"><path class="a" d="${d}L${W},${H}L0,${H}Z"/><path class="l" d="${d}"/>${line(idx.ma200, 'ma', '200-day avg')}</svg>
    <div class="muted small" style="display:flex;justify-content:space-between"><span>${fmtDate(h[0].d)}</span><span>${fmtDate(h.at(-1).d)}</span></div>`;
}
async function viewMarket() {
  const m = await get('/api/rankings/market');
  if (!m?.factors) { app.innerHTML = head('Market', 'Market conditions', '') + noPick(null, 'Press Refresh to build the market outlook.'); return; }
  const k = m.simple || {};
  const hr = (h, name) => !h?.similar ? '' : `<div class="card"><div class="place">Next ${name}</div>
    <div class="big2">${Math.round(h.similar.positive * 100)}%</div><div class="muted small">of similar past days were followed by a gain (median ${spct(h.similar.median)}).</div>
    ${facts([['10th–90th pct', `${spct(h.similar.worst10)} to ${spct(h.similar.best10)}`], ['Unconditional', `${Math.round(h.allDays.positive * 100)}% up, median ${spct(h.allDays.median)}`], ['Sample', `${h.similar.n} days, ${fmtDate(h.from)} – ${fmtDate(h.to)}`]])}</div>`;
  app.innerHTML = head('Market', 'Market conditions', `The state of the overall U.S. stock market as of ${fmtDate(m.asOf)}.`, m.demo ? '<span class="pill warn">Demo data</span>' : '')
    + `<div class="mlevel ${esc(k.tone || '')}"><div><div class="place">Overall</div><div class="lvl">${esc(k.level)}</div></div><p>${esc(k.headline)}</p></div>
    <div class="card" style="margin-top:14px"><dl class="plain">${(k.lines || []).map((l) => `<dt>${esc(l.topic)}</dt><dd>${esc(l.text)}</dd>`).join('')}
      ${k.next ? `<dt>What usually follows</dt><dd>${esc(k.next)}</dd>` : ''}</dl></div>
    ${m.index ? `<div class="card" style="margin-top:14px"><div class="place">S&P 500 over the past year</div>${chartSpy(m.index)}</div>` : ''}
    ${explainer('A summary of five widely followed indicators: price trend, how many stocks are participating, expected volatility, lending conditions and interest rates. It describes conditions today; it does not predict prices.', null, ['S&P 500', '200-day average', 'VIX', 'Credit spreads', 'Yield curve'])}
    <details class="pro"><summary>The numbers behind it</summary>
      <div class="cols2" style="grid-template-columns:1fr 1.3fr;align-items:start;margin-top:12px">
        <div class="card"><div class="cardhead"><div><div class="place">Indicator score</div><h3 class="outlook">${esc(m.label)}</h3></div>${scoreBox(m.score)}</div>
          ${bars(m.factors)}${facts(m.factors.map((f) => [esc(f.label), esc(f.detail)]))}
          <p class="muted small">${esc(m.coverage)}. Weights: trend 30, breadth 20, VIX 20, credit 15, curve 15. Constructive ≥ 65, Cautious ≤ 40.</p></div>
        <div>${m.index ? `<div class="kpis card"><div><b>${spct(m.index.r20)}</b><span>20d</span></div><div><b>${spct(m.index.r60)}</b><span>60d</span></div><div><b>${spct(m.index.drawdown)}</b><span>from 52w high</span></div><div><b>${num(m.index.ma50, 0)}</b><span>50d avg</span></div><div><b>${num(m.index.ma200, 0)}</b><span>200d avg</span></div></div>` : ''}
          ${m.history?.month ? `<h2 class="sub">Conditional base rates</h2><p class="muted small" style="margin-top:-4px">Condition: ${esc(m.history.month.condition)}.</p><div class="cols2">${hr(m.history.month, '21 trading days')}${hr(m.history.quarter, '63 trading days')}</div>` : ''}</div></div>
      <p class="muted small">Sources: ${(m.sources || []).map((x) => (x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.label)}</a>` : esc(x.label))).join(' · ')}. Base rates describe history, not a forecast.</p>
    </details>`;
}

// ---------- stock detail ----------
function priceChart(hist, range = 365) {
  if (!hist?.length) return '';
  const end = hist.at(-1).d, cut = new Date(new Date(end).getTime() - range * 864e5).toISOString().slice(0, 10);
  const full = hist, idx0 = Math.max(0, full.findIndex((x) => x.d >= cut));
  const h = full.slice(idx0);
  const maAt = (n, i) => { const j = idx0 + i; if (j + 1 < n) return null; let t = 0; for (let k = j - n + 1; k <= j; k++) t += full[k].c; return t / n; };
  const W = 900, H = 230, VH = 46, c = h.map((x) => x.c);
  const m50 = h.map((_, i) => maAt(50, i)), m200 = h.map((_, i) => maAt(200, i));
  const all = [...c, ...m50.filter(Boolean), ...m200.filter(Boolean)], lo = Math.min(...all), hi = Math.max(...all);
  const X = (i) => (i / (h.length - 1)) * W, Y = (v) => H - VH - 8 - ((v - lo) / (hi - lo || 1)) * (H - VH - 16);
  const path = (arr) => arr.map((v, i) => (v == null ? '' : `${arr[i - 1] == null ? 'M' : 'L'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`)).join('');
  const vmax = Math.max(...h.map((x) => x.v || 0)) || 1, bw = W / h.length;
  const vols = h.map((x, i) => `<rect x="${(X(i) - bw / 2).toFixed(1)}" y="${(H - (x.v / vmax) * VH).toFixed(1)}" width="${Math.max(bw - 0.5, 0.5).toFixed(1)}" height="${((x.v / vmax) * VH).toFixed(1)}" class="${i && x.c < h[i - 1].c ? 'vd' : 'vu'}"/>`).join('');
  return `<svg class="pchart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${vols}<path class="l" d="${path(c)}"/><path class="m50" d="${path(m50)}"/><path class="m200" d="${path(m200)}"/></svg>
    <div class="legend"><span><i class="lk"></i>Price</span><span><i class="l50"></i>50-day</span><span><i class="l200"></i>200-day</span><span class="muted">${fmtDate(h[0].d)} – ${fmtDate(end)} · low ${money(Math.min(...c))} · high ${money(Math.max(...c))}</span></div>`;
}
const x1 = (v, d = 1) => (v == null || !isFinite(v) ? '—' : `${Number(v).toFixed(d)}×`);
const stat = (label, value, hint) => `<div class="stat"${hint ? ` title="${esc(hint)}"` : ''}><span>${label}</span><b>${value}</b></div>`;
function scoreCompact(title, r) {
  if (!r || r.score == null) return `<div class="card"><div class="place">${title}</div><p class="muted small">${esc(r?.reason || 'Not scored')}</p></div>`;
  return `<div class="card"><div class="cardhead"><div class="place">${title}</div>${scoreBox(r.score)}</div>
    <p class="small ${r.qualifies ? 'ok' : 'muted'}">${r.qualifies ? `✓ Qualifies${r.rank ? ` · rank #${r.rank}` : ''}` : esc(shortReason(r.reason))}</p>${bars(r.factors)}
    ${more((r.factors || []).map((f) => `<div class="rulebox"><b>${esc(f.label)}</b> <span class="mono">${f.available === false ? 'n/a' : `${num(f.points, 1)}/${f.weight}`}</span><p class="rule">${esc(f.rule || '')}</p>${f.note ? `<p class="note">${esc(f.note)}</p>` : ''}<pre>${esc(JSON.stringify(f.details, null, 1))}</pre></div>`).join(''))}</div>`;
}
function inShort(s, A, d) {
  const P = A.price || {}, V = A.valuation || {}, G = A.growth || {}, F = A.fundamentals || [];
  const ttm = F.find((r) => r.period === 'TTM') || F.at(-1) || {};
  const parts = [];
  if (P.last != null) parts.push(`${esc(s.name)} shares closed at ${money(P.last)}${P.perf?.['1Y'] != null ? `, ${P.perf['1Y'] >= 0 ? 'up' : 'down'} ${Math.abs(Math.round(P.perf['1Y'] * 100))}% over the past year` : ''}${P.relPerf?.['1Y'] != null ? ` (${P.relPerf['1Y'] >= 0 ? 'ahead of' : 'behind'} the S&P 500 by ${Math.abs(Math.round(P.relPerf['1Y'] * 100))} points)` : ''}.`);
  if (P.vs200 != null) parts.push(P.vs200 >= 0 ? 'The price is above its 200-day average, so the longer-term trend is up.' : 'The price is below its 200-day average, so the longer-term trend is down.');
  if (ttm.revenue) parts.push(`Over the last 12 months the company had ${money(ttm.revenue)} in sales${G.revenue3y != null ? `, growing about ${Math.round(G.revenue3y * 100)}% a year over three years` : ''}${ttm.netMargin != null ? `, and kept ${Math.round(ttm.netMargin * 100)} cents of profit per dollar of sales` : ''}.`);
  if (V.pe) parts.push(`Investors pay about $${Math.round(V.pe)} for every $1 of yearly profit (a P/E of ${V.pe}).`);
  if (V.impliedGrowth != null && G.revenue3y != null) parts.push(V.impliedGrowth < G.revenue3y ? 'The current price assumes slower growth than the company has recently delivered.' : 'The current price assumes growth at least as fast as the company has recently delivered, so expectations are high.');
  const div = d.dividend?.factors?.find((f) => f.key === 'consistency')?.details;
  if (d.dividend?.category === 'ranked' && div) parts.push(`It pays a dividend and has done so for ${div.consecutiveYears} consecutive years${div.cuts?.length ? ', with at least one cut' : ' without a cut in the available data'}.`);
  const picks = [['short-term', d.short], ['long-term', d.long], ['dividend', d.dividend]].filter(([, r]) => r?.qualifies && r.rank && r.rank <= 3).map(([n]) => n);
  if (picks.length) parts.push(`It is currently a top-3 ${listNames(picks)} pick.`);
  return parts.length ? `<div class="explain"><div class="exrow"><span class="exlabel">In short</span><p>${parts.join(' ')}</p></div></div>` : '';
}
const ST_CLASS = { ok: 'good', empty: 'unknown', stale: 'warn', missing: 'bad', unavailable: 'bad', invalid: 'bad', rate_limited: 'bad' };
function inputsTable(inp) {
  if (!inp) return '<p class="muted small">No input metadata.</p>';
  const L = { prices: 'Prices', dividends: 'Dividends', financials: 'Fundamentals', dividendFinancials: 'Payout / coverage', balance: 'Balance sheet', marketCap: 'Market cap', catalysts: 'Filings & events' };
  return `<table class="mini"><thead><tr><th>Input</th><th>Status</th><th>As of</th><th>Source</th><th>Fetched</th></tr></thead><tbody>${Object.entries(inp).map(([k, v]) => `<tr title="${esc(v.note || '')}"><td>${esc(L[k] || k)}</td><td><span class="chip ${ST_CLASS[v.status] || 'unknown'}">${esc((v.status || '').replace('_', ' '))}${v.retained ? ' · retained' : ''}</span></td><td>${esc(v.observedAt || '—')}${v.basis === 'fiscal-year' ? ' (FY)' : ''}</td><td class="small">${esc(v.source || '—')}</td><td class="small muted">${v.fetchedAt ? esc(v.fetchedAt.slice(0, 16).replace('T', ' ')) : '—'}</td></tr>`).join('')}</tbody></table>`;
}
async function viewStock(t) {
  const d = await get(`/api/stock/${encodeURIComponent(t)}`);
  if (d.error) { app.innerHTML = `<div class="nopick"><h2>${esc(t)}</h2><p>${esc(d.error)}</p><a class="btn" href="#/watchlist">Open watchlist editor</a></div>`; return; }
  const s = d.snapshot, A = d.analytics || {}, P = A.price || {}, V = A.valuation || {}, Q = A.quality || {}, G = A.growth || {};
  const ch = P.perf?.['1D'];
  const rangePos = P.high52 && P.low52 ? Math.round(((P.last - P.low52) / (P.high52 - P.low52 || 1)) * 100) : null;
  const flags = [...(d.dividend?.flags || []), ...(d.long?.flags || [])].filter((f, i, a) => f.level !== 'info' && a.findIndex((x) => x.text === f.text) === i);
  const perfRow = (o) => ['1D', '1W', '1M', '3M', '6M', 'YTD', '1Y'].map((k) => `<td class="n">${o?.[k] === undefined ? '' : spct(o[k])}</td>`).join('');
  const relRow = ['1D', '1W', '1M', '3M', '6M', 'YTD', '1Y'].map((k) => `<td class="n">${P.relPerf?.[k] == null ? '' : spct(P.relPerf[k])}</td>`).join('');
  const sens = V.reverseDcf?.sensitivity || [];
  const fy = A.fundamentals || [];
  const frow = (label, key, fmt) => `<tr><td>${label}</td>${fy.map((r) => `<td class="n">${fmt(r[key])}</td>`).join('')}</tr>`;
  app.innerHTML = `
    <div class="shead">
      <div><div class="horizon">${esc(s.sector || '')} · ${esc(s.industry || '')}${s.demo ? ' · <span class="chip demo">demo data</span>' : ''}</div>
        <h1>${esc(s.name)} <span class="tkr">${esc(s.ticker)}</span></h1>
        <div class="pxline"><b>${money(P.last ?? s.price?.last)}</b> ${ch != null ? spct(ch, 2) : ''} <span class="muted small">close ${fmtDate(P.date || s.price?.date)}</span></div></div>
      <div>${VALUATION_ELIGIBLE.has(t) ? `<a class="btn" href="#/valuation/${esc(t)}">Analyze valuation</a> ` : ''}${d.inWatchlist ? '<span class="pill good">On watchlist</span>' : `<button class="btn" id="addwl">Add to watchlist</button>`}</div>
    </div>
    ${flagsHtml(flags)}
    ${inShort(s, A, d)}
    <div class="stats">
      ${stat('Market cap', money(V.marketCap))}${stat('Enterprise value', money(V.enterpriseValue))}${stat('P/E (TTM)', x1(V.pe))}${stat('EV / EBIT', x1(V.evEbit), 'Enterprise value ÷ TTM operating income')}
      ${stat('P / FCF', x1(V.pfcf))}${stat('FCF yield', pct(V.fcfYield))}${stat('Div. yield', pct(V.divYieldTTM, 2))}${stat('ROIC', pct(Q.roic), 'NOPAT ÷ (equity + debt − cash), 21% tax')}
      ${stat('Net debt / FCF', x1(Q.netDebtToFcf))}${stat('Beta (1Y)', num(P.beta), `vs SPY, ${P.n || 0} days`)}${stat('Vol (60d)', pct(P.vol60, 0))}${stat('RSI (14)', num(P.rsi14, 0))}
    </div>
    <div class="card"><div class="cardhead"><div class="place">Price</div><div class="seg" id="rng"><button data-r="91">3M</button><button data-r="182">6M</button><button data-r="365" class="on">1Y</button></div></div><div id="pc">${priceChart(s.price?.history)}</div>
      <div class="range52"><span>52-wk low ${money(P.low52)}</span><div class="rbar"><i style="left:${rangePos ?? 0}%"></i></div><span>high ${money(P.high52)}</span></div></div>

    <div class="cols3">
      <div class="card"><div class="place">Performance</div><table class="mini"><thead><tr><th></th><th class="n">1D</th><th class="n">1W</th><th class="n">1M</th><th class="n">3M</th><th class="n">6M</th><th class="n">YTD</th><th class="n">1Y</th></tr></thead>
        <tbody><tr><td>${esc(s.ticker)}</td>${perfRow(P.perf)}</tr><tr><td class="muted">vs SPY</td>${relRow}</tr></tbody></table>
        ${facts([['vs 50-day', spct(P.vs50)], ['vs 200-day', spct(P.vs200)], ['Trend', P.goldenCross == null ? '—' : P.goldenCross ? '50-day above 200-day (bullish)' : '50-day below 200-day (bearish)'], ['Max drawdown 1Y', spct(P.maxDrawdown1y)], ['Correlation to SPY', num(P.corr)], ['Avg $ volume (20d)', money(P.avgDollarVolume20d)]])}</div>
      <div class="card"><div class="place">Valuation</div>${facts([['P / Sales', x1(V.ps, 2)], ['EV / Sales', x1(V.evSales, 2)], ['Earnings yield', pct(V.earningsYield)], ['Net debt', money(V.netDebt)]])}
        <h4>Reverse DCF — implied ${V.reverseDcf?.years || 10}-yr FCF growth</h4>
        ${sens.length ? `<table class="mini"><thead><tr><th>Disc. rate \\ terminal g</th>${sens[0].cells.map((c) => `<th class="n">${pct(c.gt, 0)}</th>`).join('')}</tr></thead><tbody>${sens.map((row) => `<tr><td>${pct(row.r, 0)}</td>${row.cells.map((c) => `<td class="n ${Math.abs(row.r - V.reverseDcf.base.r) < 1e-9 && Math.abs(c.gt - V.reverseDcf.base.gt) < 1e-9 ? 'base' : ''}">${pct(c.g, 1)}</td>`).join('')}</tr>`).join('')}</tbody></table>
          <p class="muted small">Growth the current EV requires. Compare: revenue CAGR 3y ${pct(G.revenue3y)}, FCF CAGR 3y ${pct(G.fcf3y)}.</p>` : '<p class="muted small">Not computable (negative FCF or missing EV).</p>'}</div>
      <div class="card"><div class="place">Quality & balance sheet</div>${facts([['ROE', pct(Q.roe)], ['ROIC', pct(Q.roic)], ['Cash conversion', x1(Q.cashConversion, 2)], ['Capex / revenue', pct(Q.capexToRevenue)], ['Debt / equity', x1(Q.debtToEquity, 2)], ['Net debt / EBIT', x1(Q.netDebtToEbit)], ['Revenue CAGR 3y / 5y', `${pct(G.revenue3y)} / ${pct(G.revenue5y)}`], ['Net income CAGR 3y', pct(G.netIncome3y)]])}</div>
    </div>

    <div class="card" style="margin-top:14px"><div class="place">Financials (SEC filings)</div><div style="overflow-x:auto"><table class="fin"><thead><tr><th></th>${fy.map((r) => `<th class="n">${esc(r.period)}</th>`).join('')}</tr></thead><tbody>
      ${frow('Revenue', 'revenue', money)}${frow('  growth', 'revenueYoY', (v) => (v == null ? '' : spct(v)))}${frow('Gross margin', 'grossMargin', (v) => pct(v))}${frow('Operating margin', 'opMargin', (v) => pct(v))}
      ${frow('Net margin', 'netMargin', (v) => pct(v))}${frow('Net income', 'netIncome', money)}${frow('Operating cash flow', 'ocf', money)}${frow('Capex', 'capex', money)}
      ${frow('Free cash flow', 'fcf', money)}${frow('FCF margin', 'fcfMargin', (v) => pct(v))}${frow('Dividends paid', 'dividendsPaid', money)}${frow('Dividends / FCF', 'payoutFcf', (v) => pct(v, 0))}
    </tbody></table></div>${s.financials?.tagsUsed ? `<p class="muted small">XBRL: ${esc(Object.entries(s.financials.tagsUsed).map(([k, v]) => `${k}=${v}`).join('; '))}</p>` : ''}</div>

    <h2 class="sub">How it scores</h2>
    <div class="grid3">${scoreCompact('Short-term', d.short)}${scoreCompact('Long-term', d.long)}${scoreCompact('Dividend', d.dividend)}</div>

    <div class="cols2" style="margin-top:14px">
      <div class="card"><div class="place">Dividend per share by year (regular, split-adjusted)</div>${(A.dividendHistory || []).length ? `<div class="dbars">${A.dividendHistory.slice(-15).map((y, i, arr) => { const mx = Math.max(...arr.map((z) => z.dps)); return `<div title="${y.year}: ${num(y.dps, 3)}"><i style="height:${Math.round((y.dps / mx) * 100)}%"></i><span>${y.year.slice(2)}</span></div>`; }).join('')}</div>` : '<p class="muted small">No regular dividend.</p>'}
        ${more(`<table class="mini"><thead><tr><th>Ex-date</th><th class="n">Amount</th><th>Type</th></tr></thead><tbody>${(s.dividends || []).slice(-20).reverse().map((x) => `<tr><td>${esc(x.exDate)}</td><td class="n">${num(x.amount, 4)}</td><td class="small">${x.kind === 'special' ? 'special (excluded)' : x.synthetic ? 'from SEC annual' : 'regular'}</td></tr>`).join('')}</tbody></table>`)}</div>
      <div class="card"><div class="place">Events, filings & earnings</div>
        ${facts([['Last earnings', s.earnings?.last ? `${fmtDate(s.earnings.last.date)}${s.earnings.last.surprisePct != null ? ` · EPS surprise ${spct(s.earnings.last.surprisePct)}` : ''}` : '—'], ['Next earnings', s.earnings?.next ? `${fmtDate(s.earnings.next.date)} ${verChip(s.earnings.next.status || (s.earnings.next.confirmed ? 'confirmed' : 'estimated'))}` : '—']])}
        <p class="muted small">"Confirmed" means a company release or filing states the date. Provider dates are "Estimated" however close they are, and earn only partial credit.</p>
        <h4>Events used in the short-term score</h4>${eventList([...(d.short?.factors?.find((f) => f.key === 'catalyst')?.details?.upcoming || []), ...(d.short?.factors?.find((f) => f.key === 'developments')?.details?.events || [])])}
        ${(d.short?.factors?.find((f) => f.key === 'catalyst')?.details?.afterCutoff || []).length ? `<p class="muted small">Ignored (published after the ranking date): ${d.short.factors.find((f) => f.key === 'catalyst').details.afterCutoff.map((e) => esc(e.title)).join('; ')}</p>` : ''}
        ${more(`<h4>All recorded events</h4>${eventList((s.events || []).slice().sort((a, b) => ((a.publishedAt || '') < (b.publishedAt || '') ? 1 : -1)).slice(0, 15))}`)}
        <h4>Data inputs</h4>${inputsTable(s.inputs)}
        <h4>Sources</h4><ul class="tight small src">${(s.sources || []).map((x) => `<li>${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.label)}</a>` : esc(x.label)} <span class="muted">${esc(x.asOf || '')}</span></li>`).join('')}</ul></div>
    </div>`;
  $('#addwl')?.addEventListener('click', () => { location.hash = `#/watchlist?add=${s.ticker}`; });
  $('#rng')?.addEventListener('click', (e) => { const r = e.target.dataset.r; if (!r) return; $('#rng').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.target)); $('#pc').innerHTML = priceChart(s.price?.history, Number(r)); });
}

// ---------- changes / performance / watchlist / method ----------
async function viewChanges() {
  const { changes, refreshLog } = await get('/api/changes');
  const catName = { short: 'Short-term', long: 'Long-term', dividend: 'Dividend', themes: 'Themes', market: 'Market' };
  app.innerHTML = head('Monitoring', 'What changed', 'Daily changes in the rankings and the company events behind them.')
    + explainer('Each day the rankings are rebuilt and compared with the previous day. This feed lists what moved and why: a new top pick, a stock entering or leaving the top three, a large score change, or a company event such as an earnings report, dividend cut, major contract or late SEC filing.', null, ['Score', 'SEC filing'])
    + `<div class="cols2" style="grid-template-columns:2fr 1fr"><div class="card feed">${changes.length ? changes.map((c) => `<div class="item"><div class="when">${esc(c.asOf)}<br><span class="chip neutral">${catName[c.category]}</span></div><div>
        <div class="title">${c.ticker ? (c.category === 'themes' ? `<a class="tick" href="#/emerging">${esc(c.ticker)}</a>` : tk(c.ticker)) + ' ' : ''}${esc(c.title)}</div>
        ${c.drivers?.length ? `<div class="drivers">Drivers: ${c.drivers.map((x) => `${esc(x.label)} <span class="mono ${x.delta >= 0 ? 'pos' : 'neg'}">${x.delta > 0 ? '+' : ''}${x.delta}</span>`).join(' · ')}</div>` : ''}
        ${c.events?.length ? `<div class="drivers">Events: ${c.events.map((e) => `<span class="chip warn">${esc(e.type.replace(/_/g, ' '))}</span> ${e.url ? `<a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.title)}</a>` : esc(e.title)} ${verChip(e.verification)} <span class="muted small">${esc(e.publishedAt || '')}${e.source && !e.url ? ` · ${esc(e.source.label)}` : ''}</span>`).join('<br>')}</div>` : ''}
        ${c.contributions?.length ? `<div class="drivers">Score contribution: ${c.contributions.map((e) => `${esc(e.title)} ${pts(e.points)}${e.reason ? ` <span class="muted">(${esc(e.reason)})</span>` : ''}`).join(' · ')}</div>` : ''}
        ${c.explanation ? `<div class="expl"><span class="chip ${c.explanation.by === 'ai' ? 'ai' : 'rules'}">${c.explanation.by === 'ai' ? 'AI' : 'Rules'}</span> ${esc(c.explanation.text)}</div>` : ''}</div></div>`).join('')
        : `<p class="muted">No changes yet. Changes appear after the second refresh${STATE?.mode === 'demo' ? ' — in demo mode each Refresh advances the demo clock one trading day and scripted events (a dividend cut, a guidance raise, a major contract, a price shock, an earnings miss) fire on days 2–6.' : '.'}</p>`}</div>
      <div class="card"><h4 style="margin-top:0">Refresh log</h4><table><tbody>${refreshLog.map((x) => `<tr><td class="mono">${esc(x.asOf)}</td><td>${esc(x.kind)}</td><td class="muted" style="font-size:12px">${esc(x.reason)}${x.failed ? ` <span class="neg">failed: ${esc(x.failed)}</span>` : ''}</td><td class="n">${x.changes}</td></tr>`).join('')}</tbody></table></div></div>`;
}

async function viewPerformance() {
  const { picks, summary, windows, convention, mode } = await get('/api/picks');
  const name = { short: 'Short-term', long: 'Long-term', dividend: 'Dividend' };
  const stChip = { locked: ['Entry recorded', 'good'], pending: ['Pending', 'unknown'], legacy: ['Saved by earlier version', 'unknown'], unverified: ['Entry not verifiable', 'warn'] };
  const wcell = (w) => (!w ? '' : w.available ? `${spct(w.excess)}<div class="muted small">${spct(w.stockReturn)} vs ${spct(w.spyReturn)}</div>` : `<span class="muted small" title="${esc(w.reason || '')}">${w.pending ? `matures ${fmtDate(w.end)}` : 'unavailable'}</span>`);
  const sumCard = (cat) => `<div class="card"><div class="place">${name[cat]}</div><table class="mini"><thead><tr><th>Window</th><th class="n">Measured</th><th class="n">Beat SPY</th><th class="n">Avg. vs SPY</th></tr></thead><tbody>
    ${(summary?.[cat] || []).map((x) => `<tr><td>${esc(x.window)}</td><td class="n">${x.n}</td><td class="n">${x.n ? `${x.beat} of ${x.n}` : '—'}</td><td class="n">${spct(x.avgExcess)}</td></tr>`).join('')}</tbody></table></div>`;
  const table = (cat) => { const rows = picks.filter((p) => p.category === cat); if (!rows.length) return ''; const ws = windows[cat].map(([k]) => k);
    return `<section class="block"><h2>${name[cat]} picks</h2><div class="tablewrap"><table><thead><tr><th>Published</th><th>Stock</th><th>Entry</th><th class="n">Since entry vs S&P 500</th>${ws.map((k) => `<th class="n">${k}</th>`).join('')}<th>Status</th></tr></thead><tbody>
      ${rows.map((p) => { const [t, c] = stChip[p.entry?.status] || [p.entry?.status, 'unknown']; return `<tr><td>${fmtDate(p.published)}</td><td><a class="stock" href="#/stock/${esc(p.ticker)}"><b>${esc(p.ticker)}</b> <span>${esc(p.name || '')}</span></a></td>
        <td class="small">${p.entry?.price ? `${money(p.entry.price)} on ${fmtDate(p.entry.date)}${p.entry.spyPrice ? `<div class="muted">SPY ${money(p.entry.spyPrice)}</div>` : ''}` : `<span class="muted">close on ${fmtDate(p.entry?.targetDate)}</span>`} <span class="chip ${c}" title="${esc(p.entry?.note || '')}">${esc(t)}</span></td>
        <td class="n">${p.sinceEntry?.available ? `${spct(p.sinceEntry.excess)}<div class="muted small">${spct(p.sinceEntry.stockReturn)} vs ${spct(p.sinceEntry.spyReturn)} to ${fmtDate(p.sinceEntry.end)}</div>` : `<span class="muted small">${esc(p.sinceEntry?.reason || '—')}</span>`}</td>
        ${ws.map((k) => `<td class="n">${wcell(p.windows?.[k])}</td>`).join('')}
        <td>${p.inRankings ? 'Still ranked' : '<span class="muted">Dropped out (kept)</span>'}</td></tr>`; }).join('')}</tbody></table></div></section>`; };
  app.innerHTML = head('Track record', 'How past picks did', `Every ${mode} pick is saved with its date and reasoning and measured against the S&P 500 (SPY) over the same sessions. Picks stay here after they leave the rankings.`)
    + explainer(esc(convention), picks.length ? null : 'No picks yet. A pick starts being measured at the close of the next trading session after it is published.', ['S&P 500', 'Dividend'])
    + `<div class="sumgrid">${['short', 'long', 'dividend'].map(sumCard).join('')}</div>`
    + ['short', 'long', 'dividend'].map(table).join('')
    + (mode === 'live' ? '<p class="muted small">Demo picks are stored separately and never appear in live results.</p>' : '<p class="muted small">These are demo picks on synthetic data. Live picks are stored separately.</p>');
}

async function viewSources() {
  const d = await get('/api/sources');
  const cnt = (k) => d.rows.filter((r) => r.inputs?.[k]?.status === 'ok').length;
  const keys = ['prices', 'dividends', 'financials', 'dividendFinancials', 'balance', 'marketCap', 'catalysts'];
  const L = { prices: 'Prices', dividends: 'Dividends', financials: 'Fundamentals', dividendFinancials: 'Payout', balance: 'Balance sheet', marketCap: 'Market cap', catalysts: 'Events' };
  app.innerHTML = head('Data', 'Sources and data checks', `Where every input comes from, how current it is, and whether it passed validation. Market date ${fmtDate(d.asOf)}.`)
    + explainer('A stock is only eligible for a ranking when the inputs that ranking needs are present and current. "Empty" means the provider answered and has no records (for example, a company that pays no dividend). "Rate limited", "unavailable" or "invalid" mean the data could not be checked, so the stock is excluded rather than assumed to be fine. "Retained" means today’s request failed and the last good value is shown with its original date.', null, [])
    + `<div class="coverage"><span>Benchmark SPY: <b>${esc(d.benchmark.status || '—')}</b>, last bar ${fmtDate(d.benchmark.lastBar)}</span>${keys.map((k) => `<span>${L[k]}: <b>${cnt(k)}</b>/${d.rows.length} ok</span>`).join('')}</div>
    <div class="cols2" style="grid-template-columns:2fr 1fr;align-items:start"><div class="tablewrap"><table><thead><tr><th>Stock</th>${keys.map((k) => `<th>${L[k]}</th>`).join('')}</tr></thead><tbody>
      ${d.rows.map((r) => `<tr><td>${tk(r.ticker)}</td>${keys.map((k) => { const v = r.inputs?.[k]; return `<td title="${esc([v?.source, v?.note].filter(Boolean).join(' — '))}">${v ? `<span class="chip ${ST_CLASS[v.status] || 'unknown'}">${esc(v.status.replace('_', ' '))}${v.retained ? '*' : ''}</span><div class="muted small">${esc(v.observedAt || '')}</div>` : '—'}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div>
      <div class="card"><div class="place">Sector ETFs (short-term benchmarks)</div><table class="mini"><tbody>${Object.entries(d.sectors).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v.etf || '')}</td><td><span class="chip ${ST_CLASS[v.status] || 'unknown'}">${esc(v.status || '—')}</span></td><td class="small">${fmtDate(v.lastBar)}</td></tr>`).join('')}</tbody></table>
      <p class="muted small">* retained from an earlier refresh. Hover a cell for its source and notes. Live sources: SEC EDGAR (financials, filings), FMP / Nasdaq.com / Yahoo (prices, dividends), FRED (macro).</p></div></div>`;
}

async function viewWatchlist(params) {
  const [st, cfg] = [STATE, await get('/api/config')];
  const wl = st.coverage.watchlist;
  app.innerHTML = head('Universe', 'Watchlist', `The ${wl.length} companies the rankings choose from.`)
    + explainer('Add or remove companies here. Every ranking only considers stocks on this list, except Emerging industries, which follows its own wider list. Changes take effect immediately; a newly added company gets its data at the next refresh. Banks and REITs (real-estate companies) are scored differently, so mark them with the right type.', null, [])
    + `<div class="card" style="margin-bottom:14px"><form class="inline" id="addform">
        <label>Ticker<input name="ticker" required maxlength="10" value="${esc(params.get('add') || '')}" style="text-transform:uppercase"></label>
        <label>Name<input name="name" placeholder="optional"></label>
        <label>Sector<select name="sector" required>${cfg.sectors.map((s) => `<option>${esc(s)}</option>`).join('')}</select></label>
        <label>Type<select name="type"><option value="operating">Operating company</option><option value="bank">Bank</option><option value="reit">REIT</option><option value="insurance">Insurance</option></select></label>
        <label>Peers<input name="peers" placeholder="e.g. KO, PEP"></label>
        <button class="btn">Add</button><button type="button" class="btn ghost" id="resetwl">Reset to default list</button></form></div>
      <div class="tablewrap"><table><thead><tr><th>Ticker</th><th>Name</th><th>Sector</th><th>Type</th><th></th></tr></thead><tbody>
      ${wl.map((w) => `<tr><td>${tk(w.ticker)}</td><td>${esc(w.name)}</td><td>${esc(w.sector)}</td><td>${esc(w.type)}</td><td class="n"><button class="btn ghost small" data-rm="${esc(w.ticker)}">Remove</button></td></tr>`).join('')}</tbody></table></div>`;
  const done = async (r) => { if (r.error) return toast(r.error); toast('Watchlist saved and re-scored'); await loadStatus(); route(); };
  $('#addform').addEventListener('submit', async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); done(await post('/api/watchlist', { action: 'add', ...f })); });
  $('#resetwl').addEventListener('click', async () => done(await post('/api/watchlist', { action: 'reset', ticker: 'X' })));
  app.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', async () => done(await post('/api/watchlist', { action: 'remove', ticker: b.dataset.rm }))));
}

async function viewMethod() {
  const { scoring, defaults, overrides } = await get('/api/config');
  const names = { dividend: 'Dividend picks', longTerm: 'Long-term pick', shortTerm: 'Short-term pick', themes: 'Emerging themes' };
  const ranks = { short: 'shortTerm', long: 'longTerm', dividend: 'dividend' };
  const ex = {};
  for (const [k, v] of Object.entries(ranks)) { const r = await get(`/api/rankings/${k}`); ex[v] = r?.top || null; }
  const th = await get('/api/rankings/themes'); ex.themes = th?.list?.[0] || null;
  const rules = (cat) => (ex[cat]?.factors || []).map((f) => `<li><b>${esc(f.label)}</b>: ${esc(f.rule)}</li>`).join('');
  app.innerHTML = head('Method', 'How the scores work', 'Every score comes from fixed, published rules. Nothing is decided by opinion or by AI.')
    + explainer('Each ranking combines several factors. Each factor earns points between zero and its weight, based on a measurable number (for example, dividend yield between 0% and 5%). The points add up to a score out of 100. You can change how much each factor counts using the sliders; the rankings update immediately.', null, ['Score'])
    + Object.keys(names).map((cat) => `<div class="card" style="margin-bottom:14px"><div class="cardhead"><h3>${names[cat]}</h3><span class="muted">min score ${scoring[cat].minScore}${overrides[cat] ? ' · <span class="chip warn">custom weights</span>' : ''}</span></div>
      <form class="weights" data-cat="${cat}">${Object.entries(scoring[cat].weights).map(([k, v]) => `<div class="w"><span>${esc(k)} <span class="muted">(default ${defaults[cat].weights[k]})</span></span><input type="range" min="0" max="50" value="${v}" name="${k}"><input type="number" min="0" max="100" value="${v}" data-n="${k}"></div>`).join('')}
        <div><button class="btn small">Save & re-score</button> <button type="button" class="btn ghost small" data-reset="${cat}">Reset defaults</button></div></form>
      ${rules(cat) ? `<h4>Rules</h4><ul class="tight">${rules(cat)}</ul>` : ''}
      ${cat === 'dividend' ? `<p class="rule">Eligible: nonfinancial operating companies paying a regular dividend. Required data: yield, payout, FCF, consistency. Banks, REITs and insurers are listed separately until sector metrics exist. Special dividends are excluded only when the data labels them special.</p>` : ''}
      ${cat === 'longTerm' ? `<p class="rule">Dividend bonus: +${scoring.longTerm.dividendBonusMax} pts max, only when the dividend score ≥ ${scoring.longTerm.dividendBonusMinScore}; non-payers are not penalized. Required: ${scoring.longTerm.minAnnualYears} fiscal years of revenue, operating income and cash flow, plus market cap.</p>` : ''}
      ${cat === 'shortTerm' ? `<p class="rule">Hard filters: ≥ ${scoring.shortTerm.minHistoryDays} days of prices, ≥ $${scoring.shortTerm.minDollarVolume / 1e6}M average daily dollar volume. Extended-move penalty −${scoring.shortTerm.rules.extended.penalty} pts when the stock is up > ${scoring.shortTerm.rules.extended.ret20Above * 100}% in 20 days and > ${scoring.shortTerm.rules.extended.relAbove * 100}pp vs sector, or > ${scoring.shortTerm.rules.extended.above50dma * 100}% above its 50-day average.</p>` : ''}
      ${cat === 'themes' ? `<p class="rule">Themes need ≥ ${scoring.themes.minIndependent} independent, dated primary sources (reports of the same event count once). SEC mention share is a supporting signal only. Market size and company exposure stay "Unknown" until a source is added.</p>` : ''}</div>`).join('');
  app.querySelectorAll('form.weights').forEach((f) => {
    f.querySelectorAll('input[type=range]').forEach((r) => r.addEventListener('input', () => { f.querySelector(`[data-n="${r.name}"]`).value = r.value; }));
    f.querySelectorAll('input[type=number]').forEach((n) => n.addEventListener('input', () => { f.querySelector(`[name="${n.dataset.n}"]`).value = n.value; }));
    f.addEventListener('submit', async (e) => { e.preventDefault(); const w = {}; f.querySelectorAll('input[type=number]').forEach((n) => (w[n.dataset.n] = Number(n.value))); const r = await post('/api/weights', { category: f.dataset.cat, weights: w }); toast(r.error || 'Weights saved — rankings re-scored'); route(); });
    f.querySelector('[data-reset]').addEventListener('click', async () => { await post('/api/weights', { category: f.dataset.cat, reset: true }); toast('Defaults restored'); route(); });
  });
}

// ---------- router ----------
async function route() {
  const [p, qs] = (location.hash.slice(1) || '/short').split('?');
  const params = new URLSearchParams(qs || '');
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#${p}`));
  try {
    if (!STATE) { await loadStatus(); await loadValuationEligible(); }
    if (p === '/short') await viewShort();
    else if (p === '/long') await viewLong();
    else if (p === '/emerging') await viewEmerging();
    else if (p === '/dividends') await viewDividends();
    else if (p === '/market') await viewMarket();
    else if (p === '/changes') await viewChanges();
    else if (p === '/performance') await viewPerformance();
    else if (p === '/watchlist') await viewWatchlist(params);
    else if (p === '/method') await viewMethod();
    else if (p === '/sources') await viewSources();
    else if (p === '/valuation') await viewValuation(null);
    else if (p.startsWith('/valuation/')) await viewValuation(decodeURIComponent(p.slice(11)).toUpperCase());
    else if (p.startsWith('/stock/')) await viewStock(decodeURIComponent(p.slice(7)).toUpperCase());
    else await viewShort();
  } catch (e) { app.innerHTML = `<div class="nopick"><h2>${STATIC && /snapshot/.test(e.message) ? 'Not in this snapshot' : 'Something went wrong'}</h2><p class="muted">${esc(e.message)}</p></div>`; console.error(e); }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
$('#jump').addEventListener('submit', (e) => { e.preventDefault(); const v = $('#jump-input').value.trim().toUpperCase(); if (v) location.hash = `#/stock/${v}`; $('#jump-input').value = ''; });
if (STATIC) $('.refresh').hidden = true;
$('#refresh-btn').addEventListener('click', () => { $('#refresh-menu').hidden = !$('#refresh-menu').hidden; });
document.addEventListener('click', (e) => { if (!e.target.closest('.refresh')) $('#refresh-menu').hidden = true; });
$('#refresh-menu').addEventListener('click', async (e) => {
  const scope = e.target.dataset.scope; if (!scope) return;
  $('#refresh-menu').hidden = true; const b = $('#refresh-btn'); b.disabled = true; b.textContent = 'Refreshing…';
  const r = await post('/api/refresh', { scope });
  b.disabled = false; b.textContent = 'Refresh';
  toast(r.error ? `Refresh failed: ${r.error}` : r.busy ? `Already running: ${r.running}` : r.failed ? `Refresh failed (${r.failed}) — kept rankings from ${r.asOf}` : `Refreshed — as of ${r.asOf}, ${r.changes} change(s)`);
  await loadStatus(); route();
});
route();
