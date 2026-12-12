// Dividend Radar dashboard — vanilla JS, hash routing, renders JSON from the local API.
const $ = (s) => document.querySelector(s);
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x, d = 1) => (x == null || !isFinite(x) ? '—' : `${(x * 100).toFixed(d)}%`);
const spct = (x, d = 1) => (x == null || !isFinite(x) ? '—' : `<span class="${x >= 0 ? 'pos' : 'neg'}">${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)}%</span>`);
const money = (x) => { if (x == null || !isFinite(x)) return '—'; const a = Math.abs(x), s = x < 0 ? '−' : ''; return a >= 1e12 ? `${s}$${(a / 1e12).toFixed(2)}T` : a >= 1e9 ? `${s}$${(a / 1e9).toFixed(1)}B` : a >= 1e6 ? `${s}$${(a / 1e6).toFixed(0)}M` : `${s}$${a.toFixed(2)}`; };
const num = (x, d = 2) => (x == null || !isFinite(x) ? '—' : Number(x).toFixed(d));
const tk = (t) => `<a class="tick" href="#/stock/${esc(t)}">${esc(t)}</a>`;
const get = (u) => fetch(u).then(r => r.json());
const post = (u, b) => fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
function toast(msg) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = msg; document.body.append(d); setTimeout(() => d.remove(), 3500); }

