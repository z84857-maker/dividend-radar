// Dividend Radar dashboard — vanilla JS, hash routing, renders JSON from the local API.
// Presentation only: every number shown here comes from the API; this file never re-scores or re-derives financial results.
const $ = (s) => document.querySelector(s);
const readOnly = document.documentElement?.hasAttribute('data-static');
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ok = Number.isFinite;
const MINUS = '−';
const pct = (x, d = 1) => (ok(x) ? `${x < 0 ? MINUS : ''}${Math.abs(x * 100).toFixed(d)}%` : '—');
const spct = (x, d = 1) => (ok(x) ? `<span class="${x >= 0 ? 'pos' : 'neg'}">${x >= 0 ? '+' : MINUS}${Math.abs(x * 100).toFixed(d)}%</span>` : '—');
const money = (x) => { if (!ok(x)) return '—'; const a = Math.abs(x), s = x < 0 ? MINUS : ''; return a >= 1e12 ? `${s}$${(a / 1e12).toFixed(2)}T` : a >= 1e9 ? `${s}$${(a / 1e9).toFixed(1)}B` : a >= 1e6 ? `${s}$${(a / 1e6).toFixed(0)}M` : `${s}$${a.toFixed(2)}`; };
// Reuse formatters when a ticker has many years of payments.
const shareAmount = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const perShare = x => ok(x) ? `${x < 0 ? MINUS : ''}$${shareAmount.format(Math.abs(x))}` : '—';
const calendarDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const fmtDate = (d) => { if (!d) return '—'; const s = String(d).slice(0, 10); const t = new Date(`${s}T12:00:00`); return isNaN(t) ? esc(d) : calendarDate.format(t); };
const fmtStamp = (iso) => { if (!iso) return '—'; const t = new Date(iso); return isNaN(t) ? esc(iso) : t.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }) + ' ET'; };
const tk = (t) => `<a class="stock" href="#/stock/${esc(t)}"><b>${esc(t)}</b></a>`;

class ApiError extends Error { constructor(msg, status, body) { super(msg); this.status = status; this.body = body; } }
async function get(u) {
  const requestPage = seq;
  let r;
  try { r = await fetch(readOnly ? '.' + u + '.json' : u); } catch { throw new ApiError('Could not reach the Dividend Radar server. Check that it is still running.', 0); }
  const body = await r.json().catch(() => null);
  if (requestPage !== seq) throw new Error('Navigation changed');
  if (!r.ok) throw new ApiError(body?.error || `The server answered ${r.status}.`, r.status, body);
  if (body == null && u !== '/api/rankings/dividend') throw new ApiError('Missing response data.', r.status);
  return body;
}
async function post(u, b) {
  if (readOnly) return { error: 'This website is read-only.' };
  try {
    const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    const result = await r.json().catch(() => null);
    if (!r.ok || !result) return { error: result?.error || `The server answered ${r.status}.` };
    return result;
  } catch { return { error: 'Could not reach the Dividend Radar server.' }; }
}
function toast(msg) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = msg; $('#toasts').append(d); setTimeout(() => d.remove(), 4500); }
const announce = (msg) => { const a = $('#announce'); a.textContent = ''; setTimeout(() => { a.textContent = msg; }, 30); };

let STATE = null;
async function loadStatus() {
  STATE = await get('/api/state');
  $('#demo-banner').hidden = STATE.mode !== 'demo';
  const ce = $('#config-error'); ce.hidden = !STATE.configError; ce.textContent = STATE.configError ? `Configuration error: ${STATE.configError}` : '';
  const L = STATE.lastDaily;
  $('#statusline').innerHTML = [
    `<span class="mode ${STATE.mode === 'demo' ? 'demo' : ''}">${STATE.mode === 'demo' ? 'Demo data' : 'Live data'}</span>`,
    `<span>Ranking closes as of <b>${fmtDate(L?.asOf)}</b></span>`,
    L ? `<span>Updated ${fmtStamp(STATE.updates?.at || L.at)}</span>` : '<span>Not refreshed yet</span>',
    STATE.updates ? `<span>Market ${STATE.updates.open ? 'open' : 'closed'} at update</span>` : '',
    ...(STATE.staleness || []).map((x) => `<span class="warn">${esc(x)}</span>`),
    readOnly ? '<span>Read-only snapshot</span>' : '',
    STATE.busy ? '<span class="warn">Refreshing…</span>' : '',
  ].join('');
}

// ---------- plain-English helpers ----------
const GLOSSARY = {
  'Score': 'A 0–100 rating built from fixed rules. Higher is better. A stock needs a minimum score and complete data to be picked.',
  'S&P 500': 'An index of 500 large U.S. companies, the standard measure of how the overall U.S. stock market is doing.',
  'Free cash flow': 'Cash a company has left after paying to run and maintain the business. It funds dividends, buybacks and debt repayment.',
  'Dividend': 'Cash a company pays its shareholders, usually every quarter.',
  'Yield': 'The yearly dividend as a percentage of the share price. A 3% yield pays $3 a year per $100 invested.',
  'Payout': 'The share of profit paid out as dividends. Very high payouts can be hard to sustain.',
  'Track record': 'Consecutive calendar years with a regular payment. Cuts and suspensions reduce the score separately.',
  'Ex-dividend date': 'You must own the shares before this date to receive the next payment.',
  'SEC filing': 'Official reports companies must file with the U.S. Securities and Exchange Commission, such as quarterly results.',
};
const terms = (list) => (list.length ? `<details class="terms"><summary>Key terms</summary><dl>${list.map((t) => `<dt>${esc(t)}</dt><dd>${esc(GLOSSARY[t] || '')}</dd>`).join('')}</dl></details>` : '');
const listNames = (arr) => arr.length <= 1 ? (arr[0] || '') : `${arr.slice(0, -1).join(', ')} and ${arr.at(-1)}`;
function head(title, lede = '', right = '', crumb = '') {
  return `<div class="pagehead"><div>${crumb}<h1 tabindex="-1">${title}</h1>${lede ? `<p class="lede">${lede}</p>` : ''}</div>${right ? `<div>${right}</div>` : ''}</div>`;
}
const stateBox = (title, body, actions = '', cls = '') => `<div class="state ${cls}"><h2>${title}</h2>${body}${actions ? `<div class="actions">${actions}</div>` : ''}</div>`;
const wrapTable = (label, inner, extra = '', cls = '') => `<div class="tablewrap" role="region" aria-label="${esc(label)}" tabindex="0"><table class="${cls}"><caption class="sr-only">${esc(label)}</caption>${inner}</table>${extra}</div>`;
const showAllBtn = (n, what) => `<button type="button" class="showall" data-showall aria-expanded="false">Show all ${n} ${what}</button>`;

// ---------- dividend pieces ----------
const FACTOR_NAME = { yield: 'Yield', payout: 'Payout', fcf: 'Free cash flow', consistency: 'Track record', growth: 'Dividend growth' };
function bars(factors) {
  return `<ul class="bars">${(factors || []).map((f) => {
    const w = f.weight, na = f.available === false || !ok(f.points) || !ok(w), frac = na || !w ? 0 : f.points / w;
    const pts = na ? 'n/a' : `${f.points} / ${w}`;
    return `<li class="bar ${na ? 'na' : ''}" title="${esc(f.rule?.replace(', split-adjusted:', ':') || '')}"><span class="label">${esc(f.label)}</span>
      <span class="track" aria-hidden="true"><span class="fill ${frac >= 0.7 ? 'hi' : frac < 0.35 ? 'lo' : ''}" style="width:${Math.round(frac * 100)}%"></span></span>
      <span class="pts"><span class="sr-only">${na ? 'not available' : `${f.points} of ${w} points`}</span><span aria-hidden="true">${pts}</span></span></li>`;
  }).join('')}</ul>`;
}
const FLAG_CLS = { bad: 'bad', missing: 'bad', warn: 'warn', stale: 'warn', info: 'info' };
const flagsHtml = (flags) => { const f = (flags || []).filter((x) => x.level !== 'info'); return f.length ? `<div class="flags">${f.map((x) => `<span class="chip ${FLAG_CLS[x.level] || 'warn'}">${esc(x.text)}</span>`).join('')}</div>` : ''; };
function driverText(d) {
  return ({ 'higher dividend': 'dividend raised', 'lower share price': 'price fell', 'lower dividend': 'dividend cut', 'higher share price': 'price rose' })[d]
    || (d.startsWith('both (higher') ? 'dividend raised and price fell' : d.startsWith('both (lower') ? 'dividend cut and price rose' : d);
}
function parts(x) {
  const F = Object.fromEntries((x.factors || []).map((f) => [f.key, f]));
  return { F, pay: F.payout?.details, fcf: F.fcf?.details, con: F.consistency?.details, gr: F.growth?.details, yd: F.yield?.details, at: F.yield?.details?.attribution };
}
const fig = (label, value, detail = '') => `<div class="fig"><dt>${label}</dt><dd><span class="v">${value}</span>${detail ? `<span class="d">${detail}</span>` : ''}</dd></div>`;
const na = '<span class="na">Unavailable</span>';
function yieldFig(F, at) {
  const v = F.yield?.value;
  const d = !at?.driver || !ok(at.prevYield) || !ok(at.change) ? '' : at.driver !== 'little changed' ? `${at.change >= 0 ? 'Up' : 'Down'} from ${pct(at.prevYield, 1)}: ${esc(driverText(at.driver))}` : `Little changed from ${pct(at.prevYield, 1)}`;
  return fig('Yield', ok(v) ? pct(v, 1) : na, d);
}
const payoutFig = (pay) => fig('Payout of profit', ok(pay?.earningsPayout) ? pct(pay.earningsPayout, 0) : na, ok(pay?.fcfPayout) ? `${pct(pay.fcfPayout, 0)} of free cash flow` : esc(pay?.fcfNote || pay?.earningsNote || ''));
const yearsFig = (con) => fig('Years paid', ok(con?.consecutiveYears) ? `${con.consecutiveYears}<small>yrs</small>` : na, con?.cuts?.length ? `<span class="neg">Cut ${fmtDate(con.cuts.at(-1).date)}</span>` : con?.suspensions?.length ? `<span class="neg">Resumed ${fmtDate(con.suspensions.at(-1).resumed)}</span>` : con?.cuts ? 'No recorded cuts' : '');
function growthFig(gr) {
  const g = gr?.growth5y ?? gr?.growth3y ?? gr?.growth1y;
  return fig('Dividend growth', ok(g) ? `${spct(g, 1)}<small>/yr</small>` : na, ok(g) ? `${ok(gr?.growth5y) ? '5' : ok(gr?.growth3y) ? '3' : '1'}-year CAGR` : '');
}
function card(x, i) {
  const { F, pay, con, gr, at } = parts(x);
  return `<article class="card pick ${i === 0 ? 'first' : ''}" aria-labelledby="pick-${esc(x.ticker)}">
    <div class="rankline"><span>${i === 0 ? '<b>Top-ranked on your watchlist</b>' : `Ranked #${i + 1}`}</span><span class="scoretag">Score <b>${x.score == null ? '—' : x.score}</b> / 100</span></div>
    <h3 id="pick-${esc(x.ticker)}"><a href="#/stock/${esc(x.ticker)}">${esc(x.name)}</a></h3>
    <div class="sub meta"><span>${esc(x.ticker)}</span>${x.industry || x.sector ? `<span>${esc(x.industry || x.sector)}</span>` : ''}</div>
    ${x.factors?.length ? `<dl class="figs">${yieldFig(F, at)}${payoutFig(pay)}${yearsFig(con)}${growthFig(gr)}</dl>` : ''}
    ${x.thesis ? `<p class="summary">${esc(x.thesis.text)}</p>` : ''}
    ${F.yield?.note ? `<p class="note">${esc(F.yield.note)}</p>` : ''}
    ${flagsHtml(x.flags)}
    ${x.factors?.length ? `<details class="more"><summary>Score breakdown</summary><p class="bars-title"><span>Factor</span><span>Points</span></p>${bars(x.factors)}</details>` : ''}
  </article>`;
}
function shortReason(r) {
  if (!r) return '';
  if (/below minimum/.test(r)) return 'Below minimum score';
  if (/stale/.test(r)) return r.replace(/\s*\(.*$/, '');
  if (/rate limited|unavailable|invalid/.test(r)) return r.replace(/\s*\(.*$/, '').slice(0, 48);
  if (/Late .* notice/.test(r)) return 'Late SEC filing, on hold';
  if (/Missing|missing/.test(r)) return 'Missing data';
  if (/separately|don't apply/.test(r)) return 'Bank or REIT, not scored here';
  if (/Illiquid/.test(r)) return 'Too illiquid';
  return r.length > 40 ? r.slice(0, 40) + '…' : r;
}
function coverage(r) {
  const c = r?.counts;
  if (!c) return '';
  const reasons = c.reasons || [];
  return `<div class="coverage"><span>Market date <b>${fmtDate(r.marketDate || r.asOf)}</b></span><span><b>${c.scanned}</b> scanned</span><span><b>${c.eligible}</b> passed data checks</span><span><b>${c.excluded}</b> excluded</span>${c.belowMinScore != null ? `<span><b>${c.belowMinScore}</b> below minimum score</span>` : ''}
    ${reasons.length ? `<details class="why"><summary>Why stocks were excluded</summary><ul class="small">${reasons.map((x) => `<li>${esc(x.reason)}: ${x.count} (${(x.tickers || []).slice(0, 8).map(esc).join(', ')}${x.tickers?.length > 8 ? '…' : ''})</li>`).join('')}</ul></details>` : ''}</div>`;
}
function rankingTable(r) {
  if (!r?.table?.length) return '';
  const status = (x) => x.qualifies ? '<span class="ok">Qualifies</span>' : x.excluded ? `<span class="muted" title="${esc((x.exclusions || []).join('; '))}">Excluded: ${esc(shortReason(x.exclusions?.[0] || x.reason || 'See details'))}</span>` : `<span class="muted">${esc(shortReason(x.reason))}</span>`;
  const row = (x) => { const m = x.metrics || {}; const s = x.score;
    return `<tr class="${x.qualifies ? '' : 'dim'}"><td class="rk">${x.rank ?? ''}</td>
      <th scope="row"><a class="stock" href="#/stock/${esc(x.ticker)}"><b>${esc(x.ticker)}</b><span>${esc(x.name)}</span></a></th>
      <td class="n yield">${pct(m.yield, 1)}</td><td class="n">${pct(m.payoutEarnings, 0)}</td><td class="n">${m.consecutiveYears ?? '—'}</td><td class="n">${spct(m.growth5y, 1)}</td>
      <td class="n"><span class="score-cell"><span class="sbar" aria-hidden="true"><i style="width:${Math.max(0, Math.min(100, s ?? 0))}%"></i></span>${s == null ? '—' : s}</span></td>
      <td class="status-cell">${status(x)}</td></tr>`; };
  const top = r.table.slice(0, 10), rest = r.table.slice(10);
  const thead = `<thead><tr><th scope="col" class="rk"><span class="sr-only">Rank</span><span aria-hidden="true">#</span></th><th scope="col" class="stick">Stock</th><th scope="col" class="n">Yield</th><th scope="col" class="n">Payout<span class="sr-only"> of profit</span></th><th scope="col" class="n">Years paid</th><th scope="col" class="n">5-yr growth<span class="sr-only"> per year</span></th><th scope="col" class="n">Score</th><th scope="col">Status</th></tr></thead>`;
  return `<section class="block" aria-labelledby="all-h"><div class="sechead"><h2 id="all-h">All stocks</h2><p>Payout is dividends ÷ net income for the latest aligned period. Growth is the 5-year compound annual growth rate.</p></div>
    ${wrapTable('All ranked dividend stocks', `${thead}<tbody>${top.map(row).join('')}</tbody>${rest.length ? `<tbody class="rest" hidden>${rest.map(row).join('')}</tbody>` : ''}`, rest.length ? showAllBtn(r.table.length, 'stocks') : '', 'rank')}</section>`;
}