let STATE = null;
const fmtDate = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
async function loadStatus() {
  STATE = await get('/api/state');
  $('#demo-banner').hidden = STATE.mode !== 'demo';
  const ce = $('#config-error'); ce.hidden = !STATE.configError; ce.textContent = STATE.configError ? `Configuration error: ${STATE.configError}` : '';
  const L = STATE.lastDaily;
  $('#statusline').innerHTML = [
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
  'Earnings report': 'The quarterly update in which a company reports its sales and profits. Beating or missing expectations often moves the price.',
  'Free cash flow': 'Cash a company has left after paying to run and maintain the business. It funds dividends, buybacks and debt repayment.',
  'Dividend': 'Cash a company pays its shareholders, usually every quarter.',
  'Yield': 'The yearly dividend as a percentage of the share price. A 3% yield pays $3 a year per $100 invested.',
  'Payout': 'The share of profit paid out as dividends. Very high payouts can be hard to sustain.',
  'Track record': 'How many years in a row the company has paid a dividend without cutting it.',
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

function rankingTable(r, cols) {
  if (!r?.table?.length) return '';
  const row = (x) => `<tr class="${x.qualifies ? '' : 'dim'}"><td class="rk">${x.rank ?? ''}</td><td><a class="stock" href="#/stock/${esc(x.ticker)}"><b>${esc(x.ticker)}</b> <span>${esc(x.name)}</span></a></td>
      <td class="n"><span class="sbar"><i style="width:${Math.max(0, Math.min(100, x.score ?? 0))}%"></i></span> ${x.score == null ? '—' : Math.round(x.score)}</td>
      ${cols.map((c) => `<td class="n">${c[1](x.metrics || {}, x)}</td>`).join('')}
      <td class="st">${x.qualifies ? '<span class="ok">Qualifies</span>' : x.excluded ? `<span class="muted" title="${esc(x.exclusions.join('; '))}">Excluded: ${esc(shortReason(x.exclusions[0]))}</span>` : `<span class="muted">${esc(shortReason(x.reason))}</span>`}</td></tr>`;
  const top = r.table.slice(0, 10), rest = r.table.slice(10);
  const thead = `<thead><tr><th></th><th>Stock</th><th class="n">Score</th>${cols.map((c) => `<th class="n">${c[0]}</th>`).join('')}<th>Status</th></tr></thead>`;
  return `<section class="block"><h2>All stocks</h2><div class="tablewrap"><table>${thead}<tbody>${top.map(row).join('')}</tbody>
    ${rest.length ? `<tbody class="rest" hidden>${rest.map(row).join('')}</tbody>` : ''}</table>
    ${rest.length ? `<button class="showall" onclick="this.previousElementSibling.querySelector('.rest').hidden=false;this.remove()">Show all ${r.table.length}</button>` : ''}</div></section>`;
}
const VER = { confirmed: ['Confirmed', 'good'], estimated: ['Estimated', 'unknown'], 'verified-text': ['Verified from filing', 'good'], possible: ['Possible — not verified', 'warn'] };
const verChip = (v) => { const [t, c] = VER[v] || [v || 'unknown', 'unknown']; return `<span class="chip ${c}">${esc(t)}</span>`; };
const srcLinks = (arr) => (arr || []).map((x) => (x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.label || 'source')}</a>` : esc(x.label || 'no link'))).join(' · ');
function driverText(d) {
  return ({ 'higher dividend': 'dividend raised', 'lower share price': 'price fell', 'lower dividend': 'dividend cut', 'higher share price': 'price rose' })[d]
    || (d.startsWith('both (higher') ? 'dividend raised and price fell' : d.startsWith('both (lower') ? 'dividend cut and price rose' : d);
}
function dividendBody(x) {
  if (!x.factors?.length) return flagsHtml(x.flags);

    const F = Object.fromEntries(x.factors.map((f) => [f.key, f]));
    const pay = F.payout?.details, fcf = F.fcf?.details, con = F.consistency?.details, gr = F.growth?.details, at = F.yield?.details?.attribution;
    return bars(x.factors) + facts([
      ['Yield', `${pct(F.yield?.value, 1)}${at && at.driver !== 'little changed' ? ` <span class="muted">(${at.change >= 0 ? 'up' : 'down'} from ${pct(at.prevYield, 1)}: ${esc(driverText(at.driver))})</span>` : ''}`],
      ['Pays out', pay?.earningsPayout != null ? `${pct(pay.earningsPayout, 0)} of profit` : 'Unavailable'],
      ['Track record', `${con?.consecutiveYears ?? '—'} years${con?.cuts?.length ? `, <span class="neg">cut ${fmtDate(con.cuts.at(-1).date)}</span>` : ', no cuts'}`],
      ['Raises', `${pct(gr?.growth5y ?? gr?.growth3y, 0)}/yr (${gr?.growth5y != null ? '5' : '3'}-yr avg)`],
    ]) + (F.yield?.note ? `<p class="note">${esc(F.yield.note)}</p>` : '') + flagsHtml(x.flags) + more(facts([
      ['Annual dividend', `${money(F.yield?.details?.annualizedRegularDividend)} per share`],
      ['Payout of free cash flow', pay?.fcfPayout != null ? pct(pay.fcfPayout, 0) : esc(pay?.fcfNote || '—')],
      ['Free cash flow', money(fcf?.fcfTTM)],
      ['Left after dividends', money(fcf?.cashAfterDividends)],
      ['Dividend growth', `1y ${pct(gr?.growth1y, 0)} · 3y ${pct(gr?.growth3y, 0)} · 5y ${pct(gr?.growth5y, 0)}`],
    ]));
}

async function viewDividends() {
  const r = await get('/api/rankings/dividend');
  const nowD = r?.top ? `${esc(r.top.name)} ranks first (${Math.round(r.top.score)}), followed by ${listNames(r.runnersUp.map((x) => esc(x.name)))}. A high yield alone is not enough: the score also checks that the dividend is affordable and has a long, growing history.` : 'No company currently meets the minimum score with complete data.';
  app.innerHTML = head('Income', 'Dividends', 'Companies that pay, can afford to pay, have the cash, have always paid, and keep raising it.')
    + explainer('Companies that pay shareholders regular cash, ranked by how much they pay, how safe the payment is, and how reliably it grows.', nowD, ['Dividend', 'Yield', 'Payout', 'Free cash flow', 'Track record'])
    + coverage(r) + (r?.top ? `<div class="grid3">${[r.top, ...r.runnersUp].map((x, i) => card(x, i, dividendBody(x))).join('')}</div>` : noPick(r))
    + rankingTable(r, [['Yield', (m) => pct(m.yield, 1)], ['Years paid', (m) => m.consecutiveYears ?? '—']])
    + ((r?.separate?.length || r?.nonPayers?.length) ? `<p class="muted small" style="margin-top:12px">Not ranked here: ${[...(r.separate || []).map((x) => `${esc(x.ticker)} (bank/REIT)`), ...(r.nonPayers || []).map((x) => `${esc(x.ticker)} (no dividend)`)].join(', ')}.</p>` : '');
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
  const s = d.snapshot, result = d.dividend;
  const rows = [...(s.dividends || [])].sort((a, b) => b.exDate.localeCompare(a.exDate));
  app.innerHTML = head(esc(t), esc(s.name || t), 'Dividend history and coverage')
    + (result ? '<section class="card">' + (result.score == null ? '' : scoreBox(result.score))
      + (result.reason ? '<p>' + esc(result.reason) + '</p>' : '')
      + dividendBody(result) + '</section>' : '<p>Outside the current ranking.</p>')
    + '<h2>Dividend history</h2><div class="tablewrap"><table><thead><tr><th>Date</th><th>Per share</th><th>Type</th><th>Date basis</th></tr></thead><tbody>'
    + rows.map(row => `<tr><td>${fmtDate(row.exDate)}</td><td>${money(row.amount)}</td><td>${esc(row.kind)}</td><td>${row.synthetic ? 'Historical estimate' : row.approxDate ? 'Quarter end from filing' : 'Ex-dividend date'}</td></tr>`).join('')
    + '</tbody></table></div>' + (rows.length ? '' : '<p>No dividend records available.</p>')
    + '<h2>Data sources</h2>' + inputsTable(s.inputs) + srcLinks(s.sources);
}

async function viewChanges() {
  const { changes, refreshLog } = await get('/api/changes');
  const catName = { dividend: 'Dividend' };
  app.innerHTML = head('Monitoring', 'What changed', 'Daily changes in the rankings and the company events behind them.')
    + explainer('Each day the rankings are rebuilt and compared with the previous day. This feed lists what moved and why: a new top pick, a stock entering or leaving the top three, a large score change, or a company event such as a dividend cut, raise or late SEC filing.', null, ['Score', 'SEC filing'])
    + `<div class="cols2" style="grid-template-columns:2fr 1fr"><div class="card feed">${changes.length ? changes.map((c) => `<div class="item"><div class="when">${esc(c.asOf)}<br><span class="chip neutral">${catName[c.category]}</span></div><div>
        <div class="title">${c.ticker ? tk(c.ticker) + ' ' : ''}${esc(c.title)}</div>
        ${c.drivers?.length ? `<div class="drivers">Drivers: ${c.drivers.map((x) => `${esc(x.label)} <span class="mono ${x.delta >= 0 ? 'pos' : 'neg'}">${x.delta > 0 ? '+' : ''}${x.delta}</span>`).join(' · ')}</div>` : ''}
        ${c.events?.length ? `<div class="drivers">Events: ${c.events.map((e) => `<span class="chip warn">${esc(e.type.replace(/_/g, ' '))}</span> ${e.url ? `<a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.title)}</a>` : esc(e.title)} ${verChip(e.verification)} <span class="muted small">${esc(e.publishedAt || '')}${e.source && !e.url ? ` · ${esc(e.source.label)}` : ''}</span>`).join('<br>')}</div>` : ''}
        ${c.explanation ? `<div class="expl"><span class="chip ${c.explanation.by === 'ai' ? 'ai' : 'rules'}">${c.explanation.by === 'ai' ? 'AI' : 'Rules'}</span> ${esc(c.explanation.text)}</div>` : ''}</div></div>`).join('')
        : `<p class="muted">No changes yet. Changes appear after the second refresh${STATE?.mode === 'demo' ? ' — in demo mode each Refresh advances the demo clock one trading day until the most recent completed session.' : '.'}</p>`}</div>
      <div class="card"><h4 style="margin-top:0">Refresh log</h4><table><tbody>${refreshLog.map((x) => `<tr><td class="mono">${esc(x.asOf)}</td><td>${esc(x.kind)}</td><td class="muted" style="font-size:12px">${esc(x.reason)}${x.failed ? ` <span class="neg">failed: ${esc(x.failed)}</span>` : ''}</td><td class="n">${x.changes}</td></tr>`).join('')}</tbody></table></div></div>`;
}

async function viewPerformance() {
  const { picks, summary, windows, convention, mode } = await get('/api/picks');
  const name = { dividend: 'Dividend' };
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
    + `<div class="sumgrid">${['dividend'].map(sumCard).join('')}</div>`
    + ['dividend'].map(table).join('')
    + (mode === 'live' ? '<p class="muted small">Demo picks are stored separately and never appear in live results.</p>' : '<p class="muted small">These are demo picks on synthetic data. Live picks are stored separately.</p>');
}

async function viewSources() {
  const d = await get('/api/sources');
  const cnt = (k) => d.rows.filter((r) => r.inputs?.[k]?.status === 'ok').length;
  const keys = ['prices', 'dividends', 'dividendFinancials', 'catalysts'];
  const L = { prices: 'Prices', dividends: 'Dividends', financials: 'Fundamentals', dividendFinancials: 'Payout', balance: 'Balance sheet', marketCap: 'Market cap', catalysts: 'Events' };
  app.innerHTML = head('Data', 'Sources and data checks', `Where every input comes from, how current it is, and whether it passed validation. Market date ${fmtDate(d.asOf)}.`)
    + explainer('A stock is only eligible for a ranking when the inputs that ranking needs are present and current. "Empty" means the provider answered and has no records (for example, a company that pays no dividend). "Rate limited", "unavailable" or "invalid" mean the data could not be checked, so the stock is excluded rather than assumed to be fine. "Retained" means today’s request failed and the last good value is shown with its original date.', null, [])
    + `<div class="coverage"><span>Benchmark SPY: <b>${esc(d.benchmark.status || '—')}</b>, last bar ${fmtDate(d.benchmark.lastBar)}</span>${keys.map((k) => `<span>${L[k]}: <b>${cnt(k)}</b>/${d.rows.length} ok</span>`).join('')}</div>
    <div class="cols2" style="grid-template-columns:2fr 1fr;align-items:start"><div class="tablewrap"><table><thead><tr><th>Stock</th>${keys.map((k) => `<th>${L[k]}</th>`).join('')}</tr></thead><tbody>
      ${d.rows.map((r) => `<tr><td>${tk(r.ticker)}</td>${keys.map((k) => { const v = r.inputs?.[k]; return `<td title="${esc([v?.source, v?.note].filter(Boolean).join(' — '))}">${v ? `<span class="chip ${ST_CLASS[v.status] || 'unknown'}">${esc(v.status.replace('_', ' '))}${v.retained ? '*' : ''}</span><div class="muted small">${esc(v.observedAt || '')}</div>` : '—'}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div>
      <div class="card"><div class="place">Data notes</div>
      <p class="muted small">* retained from an earlier refresh. Hover a cell for its source and notes. Live sources: SEC EDGAR (financials, filings), FMP / Nasdaq.com / Yahoo (prices, dividends).</p></div></div>`;
}

async function viewWatchlist(params) {
  const [st, cfg] = [STATE, await get('/api/config')];
  const wl = st.coverage.watchlist;
  app.innerHTML = head('Universe', 'Watchlist', `The ${wl.length} companies the rankings choose from.`)
    + explainer('Add or remove companies here. Every ranking only considers stocks on this list. Changes take effect immediately; a newly added company gets its data at the next refresh. Banks and REITs (real-estate companies) are scored differently, so mark them with the right type.', null, [])
    + `<div class="card" style="margin-bottom:14px"><form class="inline" id="addform">
        <label>Ticker<input name="ticker" required maxlength="10" value="${esc(params.get('add') || '')}" style="text-transform:uppercase"></label>
        <label>Name<input name="name" placeholder="optional"></label>
        <label>Sector<select name="sector" required>${cfg.sectors.map((s) => `<option>${esc(s)}</option>`).join('')}</select></label>
        <label>Type<select name="type"><option value="operating">Operating company</option><option value="bank">Bank</option><option value="reit">REIT</option><option value="insurance">Insurance</option></select></label>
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
  const names = { dividend: 'Dividend picks' };
  const ranks = { dividend: 'dividend' };
  const ex = {};
  for (const [k, v] of Object.entries(ranks)) { const r = await get(`/api/rankings/${k}`); ex[v] = r?.top || null; }
  const rules = (cat) => (ex[cat]?.factors || []).map((f) => `<li><b>${esc(f.label)}</b>: ${esc(f.rule)}</li>`).join('');
  app.innerHTML = head('Method', 'How the scores work', 'Every score comes from fixed, published rules. Nothing is decided by opinion or by AI.')
    + explainer('Each ranking combines several factors. Each factor earns points between zero and its weight, based on a measurable number (for example, dividend yield between 0% and 5%). The points add up to a score out of 100. You can change how much each factor counts using the sliders; the rankings update immediately.', null, ['Score'])
    + Object.keys(names).map((cat) => `<div class="card" style="margin-bottom:14px"><div class="cardhead"><h3>${names[cat]}</h3><span class="muted">min score ${scoring[cat].minScore}${overrides[cat] ? ' · <span class="chip warn">custom weights</span>' : ''}</span></div>
      <form class="weights" data-cat="${cat}">${Object.entries(scoring[cat].weights).map(([k, v]) => `<div class="w"><span>${esc(k)} <span class="muted">(default ${defaults[cat].weights[k]})</span></span><input type="range" min="0" max="50" value="${v}" name="${k}"><input type="number" min="0" max="100" value="${v}" data-n="${k}"></div>`).join('')}
        <div><button class="btn small">Save & re-score</button> <button type="button" class="btn ghost small" data-reset="${cat}">Reset defaults</button></div></form>
      ${rules(cat) ? `<h4>Rules</h4><ul class="tight">${rules(cat)}</ul>` : ''}
      ${cat === 'dividend' ? `<p class="rule">Eligible: nonfinancial operating companies paying a regular dividend. Required data: yield, payout, FCF, consistency. Banks, REITs and insurers are listed separately until sector metrics exist. Special dividends are excluded only when the data labels them special.</p>` : ''}
      </div>`).join('');
  app.querySelectorAll('form.weights').forEach((f) => {
    f.querySelectorAll('input[type=range]').forEach((r) => r.addEventListener('input', () => { f.querySelector(`[data-n="${r.name}"]`).value = r.value; }));
    f.querySelectorAll('input[type=number]').forEach((n) => n.addEventListener('input', () => { f.querySelector(`[name="${n.dataset.n}"]`).value = n.value; }));
    f.addEventListener('submit', async (e) => { e.preventDefault(); const w = {}; f.querySelectorAll('input[type=number]').forEach((n) => (w[n.dataset.n] = Number(n.value))); const r = await post('/api/weights', { category: f.dataset.cat, weights: w }); toast(r.error || 'Weights saved — rankings re-scored'); route(); });
    f.querySelector('[data-reset]').addEventListener('click', async () => { await post('/api/weights', { category: f.dataset.cat, reset: true }); toast('Defaults restored'); route(); });
  });
}

// ---------- router ----------
async function route() {
  const [p, qs] = (location.hash.slice(1) || '/dividends').split('?');
  const params = new URLSearchParams(qs || '');
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#${p}`));
  try {
    if (!STATE) await loadStatus();
    if (p === '/dividends') await viewDividends();
    else if (p === '/changes') await viewChanges();
    else if (p === '/performance') await viewPerformance();
    else if (p === '/watchlist') await viewWatchlist(params);
    else if (p === '/method') await viewMethod();
    else if (p === '/sources') await viewSources();
    else if (p.startsWith('/stock/')) await viewStock(decodeURIComponent(p.slice(7)).toUpperCase());
    else await viewDividends();
  } catch (e) { app.innerHTML = `<div class="nopick"><h2>${'Something went wrong'}</h2><p class="muted">${esc(e.message)}</p></div>`; console.error(e); }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
$('#jump').addEventListener('submit', (e) => { e.preventDefault(); const v = $('#jump-input').value.trim().toUpperCase(); if (v) location.hash = `#/stock/${v}`; $('#jump-input').value = ''; });
$('#refresh-btn').addEventListener('click', async () => {
  const scope = 'daily';
  const b = $('#refresh-btn'); b.disabled = true; b.textContent = 'Refreshing…';
  const r = await post('/api/refresh', { scope });
  b.disabled = false; b.textContent = 'Refresh';
  toast(r.error ? `Refresh failed: ${r.error}` : r.busy ? `Already running: ${r.running}` : r.failed ? `Refresh failed (${r.failed}) — kept rankings from ${r.asOf}` : `Refreshed — as of ${r.asOf}, ${r.changes} change(s)`);
  await loadStatus(); route();
});
route();