function latestNews(ticker) {
  const feed = STATE?.updates;
  if (!feed) return '';
  const items = feed.items.filter(item => (!ticker || ticker === item.ticker) &&
    item.url?.startsWith('https://www.sec.gov/Archives/')).slice(0, ticker ? 6 : 4);
  const missing = feed.unavailable.filter(t => !ticker || ticker === t);
  const quote = feed.quotes[ticker];
  return `<section class="block dividend-news" aria-labelledby="news-heading">
    <div class="sechead"><h2 id="news-heading">Latest dividend news</h2><p>SEC filings as of ${fmtStamp(feed.at)}</p></div>
    ${quote ? `<p class="quote">Yahoo Finance quote <b>${money(quote.price)}</b> at ${fmtStamp(quote.at)}. May be delayed.</p>` :
      ticker && feed.open && STATE.mode === 'live' ? '<p class="quote">Intraday quote unavailable</p>' : ''}
    ${missing.length ? `<p class="warn">Incomplete SEC coverage for ${missing.map(esc).join(', ')}.</p>` : ''}
    ${items.length ? `<ul class="newslist ${ticker ? 'one' : ''}">${items.map(item => `<li>${ticker ? '' : `<span>${tk(item.ticker)}</span>`}
      <span><a class="filing" href="${esc(item.url)}">SEC ${esc(item.form)} filed ${fmtDate(item.filed)}</a>${item.earnings ? ' <span class="chip info">Earnings</span>' : ''}</span>
      ${item.excerpt ? `<span class="excerpt">“${esc(item.excerpt)}”</span>` : ''}</li>`).join('')}</ul>`
      : `<p class="muted">${STATE.mode === 'demo' ? 'Live filings are unavailable in demo mode.' : 'No matching filings available from the past 30 days.'}</p>`}
  </section>`;
}

async function viewDividends() {
  const r = await get('/api/rankings/dividend');
  const runners = listNames((r?.runnersUp || []).map(x => esc(x.name || x.ticker)));
  const nowD = r?.top ? `${esc(r.top.name || r.top.ticker)} ranks first${ok(r.top.score) ? ` (${r.top.score})` : ''}${runners ? `, followed by ${runners}` : ''}. A high yield alone is not enough: the score also checks that the dividend is affordable and has a long, growing history.` : '';
  const notRanked = [...(r?.separate || []).map((x) => `<li>${tk(x.ticker)} <span>${esc(x.type || 'separate sector')}</span></li>`), ...(r?.nonPayers || []).map((x) => `<li>${tk(x.ticker)} <span>${esc(x.reason || 'no regular dividend')}</span></li>`)];
  app.innerHTML = head('Dividends', `Companies that pay, can afford to pay, have the cash, have always paid, and keep raising it. ${nowD}`)
    + terms(['Dividend', 'Yield', 'Payout', 'Free cash flow', 'Track record'])
    + coverage(r)
    + (r?.top
      ? `<section aria-label="Top picks"><div class="picks">${[r.top, ...(r.runnersUp || [])].map((x, i) => card(x, i)).join('')}</div></section>`
      : stateBox('No qualifying pick', `<p>No company currently meets the minimum score with complete data.</p><p class="muted small">${esc(r?.noPick || 'Press Refresh to build rankings.')}</p>`, `<a class="btn ghost" href="#/sources">Check data sources</a><a class="btn ghost" href="#/watchlist">${readOnly ? 'View' : 'Edit'} watchlist</a>`))
    + latestNews()
    + rankingTable(r)
    + (notRanked.length ? `<section class="block notranked" aria-labelledby="nr-h"><h2 id="nr-h" class="sub">Not ranked here</h2><ul>${notRanked.join('')}</ul></section>` : '');
  return 'Dividends';
}

// ---------- ticker detail ----------
const ST_CLASS = { ok: 'good', empty: 'info', stale: 'warn', missing: 'bad', unavailable: 'bad', invalid: 'bad', rate_limited: 'bad' };
const INPUT_LABEL = { prices: 'Prices', dividends: 'Dividends', financials: 'Fundamentals', dividendFinancials: 'Payout / coverage', balance: 'Balance sheet', marketCap: 'Market cap', catalysts: 'Filings & events' };
const stChip = (v) => `<span class="chip ${ST_CLASS[v.status] || 'info'}">${esc((v.status || 'unknown').replace('_', ' '))}${v.retained ? ', retained' : ''}</span>`;
function inputsTable(inp) {
  if (!inp || !Object.keys(inp).length) return '<p class="empty">No input metadata for this stock.</p>';
  return wrapTable('Data inputs for this stock', `<thead><tr><th scope="col">Input</th><th scope="col">Status</th><th scope="col">As of</th><th scope="col">Source</th><th scope="col">Fetched</th></tr></thead><tbody>${Object.entries(inp).map(([k, v]) => `<tr><th scope="row">${esc(INPUT_LABEL[k] || k)}</th><td>${stChip(v)}${v.note ? `<div class="muted small">${esc(v.note)}</div>` : ''}</td><td class="num">${fmtDate(v.observedAt)}${v.basis === 'fiscal-year' ? ' (FY)' : ''}</td><td class="small">${esc(v.source || '—')}</td><td class="small muted num">${fmtStamp(v.fetchedAt)}</td></tr>`).join('')}</tbody>`);
}
const splitBasis = row => row.splitAdjusted === true ? 'Split-adjusted' : row.splitAdjusted === false ? 'Unadjusted' : 'Unknown';
const basis = (row) => (!row.exDate ? 'Unknown' : row.synthetic ? 'Historical estimate' : row.approxDate ? 'Quarter end from filing' : 'Ex-dividend date');
function annualChart(rows, asOf, cuts) {
  // Display aggregation only: sum of the supplied regular payments per calendar year of the listed date.
  const reg = rows.filter(r => r.kind === 'regular' && ok(r.amount) && /^\d{4}-\d{2}-\d{2}$/.test(r.exDate) && (!asOf || r.exDate <= asOf));
  if (reg.length < 2) return '';
  const by = new Map();
  for (const r of reg) { const y = r.exDate.slice(0, 4); const e = by.get(y) || { y, sum: 0, n: 0, est: false }; e.sum += r.amount; e.n += 1; e.est ||= !!(r.synthetic || r.approxDate); by.set(y, e); }
  const years = [...by.values()].sort((a, b) => a.y.localeCompare(b.y)).slice(-15);
  const bases = new Set(reg.filter(r => r.exDate.slice(0, 4) >= years[0].y).map(splitBasis));
  const splitLabel = bases.size > 1 ? 'Mixed split bases' : 'Split basis: ' + [...bases][0];
  const curY = String(asOf || '').slice(0, 4);
  const cutYears = new Set((cuts || []).map((c) => String(c.date || '').slice(0, 4)));
  const max = Math.max(...years.map((e) => e.sum)) || 1;
  const anyEst = years.some((e) => e.est), anyPartial = years.some((e) => e.y === curY);
  const label = `Regular dividends per share by year, ${years[0].y} to ${years.at(-1).y}: ${years.map((e) => `${e.y} ${perShare(e.sum)}${e.y === curY ? ' to date' : ''}${cutYears.has(e.y) ? ' (cut)' : ''}`).join(', ')}.`;
  return `<figure class="annual"><div class="cols${years.some((e) => cutYears.has(e.y)) ? ' has-cut' : ''}" role="img" aria-label="${esc(label)}">${years.map((e, i) => `<div class="col ${i % 2 ? 'odd' : ''}" title="${e.y}: ${perShare(e.sum)} from ${plural(e.n, 'payment')}${e.y === curY ? ' (year to date)' : ''}${e.est ? ', includes estimates' : ''}${cutYears.has(e.y) ? ', dividend cut this year' : ''}">
      ${i === years.length - 1 || i === 0 ? `<span class="val">${perShare(e.sum)}</span>` : ''}
      <span class="b ${e.y === curY ? 'partial' : ''} ${e.est ? 'est' : ''} ${cutYears.has(e.y) ? 'cut' : ''}" style="height:${Math.max(1, (e.sum / max) * 100).toFixed(2)}%"></span>
      <span class="yr">${e.y}${cutYears.has(e.y) ? '<span class="cutmark">Cut</span>' : ''}</span></div>`).join('')}</div>
    <figcaption class="legend"><span><i aria-hidden="true"></i>Regular dividends per share, by year of the listed date</span><span>${splitLabel}</span>${anyPartial ? `<span><i class="partial" aria-hidden="true"></i>${esc(curY)} to date</span>` : ''}${anyEst ? '<span><i class="est" aria-hidden="true"></i>Includes estimated or filing-dated amounts</span>' : ''}${cutYears.size ? '<span><i class="cut" aria-hidden="true"></i>Year with a recorded cut, marked Cut</span>' : ''}</figcaption></figure>`;
}
function historyTable(rows) {
  if (!rows.length) return '<p class="empty">No dividend records available for this stock.</p>';
  const row = (r) => `<tr><td class="num">${fmtDate(r.exDate)}</td><td class="num">${r.payDate ? fmtDate(r.payDate) : '<span class="muted">—</span>'}</td><td class="n">${perShare(r.amount)}</td><td>${r.kind && r.kind !== 'regular' ? `<span class="chip warn">${esc(r.kind)}</span> ` : ''}${r.kind && r.kind !== 'regular' && String(r.label || '').toLowerCase() === r.kind.toLowerCase() ? '' : esc(r.label || r.kind || '')}</td><td class="small ${r.synthetic || r.approxDate ? '' : 'muted'}">${basis(r)}</td><td class="small">${splitBasis(r)}</td></tr>`;
  const top = rows.slice(0, 8), rest = rows.slice(8);
  return wrapTable('Dividend payments, newest first', `<thead><tr><th scope="col">Date</th><th scope="col">Paid</th><th scope="col" class="n">Per share</th><th scope="col">Type</th><th scope="col">Date basis</th><th scope="col">Split basis</th></tr></thead><tbody>${top.map(row).join('')}</tbody>${rest.length ? `<tbody class="rest" hidden>${rest.map(row).join('')}</tbody>` : ''}`, rest.length ? showAllBtn(rows.length, 'payments') : '');
}
async function viewStock(t) {
  let d;
  try { d = await get(`/api/stock/${encodeURIComponent(t)}`); }
  catch (e) {
    if (e.status !== 404) throw e;
    if (readOnly) {
      app.innerHTML = stateBox('Ticker unavailable', '<p>This ticker is outside the published snapshot.</p>', '<a href="#/dividends">Back to dividends</a>');
      return t;
    }
    app.innerHTML = head(esc(t), '', '', '<a class="crumb" href="#/dividends">All dividend stocks</a>')
      + stateBox('No data for this ticker', `<p>${esc(e.message)}</p>`, `<a class="btn" href="#/watchlist?add=${encodeURIComponent(t)}">Add ${esc(t)} to watchlist</a><a class="btn ghost" href="#/dividends">Back to dividends</a>`);
    return t;
  }
  const s = d.snapshot, x = d.dividend;
  const rows = (s.dividends || []).filter(Boolean).sort((a, b) => String(b.exDate || '').localeCompare(String(a.exDate || '')));
  const period = s.inputs?.dividendFinancials?.basis;
  const periodLabel = period === 'fiscal-year' ? ' (FY)' : period === 'ttm' ? ' (TTM)' : '';
  const close = ok(s.price?.close) ? `Close <b class="num">${money(s.price.close)}</b> on ${fmtDate(s.price.date)}` : '';
  const { F, pay, fcf, con, gr, yd, at } = x ? parts(x) : { F: {} };
  const status = !x ? '<span class="chip">Outside the current ranking</span>' : x.qualifies ? `<span class="chip good">Qualifies${x.rank ? `, rank ${x.rank}` : ''}</span>` : `<span class="chip warn">${x.factors?.length ? esc(shortReason(x.reason || x.exclusions?.[0] || 'Not ranked')) : 'Not ranked'}</span>`;
  const right = `<div class="headside">${status}${x?.score != null ? `<span class="scoretag">Score <b>${x.score}</b> / 100</span>` : ''}</div>`;
  const sub = `<span class="meta">${[`<b>${esc(t)}</b>`, close, esc(x?.sector || ''), x?.type && x.type !== 'operating' ? esc(x.type) : ''].filter(Boolean).map((v) => `<span>${v}</span>`).join('')}</span>`;
  const hasF = !!x?.factors?.length;
  app.innerHTML = head(esc(s.name || t), sub, right, '<a class="crumb" href="#/dividends">All dividend stocks</a>')
    + (hasF ? `<dl class="figs wide">${yieldFig(F, at)}${fig('Annual dividend', ok(yd?.annualizedRegularDividend) ? `${perShare(yd.annualizedRegularDividend)}<small>/share</small>` : na, yd?.paymentsPerYear ? `${plural(yd.paymentsPerYear, 'payment')} a year` : '')}${payoutFig(pay)}${yearsFig(con)}${growthFig(gr)}</dl>`
      : x?.reason ? `<div class="callout"><p>${esc(x.reason)}</p></div>` : !x ? '<div class="callout"><p>This stock is outside the current ranking, so no dividend score is shown.</p></div>' : '')
    + (F.yield?.note ? `<p class="note">${esc(F.yield.note)}</p>` : '') + (x ? flagsHtml(x.flags) : '')
    + (x?.thesis ? `<p class="summary">${esc(x.thesis.text)}</p>` : '')
    + `<section class="block" aria-labelledby="hist-h"><div class="sechead"><h2 id="hist-h">Payment history</h2><p>${rows.length ? `${plural(rows.length, 'payment')} on record, newest first` : ''}</p></div>
       ${annualChart(rows, s.price?.date, con?.cuts)}${historyTable(rows)}</section>`
    + latestNews(t)
    + (hasF ? `<section class="block" aria-labelledby="score-h"><div class="sechead"><h2 id="score-h">How the score adds up</h2><p>Points per factor; rules on the <a href="#/method">Method</a> page</p></div>
       <div class="cols2"><div class="card"><p class="bars-title flush"><span>Factor</span><span>Points</span></p>${bars(x.factors)}</div>
       <div class="card"><h4>Coverage details</h4><dl class="facts">
         <dt>Free cash flow${periodLabel}</dt><dd>${money(fcf?.fcfTTM)}</dd>
         <dt>Left after dividends</dt><dd>${money(fcf?.cashAfterDividends)}</dd>
         <dt>Payout of free cash flow</dt><dd>${ok(pay?.fcfPayout) ? pct(pay.fcfPayout, 0) : esc(pay?.fcfNote || '—')}</dd>
         <dt>Dividend growth</dt><dd><span class="meta"><span>1y ${spct(gr?.growth1y, 1)}</span><span>3y ${spct(gr?.growth3y, 1)}</span><span>5y ${spct(gr?.growth5y, 1)}</span></span></dd>
       </dl>${gr?.basis ? `<p class="muted small spaced">Growth uses the annualized regular dividend. See the split basis for each payment.</p>` : ''}</div></div></section>` : '')
    + (d.picks?.length ? `<section class="block"><h2 class="sub">Published as a pick</h2><p>${d.picks.map((p) => fmtDate(p.published)).join(', ')}. <a href="#/performance">See the track record</a>.</p></section>` : '')
    + `<section class="block" aria-labelledby="src-h"><div class="sechead"><h2 id="src-h">Data sources</h2></div>${inputsTable(s.inputs)}
       ${s.sources?.length ? `<p class="small muted meta spaced">${s.sources.map((x) => (x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.label || 'source')}</a>` : `<span>${esc(x.label || 'no link')}</span>`)).join('')}</p>` : ''}</section>`;
  return s.name || t;
}

// ---------- what changed ----------
const VER = { confirmed: ['Confirmed', 'good'], estimated: ['Estimated', 'info'], 'verified-text': ['Verified from filing', 'good'], possible: ['Possible, not verified', 'warn'] };
const verChip = (v) => { const [t, c] = VER[v] || [v || 'unknown', 'info']; return `<span class="chip ${c}">${esc(t)}</span>`; };
async function viewChanges() {
  const { changes = [], refreshLog = [] } = await get('/api/changes');
  const item = (c) => `<div class="item"><div class="when num">${fmtDate(c.asOf)}</div><div>
      <div class="title">${c.ticker ? `<a href="#/stock/${esc(c.ticker)}">${esc(c.ticker)}</a> ` : ''}${esc(c.title)}</div>
      ${c.drivers?.length ? `<div class="drivers">Drivers: ${c.drivers.map((x) => `${esc(x.label)} <span class="num ${x.delta >= 0 ? 'pos' : 'neg'}">${x.delta > 0 ? '+' : x.delta < 0 ? MINUS : ''}${Math.abs(x.delta)}</span>`).join(', ')}</div>` : ''}
      ${c.events?.length ? `<div class="drivers">${c.events.map((e) => `<span class="chip warn">${esc((e.type || 'event').replace(/_/g, ' '))}</span> ${e.url ? `<a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.title)}</a>` : esc(e.title)} ${verChip(e.verification)} <span class="muted small">${e.publishedAt ? fmtDate(e.publishedAt) : ''}${e.source && !e.url ? `, ${esc(e.source.label)}` : ''}</span>`).join('<br>')}</div>` : ''}
      ${c.explanation ? `<div class="expl"><span class="chip ${c.explanation.by === 'ai' ? 'ai' : ''}">${c.explanation.by === 'ai' ? 'AI' : 'Rules'}</span> ${esc(c.explanation.text)}</div>` : ''}</div></div>`;
  app.innerHTML = head('What changed', 'Each day the rankings are rebuilt and compared with the previous day. This feed lists what moved and why: a new top pick, a stock entering or leaving the top three, a large score change, or a company event such as a dividend cut, raise or late SEC filing.')
    + terms(['Score', 'SEC filing']) + '<div class="spacer"></div>'
    + `<div class="cols2"><section aria-label="Changes">${changes.length ? `<div class="card feed">${changes.map(item).join('')}</div>`
        : stateBox('No changes yet', `<p>Changes appear after the second refresh${STATE?.mode === 'demo' ? '. In demo mode each Refresh advances the demo clock one trading day until the most recent completed session.' : '.'}</p>`)}</section>
      <section class="card" aria-labelledby="log-h"><h4 id="log-h">Refresh log</h4>${refreshLog.length ? `<table class="mini"><caption class="sr-only">Refresh log</caption><thead><tr><th scope="col">Date</th><th scope="col">Run</th><th scope="col" class="n">Changes</th></tr></thead><tbody>${refreshLog.map((x) => `<tr><td class="num">${fmtDate(x.asOf)}</td><td>${esc(x.kind)}<div class="muted small">${esc(x.reason)}${x.failed ? ` <span class="neg">failed: ${esc(x.failed)}</span>` : ''}</div></td><td class="n">${x.changes}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">No refreshes recorded yet.</p>'}</section></div>`;
  return 'What changed';
}

// ---------- track record ----------
async function viewPerformance() {
  const { picks = [], summary, windows = {}, convention, mode } = await get('/api/picks');
  const stChipP = { locked: ['Entry recorded', 'good'], pending: ['Pending', 'info'], legacy: ['Saved by earlier version', 'info'], unverified: ['Entry not verifiable', 'warn'] };
  const wcell = (w) => (!w ? '' : w.available ? `${spct(w.excess)}<div class="muted small">${spct(w.stockReturn)} vs ${spct(w.spyReturn)}</div>` : `<span class="muted small" title="${esc(w.reason || '')}">${w.pending ? `Matures ${fmtDate(w.end)}` : 'Unavailable'}</span>`);
  const sumRows = summary?.dividend || [];
  const sumCard = `<section class="card" aria-labelledby="sum-h"><h4 id="sum-h">Dividend picks vs S&P 500</h4><table class="mini"><caption class="sr-only">Summary by holding window</caption><thead><tr><th scope="col">Window</th><th scope="col" class="n">Measured</th><th scope="col" class="n">Beat SPY</th><th scope="col" class="n">Avg. vs SPY</th></tr></thead><tbody>
    ${sumRows.length ? sumRows.map((x) => `<tr><td>${esc(x.window)}</td><td class="n">${x.n}</td><td class="n">${x.n ? `${x.beat} of ${x.n}` : '—'}</td><td class="n">${spct(x.avgExcess)}</td></tr>`).join('') : '<tr><td colspan="4" class="empty">No windows measured yet.</td></tr>'}</tbody></table></section>`;
  const rows = picks.filter((p) => p.category === 'dividend'); const ws = (windows.dividend || []).map(([k]) => k);
  const table = rows.length ? `<section class="block" aria-labelledby="picks-h"><div class="sechead"><h2 id="picks-h">Dividend picks</h2><p>${plural(rows.length, 'pick')}</p></div>${wrapTable('Dividend picks and their returns', `<thead><tr><th scope="col">Published</th><th scope="col">Stock</th><th scope="col">Entry</th><th scope="col" class="n">Since entry vs SPY</th>${ws.map((k) => `<th scope="col" class="n">${esc(k)}</th>`).join('')}<th scope="col">Status</th></tr></thead><tbody>
      ${rows.map((p) => { const [t, c] = stChipP[p.entry?.status] || [p.entry?.status || 'unknown', 'info']; return `<tr><td class="num">${fmtDate(p.published)}</td><th scope="row"><a class="stock" href="#/stock/${esc(p.ticker)}"><b>${esc(p.ticker)}</b><span>${esc(p.name || '')}</span></a></th>
        <td class="small">${p.entry?.price ? `<span class="num">${money(p.entry.price)}</span> on ${fmtDate(p.entry.date)}${p.entry.spyPrice ? `<div class="muted num">SPY ${money(p.entry.spyPrice)}</div>` : ''}` : `<span class="muted">Close on ${fmtDate(p.entry?.targetDate)}</span>`}<div><span class="chip ${c}" title="${esc(p.entry?.note || '')}">${esc(t)}</span></div></td>
        <td class="n">${p.sinceEntry?.available ? `${spct(p.sinceEntry.excess)}<div class="muted small">${spct(p.sinceEntry.stockReturn)} vs ${spct(p.sinceEntry.spyReturn)} to ${fmtDate(p.sinceEntry.end)}</div>` : `<span class="muted small">${esc(p.sinceEntry?.reason || '—')}</span>`}</td>
        ${ws.map((k) => `<td class="n">${wcell(p.windows?.[k])}</td>`).join('')}
        <td class="small">${p.inRankings ? 'Still ranked' : '<span class="muted">Dropped out (kept)</span>'}</td></tr>`; }).join('')}</tbody>`)}</section>`
    : `<div class="spaced">${stateBox('No picks yet', '<p>A pick starts being measured at the close of the next trading session after it is published.</p>')}</div>`;
  app.innerHTML = head('Track record', `Every ${esc(mode)} pick is saved with its date and reasoning and measured against the S&P 500 (SPY) over the same sessions. Picks stay here after they leave the rankings.`)
    + (convention ? `<div class="callout"><p>${esc(convention)}</p></div>` : '') + terms(['S&P 500', 'Dividend']) + '<div class="spacer"></div>'
    + `<div class="sumgrid">${sumCard}</div>` + table
    + `<p class="muted small spaced">${mode === 'live' ? 'Demo picks are stored separately and never appear in live results.' : 'These are demo picks on synthetic data. Live picks are stored separately.'}</p>`;
  return 'Track record';
}

// ---------- sources ----------
async function viewSources() {
  const d = await get('/api/sources');
  const rows = d.rows || [];
  const keys = ['prices', 'dividends', 'dividendFinancials', 'catalysts'];
  const L = { prices: 'Prices', dividends: 'Dividends', dividendFinancials: 'Payout', catalysts: 'Events' };
  const cnt = (k) => rows.filter((r) => r.inputs?.[k]?.status === 'ok').length;
  app.innerHTML = head('Sources and data checks', `Where every input comes from, how current it is, and whether it passed validation. Market date ${fmtDate(d.asOf)}.`)
    + `<div class="callout"><p>A stock is only eligible for a ranking when the inputs that ranking needs are present and current. “Empty” means the provider answered and has no records (for example, a company that pays no dividend). “Rate limited”, “unavailable” or “invalid” mean the data could not be checked, so the stock is excluded rather than assumed to be fine. “Retained” means today’s request failed and the last good value is shown with its original date.</p></div>`
    + `<div class="coverage"><span>Benchmark SPY: <b>${esc(d.benchmark?.status || '—')}</b>, last bar ${fmtDate(d.benchmark?.lastBar)}</span>${keys.map((k) => `<span>${L[k]}: <b>${cnt(k)}</b> of ${rows.length} ok</span>`).join('')}</div>`
    + (rows.length ? wrapTable('Input status per stock', `<thead><tr><th scope="col">Stock</th>${keys.map((k) => `<th scope="col">${L[k]}</th>`).join('')}</tr></thead><tbody>
      ${rows.map((r) => `<tr><th scope="row">${tk(r.ticker)}</th>${keys.map((k) => { const v = r.inputs?.[k]; return `<td title="${esc([v?.source, v?.note].filter(Boolean).join('; '))}">${v ? `${stChip(v)}<div class="muted small num">${v.observedAt ? fmtDate(v.observedAt) : ''}</div>` : '<span class="muted">—</span>'}</td>`; }).join('')}</tr>`).join('')}</tbody>`)
      : stateBox('No stocks to check', '<p>The watchlist is empty, so there are no inputs to report.</p>', `<a class="btn ghost" href="#/watchlist">${readOnly ? 'View' : 'Edit'} watchlist</a>`))
    + '<p class="muted small spaced">“Retained” values come from an earlier refresh. Hover a cell for its source and notes. Live sources: SEC EDGAR (financials, filings), FMP / Nasdaq.com / Yahoo (prices, dividends).</p>';
  return 'Sources';
}

// ---------- watchlist ----------
async function viewWatchlist(params) {
  const cfg = await get('/api/config');
  const wl = STATE?.coverage?.watchlist || [];
  const TYPE = { operating: 'Operating company', bank: 'Bank', reit: 'REIT', insurance: 'Insurance' };
  app.innerHTML = head('Watchlist', `The ${plural(wl.length, 'company', 'companies')} the rankings choose from. Banks, REITs and insurers are listed separately and do not receive operating-company scores.`)
    + `<section class="card addcard" aria-labelledby="add-h"><h4 id="add-h">Add a company</h4><form class="inline" id="addform">
        <label>Ticker<input name="ticker" required maxlength="10" autocomplete="off" autocapitalize="characters" value="${esc(params.get('add') || '')}" class="upper"></label>
        <label>Name<input name="name" placeholder="Optional"></label>
        <label>Sector<select name="sector" required>${(cfg.sectors || []).map((s) => `<option>${esc(s)}</option>`).join('')}</select></label>
        <label>Type<select name="type">${Object.entries(TYPE).map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
        <div class="actions"><button class="btn">Add to watchlist</button><button type="button" class="btn ghost" id="resetwl">Reset to default list</button></div></form></section>`
    + (wl.length ? wrapTable('Companies on the watchlist', `<thead><tr><th scope="col">Ticker</th><th scope="col">Name</th><th scope="col">Sector</th><th scope="col">Type</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>
      ${wl.map((w) => `<tr><th scope="row">${tk(w.ticker)}</th><td>${esc(w.name)}</td><td>${esc(w.sector)}</td><td>${esc(TYPE[w.type] || w.type)}</td><td class="n"><button type="button" class="btn ghost small" data-rm="${esc(w.ticker)}" aria-label="Remove ${esc(w.ticker)} from watchlist">Remove</button></td></tr>`).join('')}</tbody>`)
      : readOnly
        ? stateBox('No companies in this snapshot', '<p>This published snapshot was built from an empty watchlist, so there are no dividend payers to rank. This read-only copy cannot change the watchlist.</p>')
        : stateBox('Your watchlist is empty', '<p>Add a ticker above, or reset to the default list, to start ranking dividend payers.</p>'));
  if (readOnly) return 'Watchlist';
  async function saveWatchlist(body, button) {
    if (button) button.disabled = true;
    try {
      const r = await post('/api/watchlist', body);
      if (r.error) return toast(r.error);
      toast(r.rescored?.busy ? 'Watchlist saved. Refresh when the current run finishes.' : 'Watchlist saved and re-scored');
      STATE = null;
      await route();
    } finally { if (button) button.disabled = false; }
  }
  $('#addform').addEventListener('submit', e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    f.ticker = f.ticker.trim().toUpperCase();
    if (wl.some(w => w.ticker === f.ticker)) return toast(`${f.ticker} is already on the watchlist`);
    saveWatchlist({ action: 'add', ...f }, e.submitter);
  });
  $('#resetwl').addEventListener('click', e => {
    if (confirm('Replace your watchlist with the default list?')) saveWatchlist({ action: 'reset', ticker: 'X' }, e.currentTarget);
  });
  app.querySelectorAll('[data-rm]').forEach(b => b.addEventListener('click', () => saveWatchlist({ action: 'remove', ticker: b.dataset.rm }, b)));
  return 'Watchlist';
}

// ---------- method ----------
async function viewMethod() {
  const [{ scoring, defaults, overrides }, r] = await Promise.all([get('/api/config'), get('/api/rankings/dividend')]);
  const rules = (r?.top?.factors || []).map((f) => `<li><b>${esc(f.label)}</b>: ${esc(f.rule?.replace(', split-adjusted:', ':'))}</li>`).join('');
  const cat = 'dividend', sc = scoring?.[cat];
  if (!sc) throw new ApiError('Scoring configuration is missing from /api/config.', 500);
  app.innerHTML = head('How the scores work', `Every score comes from fixed, published rules. Nothing is decided by opinion or by AI. Each factor earns points between zero and its weight, based on a measurable number (for example, dividend yield between 0% and 5%). The score is earned points divided by total weight, scaled to 100. ${readOnly ? 'The published weights are shown below.' : 'Changes to weights take effect when you save.'}`)
    + terms(['Score']) + '<div class="spacer"></div>'
    + `<section class="card" aria-labelledby="w-h"><div class="sechead flush"><h2 id="w-h">Dividend weights</h2><p>Minimum score ${esc(sc.minScore)}${overrides?.[cat] ? ' <span class="chip warn">Custom weights</span>' : ''}</p></div>
      <form class="weights" data-cat="${cat}">${Object.entries(sc.weights).map(([k, v]) => `<div class="w"><label for="w-${k}">${esc(FACTOR_NAME[k] || k)} <span class="muted small">(default ${esc(defaults?.[cat]?.weights?.[k])})</span></label><input id="w-${k}" type="range" min="0" max="100" value="${v}" name="${k}"><input type="number" min="0" max="100" value="${v}" data-n="${k}" aria-label="${esc(FACTOR_NAME[k] || k)} weight"></div>`).join('')}
        <div class="actions"><button class="btn">Save and re-score</button><button type="button" class="btn ghost" data-reset="${cat}">Reset defaults</button></div></form></section>
      ${rules ? `<section class="block" aria-labelledby="rules-h"><h2 id="rules-h" class="sub">Rules</h2><ul class="rules">${rules}</ul>` : ''}
      <p class="rule">Eligible: nonfinancial operating companies paying a regular dividend. Required data: yield, payout, FCF, consistency. Banks, REITs and insurers are listed separately until sector metrics exist. Payments classified as special are excluded.</p>${rules ? '</section>' : ''}`;
  if (readOnly) {
    app.querySelectorAll('form.weights input').forEach(input => { input.disabled = true; });
    return 'Method';
  }
  app.querySelectorAll('form.weights').forEach((f) => {
    f.querySelectorAll('input[type=range]').forEach((rg) => rg.addEventListener('input', () => { f.querySelector(`[data-n="${rg.name}"]`).value = rg.value; }));
    f.querySelectorAll('input[type=number]').forEach((n) => n.addEventListener('input', () => { f.querySelector(`[name="${n.dataset.n}"]`).value = n.value; }));
    f.addEventListener('submit', async (e) => { e.preventDefault(); const w = {}; f.querySelectorAll('input[type=number]').forEach((n) => (w[n.dataset.n] = Number(n.value))); const res = await post('/api/weights', { category: f.dataset.cat, weights: w }); toast(res.error || 'Weights saved and rankings re-scored'); if (!res.error) route(); });
    f.querySelector('[data-reset]').addEventListener('click', async () => { const res = await post('/api/weights', { category: f.dataset.cat, reset: true }); toast(res.error || 'Defaults restored'); if (!res.error) route(); });
  });
  return 'Method';
}

// ---------- router ----------
const skeleton = '<div class="skel" aria-hidden="true"><i class="h"></i><i class="w60"></i><i class="box"></i><i></i><i></i><i class="w60"></i></div><p class="sr-only">Loading…</p>';
let seq = 0, firstRoute = true;
async function route() {
  const my = ++seq;
  const [p, qs] = (location.hash.slice(1) || '/dividends').split('?');
  const params = new URLSearchParams(qs || '');
  const navKey = p.startsWith('/stock/') ? '/dividends' : p;
  document.querySelectorAll('#nav a').forEach((a) => { if (a.getAttribute('href') === `#${navKey}`) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  app.setAttribute('aria-busy', 'true');
  const slow = setTimeout(() => { if (my === seq) app.innerHTML = skeleton; }, 150);
  let title;
  try {
    if (!STATE) await loadStatus();
    if (my !== seq) return;
    if (p === '/changes') title = await viewChanges();
    else if (p === '/performance') title = await viewPerformance();
    else if (p === '/watchlist') title = await viewWatchlist(params);
    else if (p === '/method') title = await viewMethod();
    else if (p === '/sources') title = await viewSources();
    else if (p.startsWith('/stock/')) title = await viewStock(decodeURIComponent(p.slice(7)).toUpperCase());
    else title = await viewDividends();
  } catch (e) {
    if (my !== seq) return;
    title = 'Error';
    app.innerHTML = stateBox('This page could not load', `<p>${esc(e.message)}</p>`, '<button type="button" class="btn" data-retry>Try again</button>', 'bad');
  }
  clearTimeout(slow);
  if (my !== seq) return;
  app.setAttribute('aria-busy', 'false');
  document.title = title && title !== 'Dividends' ? `${title} · Dividend Radar` : 'Dividend Radar';
  if (!firstRoute) { window.scrollTo(0, 0); const h = app.querySelector('h1, h2'); if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); } announce(`${title} page loaded`); }
  firstRoute = false;
}
app.addEventListener('click', (e) => {
  const sa = e.target.closest('[data-showall]');
  if (sa) { const rest = sa.previousElementSibling?.querySelector('.rest'); if (rest) rest.hidden = false; const firstNew = rest?.querySelector('a, th'); sa.remove(); firstNew?.setAttribute?.('tabindex', '-1'); firstNew?.focus?.(); return; }
  if (e.target.closest('[data-retry]')) { STATE = null; route(); }
});
window.addEventListener('hashchange', route);
// Publish the header height so CSS scroll-padding keeps headings clear of the sticky header.
const topHeader = $('header.top');
if (topHeader && typeof ResizeObserver === 'function') {
  new ResizeObserver(() => document.documentElement.style.setProperty('--header-h', `${Math.ceil(topHeader.getBoundingClientRect().height)}px`)).observe(topHeader);
}
$('#jump').addEventListener('submit', (e) => { e.preventDefault(); const v = $('#jump-input').value.trim().toUpperCase(); if (v) location.hash = `#/stock/${encodeURIComponent(v)}`; $('#jump-input').value = ''; });
$('#refresh-btn').addEventListener('click', async () => {
  const b = $('#refresh-btn'); b.disabled = true; b.textContent = 'Refreshing…'; b.setAttribute('aria-busy', 'true');
  const r = await post('/api/refresh', { scope: 'daily' });
  b.disabled = false; b.textContent = 'Refresh'; b.removeAttribute('aria-busy');
  toast(r.error ? `Refresh failed: ${r.error}` : r.busy ? `Already running: ${r.running}` : r.failed ? `Refresh failed (${r.failed}). Kept rankings from ${fmtDate(r.asOf)}` : `Refreshed as of ${fmtDate(r.asOf)}, ${plural(r.changes ?? 0, 'change')}`);
  STATE = null;
  route();
});
route();
