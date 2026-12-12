// Valuation workspace view. Recalculates in the browser with the same model module the server and tests use.
import * as M from './lib/model.js';
import { STATIC, apiUrl, exportUrl } from './static.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x, d = 1) => (x == null || !isFinite(x) ? '—' : `${(x * 100).toFixed(d)}%`);
const spct = (x, d = 1) => (x == null || !isFinite(x) ? '—' : `<span class="${x >= 0 ? 'pos' : 'neg'}">${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)}%</span>`);
const usd = (x, d = 2) => (x == null || !isFinite(x) ? '—' : `$${Number(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`);
const mm = (x) => (x == null || !isFinite(x) ? '—' : `${x < 0 ? '(' : ''}${Math.abs(x / 1e6).toLocaleString('en-US', { maximumFractionDigits: 0 })}${x < 0 ? ')' : ''}`);
const bn = (x) => (x == null || !isFinite(x) ? '—' : `$${(x / 1e9).toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 })}B`);
const mult = (x) => (x == null || !isFinite(x) ? '—' : `${x.toFixed(1)}×`);
const fmtDate = (d) => (d ? new Date(`${String(d).slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
const link = (url, text) => (url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${text}</a>` : text);
const KIND = { reported: ['Reported', 'k-rep'], calculated: ['Calculated', 'k-calc'], assumption: ['Assumption', 'k-asm'] };
const kchip = (k) => `<span class="kchip ${KIND[k]?.[1] || ''}">${KIND[k]?.[0] || k}</span>`;
const VSTAT = { verified: ['Verified in filing', 'good'], 'components-verified': ['Components verified', 'good'], 'number-only': ['Number found, label not confirmed', 'warn'], 'not-found': ['Not found in document', 'bad'], 'components-partly-verified': ['Some components unverified', 'warn'], 'document-unavailable': ['Document unavailable', 'bad'], 'not-checked': ['Not checked', 'unknown'], pending: ['Not checked', 'unknown'] };
const vchip = (v) => { const [t, c] = VSTAT[v?.status] || [v?.status || '—', 'unknown']; return `<span class="chip ${c}" title="${esc(v?.snippet || v?.reason || '')}">${esc(t)}</span>`; };

let A = null, base = null, defaults = null, sourcesByKey = {};

function sourceCell(i) {
  if (!i) return '';
  if (i.kind === 'calculated') return `<span class="muted small">${esc(i.formula || '')}</span>`;
  return `${link(i.source?.url, esc(`${i.source?.form} ${i.source?.fiscalPeriod || ''}`))} ${vchip(i.verification)}`;
}

export async function viewValuation(ticker) {
  const app = $('#app');
  const sel = await fetch(apiUrl('/api/valuation')).then((r) => r.json());
  const t = ticker || sel.ticker;
  if (!t) { app.innerHTML = `<div class="nopick"><h2>No company selected</h2><p class="muted">${esc(sel.reason || '')}</p></div>`; return; }
  const res = await fetch(apiUrl(`/api/valuation/${t}`));
  const a = res.ok || !STATIC ? await res.json() : { error: 'The website snapshot includes the selected company only. Run the app locally to build others.' };
  if (!res.ok) {
    app.innerHTML = `<div class="nopick"><h2>${esc(t)}: valuation dataset not built yet</h2><p class="muted">${esc(a.error || '')}</p>
      ${STATIC ? '' : '<p><button class="btn" id="v-build">Build dataset from SEC filings</button></p>'}<p class="muted small">Selection rule: ${esc(sel.rule || '')}</p></div>`;
    $('#v-build')?.addEventListener('click', async () => { await fetch(`/api/valuation/${t}/refresh`, { method: 'POST' }); $('#v-build').textContent = 'Building… refresh this page in two minutes'; $('#v-build').disabled = true; });
    return;
  }
  A = a; base = a.base; defaults = { ...a.assumptions };
  for (const i of a.sources) sourcesByKey[`${i.key}@${i.period.end}@${i.period.type}`] = i;
  const S = a.subject, rk = S.ranking;
  app.innerHTML = `
  <div class="vhead">
    <div class="eyebrow">Valuation · ${rk ? `#${rk.rank} of ${rk.of} in ${esc(rk.category)} on ${fmtDate(rk.date)} (score ${rk.score})` : 'not currently ranked'}</div>
    <h1>${esc(S.name)} <span class="muted">${esc(S.ticker)}</span></h1>
    <p class="question">What would have to be true about this business for today's share price to make sense?</p>
    <div class="meta">Price ${usd(S.price?.close)} — ${esc(S.price?.convention || 'close')} on ${fmtDate(S.price?.date)} (${esc(S.price?.source || '')}, fetched ${esc((S.price?.fetchedAt || '').slice(0, 16).replace('T', ' '))} UTC)
      · Latest filing period: quarter ended ${fmtDate(S.filingPeriod.latest?.end)} (10-Q) · Fiscal years ${S.filingPeriod.fiscalYears.map((x) => x.slice(0, 4)).join(', ')}
      · Dataset built ${esc((a.builtAt || '').slice(0, 16).replace('T', ' '))} UTC</div>
    ${a.retrievalError ? `<div class="flag stale">Live retrieval failed ${esc(a.retrievalError.at.slice(0, 16))} (${esc(a.retrievalError.reason)}). Showing the last verified snapshot dated ${fmtDate(a.asOf)}.</div>` : ''}
    <div class="legend">${kchip('reported')} figure from a filing ${kchip('calculated')} computed from reported figures ${kchip('assumption')} analyst choice</div>
  </div>
  <div id="v-tiles" class="vtiles"></div>
  <div class="vgrid">
    <section class="card vassume"><div class="row"><h2>Assumptions</h2><button class="btn ghost" id="v-reset">Reset</button></div><div id="v-assume"></div></section>
    <section class="card"><h2>Discounted cash flow</h2><div id="v-dcf"></div></section>
  </div>
  <section class="card"><h2>Reverse DCF — the growth the price implies</h2><div id="v-reverse"></div></section>
  <section class="card"><h2>What moves the value most</h2><div id="v-sens"></div></section>
  <section class="card"><h2>Historical financials (${esc(S.filingPeriod.fiscalYears[0].slice(0, 4))}–${esc(S.filingPeriod.fiscalYears.at(-1).slice(0, 4))} and TTM)</h2>${historyTable(a)}</section>
  ${acquisitionHtml(a)}
  ${eqHtml(a)}
  <section class="card"><h2>Sources and verification</h2>${sourcesHtml(a)}</section>
  <section class="card"><h2>Exports</h2><ul class="tight">
    <li><a href="${exportUrl(`${esc(S.ticker)}_valuation_model.xlsx`)}">Excel model (formula-driven)</a></li>
    <li><a href="${exportUrl(`${esc(S.ticker)}_valuation_model_TEST_with_errors.xlsx`)}">Test copy with documented errors</a> · <a href="${exportUrl(`${esc(S.ticker)}_audit_report.json`)}">audit results</a></li>
    <li><a href="${exportUrl(`${esc(S.ticker)}_acquisition_pitch.pptx`)}">Acquisition pitch (5 slides)</a></li></ul>
    <p class="muted small">Exports are generated by <code>python3 scripts/export_workbook.py</code>, <code>scripts/audit_workbook.py</code> and <code>scripts/export_pitch.py</code> from <code>/api/valuation/${esc(S.ticker)}</code>.</p></section>`;
  renderAssumptions();
  recalc();
  $('#v-reset').addEventListener('click', () => { Object.assign(A.assumptions, defaults); renderAssumptions(); recalc(); });
}

function renderAssumptions() {
  const p = A.provenance;
  $('#v-assume').innerHTML = M.ASSUMPTION_KEYS.map((k) => {
    const h = p[k]?.history || {};
    const hs = Object.entries(h).map(([y, v]) => `${y}: ${pct(v)}`).join(' · ');
    const changed = Math.abs(A.assumptions[k] - defaults[k]) > 1e-9;
    return `<div class="arow ${changed ? 'changed' : ''}"><label for="a-${k}">${esc(A.labels[k])} ${kchip('assumption')}</label>
      <div class="ainput"><input id="a-${k}" data-k="${k}" type="number" step="${k === 'wacc' || k === 'terminalGrowth' ? 0.1 : 0.1}" value="${(A.assumptions[k] * 100).toFixed(2)}"><span>%</span></div>
      <div class="abasis">${esc(p[k]?.basis || '')}${hs ? `<div class="muted">History: ${hs}</div>` : ''}</div></div>`;
  }).join('');
  document.querySelectorAll('#v-assume input').forEach((el) => el.addEventListener('input', () => {
    const v = Number(el.value) / 100; if (!isFinite(v)) return;
    A.assumptions[el.dataset.k] = v; el.closest('.arow').classList.toggle('changed', Math.abs(v - defaults[el.dataset.k]) > 1e-9); recalc();
  }));
}

function recalc() {
  const a = A.assumptions, d = M.runDcf(base, a);
  if (d.error) { $('#v-tiles').innerHTML = `<div class="flag bad">${esc(d.error)}</div>`; $('#v-dcf').innerHTML = ''; $('#v-reverse').innerHTML = ''; $('#v-sens').innerHTML = ''; return; }
  const r = M.reverseDcf(base, a), s = M.sensitivities(base, a), top = s[0];
  const hist = A.provenance.revenueGrowth;
  $('#v-tiles').innerHTML = `
    <div class="tile"><div class="tl">Market price</div><div class="tv">${usd(base.price)}</div><div class="ts">close ${fmtDate(A.subject.price.date)}</div></div>
    <div class="tile"><div class="tl">Modeled value per share</div><div class="tv">${usd(d.perShare)}</div><div class="ts">${spct(d.vsPrice)} vs price · terminal value ${pct(d.tvShare, 0)} of EV</div></div>
    <div class="tile hi"><div class="tl">Implied revenue growth</div><div class="tv">${r.solved ? pct(r.growth) : 'no solution'}</div><div class="ts">per year for 5 years · history ${pct(defaults.revenueGrowth)} (CAGR)</div></div>
    <div class="tile"><div class="tl">Most influential assumption</div><div class="tv small">${esc(top.label)}</div><div class="ts">±${(top.delta * 100).toFixed(1)} pts moves value ${usd(top.low.perShare, 0)}–${usd(top.high.perShare, 0)}</div></div>`;
  // DCF table + bridge
  const Y = d.years, b = base;
  const row = (lbl, f, cls = '') => `<tr class="${cls}"><td>${lbl}</td>${Y.map((y) => `<td class="n">${f(y)}</td>`).join('')}</tr>`;
  $('#v-dcf').innerHTML = `<p class="muted small">$ millions. Year 1 starts after the latest balance sheet (${fmtDate(b.baseEnd)}); cash flows are discounted from the valuation date (${fmtDate(b.valuationDate)}) to each year end.</p>
    <div class="tablewrap"><table class="fin"><thead><tr><th></th>${Y.map((y) => `<th class="n">Yr ${y.t}<div class="muted">${y.end.slice(0, 7)}</div></th>`).join('')}</tr></thead><tbody>
    ${row('Revenue', (y) => mm(y.revenue))}${row('Operating income', (y) => mm(y.ebit))}${row('× (1 − tax) = NOPAT', (y) => mm(y.nopat))}
    ${row('+ D&A', (y) => mm(y.da))}${row('− Capital expenditures', (y) => mm(-y.capex))}${row('− Increase in operating working capital', (y) => mm(-y.dOwc))}
    ${row('Unlevered free cash flow', (y) => mm(y.ufcf), 'tot')}${row('Discount factor', (y) => y.df.toFixed(4))}${row('Present value', (y) => mm(y.pv))}</tbody></table></div>
    <table class="bridge"><tbody>
      <tr><td>PV of forecast cash flows</td><td class="n">${mm(d.pvForecast)}</td></tr>
      <tr><td>PV of terminal value (${pct(a.terminalGrowth)} growth; ${pct(d.tvShare, 0)} of EV)</td><td class="n">${mm(d.pvTv)}</td></tr>
      <tr class="tot"><td>Enterprise value</td><td class="n">${mm(d.ev)}</td></tr>
      <tr><td>+ Cash and short-term investments ${srcRef('cash', b.baseEnd)}</td><td class="n">${mm(b.cash)}</td></tr>
      <tr><td>− Total debt (current + long-term) ${srcRef('noncurrentDebt', b.baseEnd)}</td><td class="n">${mm(-b.debt)}</td></tr>
      <tr><td>− Pension and other claims (accrued pension after tax${A.baseDetail.nci ? ' + noncontrolling interests' : ''}) ${srcRef('pensionLiability', b.baseEnd)}</td><td class="n">${mm(-b.otherClaims)}</td></tr>
      <tr class="tot"><td>Equity value</td><td class="n">${mm(d.equity)}</td></tr>
      <tr><td>÷ Shares outstanding ${(b.shares / 1e6).toFixed(1)}M (cover page of the latest 10-Q, as of ${fmtDate(A.subject.filingPeriod.shares?.period.end)}) ${link(A.subject.filingPeriod.shares?.source.url, 'source')}</td><td class="n"></td></tr>
      <tr class="tot"><td>Value per share</td><td class="n">${usd(d.perShare)}</td></tr>
      <tr><td>vs. price ${usd(b.price)}</td><td class="n">${spct(d.vsPrice)}</td></tr></tbody></table>`;
  // reverse DCF
  const held = M.ASSUMPTION_KEYS.filter((k) => k !== 'revenueGrowth').map((k) => `<li>${esc(A.labels[k])}: <b>${pct(a[k], 2)}</b></li>`).join('');
  const peers = A.peers.map((p) => `<tr><td>${esc(p.ticker)} <span class="muted">${esc(p.name)}</span></td><td class="n">${pct(p.historicalCagr)}</td><td class="n">${pct(p.ttmGrowth)}</td><td class="n">${p.impliedGrowth != null ? pct(p.impliedGrowth) : `<span class="muted" title="${esc(p.reverseNote || '')}">n/a</span>`}</td><td class="n">${pct(p.wacc)}</td></tr>`).join('');
  $('#v-reverse').innerHTML = `<div class="cols2r"><div>
      ${r.solved ? `<p class="big">At ${usd(base.price)}, the market is pricing <b>${pct(r.growth)}</b> revenue growth a year for five years, against ${pct(defaults.revenueGrowth)} a year over FY${esc(A.history[0].end.slice(0, 4))}–FY${esc(A.history.at(-1).end.slice(0, 4))}.</p>
        <p class="muted small">Check: substituting ${(r.growth * 100).toFixed(4)}% gives ${usd(r.check.perShare, 4)} per share vs ${usd(r.check.price, 2)} — difference ${usd(Math.abs(r.check.diff), 6)} (${r.check.withinOneCent ? 'within one cent' : 'NOT within one cent'}). Search range ${pct(r.range.lo, 0)} to ${pct(r.range.hi, 0)}.</p>`
      : `<p class="big">No growth rate between ${pct(r.range.lo, 0)} and ${pct(r.range.hi, 0)} reproduces the price.</p><p>${esc(r.reason)}</p>`}
      <table class="mini"><thead><tr><th>Company</th><th class="n">Hist. CAGR</th><th class="n">TTM growth</th><th class="n">Implied growth</th><th class="n">WACC</th></tr></thead><tbody>
      <tr class="hl"><td>${esc(A.subject.ticker)} <span class="muted">this model</span></td><td class="n">${pct(defaults.revenueGrowth)}</td><td class="n">${pct(A.provenance.revenueGrowth ? (A.ttm.revenue / A.history.at(-1).revenue - 1) : null)}</td><td class="n">${r.solved ? pct(r.growth) : 'n/a'}</td><td class="n">${pct(a.wacc)}</td></tr>${peers}</tbody></table>
      <p class="muted small">Peers: ${esc(A.notes.peers || '')} Each peer's implied growth uses the same method with its own history, balance sheet and price on ${fmtDate(A.asOf)}.</p></div>
    <div><h4>Held fixed while solving</h4><ul class="tight small">${held}</ul></div></div>`;
  // sensitivities
  const max = Math.max(...s.filter((x) => x.swing).map((x) => Math.max(Math.abs(x.high.perShare - x.base), Math.abs(x.low.perShare - x.base))));
  $('#v-sens').innerHTML = `<p class="muted small">Each assumption moved by the range shown, all others at their current values. Value per share; base ${usd(d.perShare)}.</p>
    <div class="tornado">${s.map((x) => { if (x.error) return `<div class="trow"><div class="tlab">${esc(x.label)}</div><div class="muted">${esc(x.error)}</div></div>`;
      const lo = Math.min(x.low.perShare, x.high.perShare) - x.base, hi = Math.max(x.low.perShare, x.high.perShare) - x.base;
      return `<div class="trow"><div class="tlab">${esc(x.label)} <span class="muted">±${(x.delta * 100).toFixed(1)} pts</span></div><div class="tbar"><i style="left:${50 + lo / max * 50}%;width:${(hi - lo) / max * 50}%"></i><b style="left:50%"></b></div><div class="tval">${usd(Math.min(x.low.perShare, x.high.perShare), 0)} – ${usd(Math.max(x.low.perShare, x.high.perShare), 0)}</div></div>`; }).join('')}</div>
    ${gridHtml(a)}`;
}
function srcRef(key, end) { const i = sourcesByKey[`${key}@${end}@instant`]; return i?.status === 'ok' ? `<span class="muted small">${link(i.source.url, `${esc(i.source.form)} ${fmtDate(end)}`)}</span>` : ''; }
function gridHtml(a) {
  const xs = [-0.01, -0.005, 0, 0.005, 0.01].map((x) => a.wacc + x), ys = [-0.005, -0.0025, 0, 0.0025, 0.005].map((x) => a.terminalGrowth + x);
  const g = M.grid(base, a, 'wacc', xs, 'terminalGrowth', ys);
  return `<h4>Value per share: WACC × terminal growth</h4><table class="mini grid"><thead><tr><th>g \\ WACC</th>${xs.map((x) => `<th class="n">${pct(x, 1)}</th>`).join('')}</tr></thead><tbody>
    ${ys.map((y, i) => `<tr><th>${pct(y, 2)}</th>${g[i].map((v, j) => `<td class="n ${i === 2 && j === 2 ? 'hl' : ''} ${v != null && v >= base.price ? 'pos' : 'neg'}">${v == null ? '—' : usd(v, 0)}</td>`).join('')}</tr>`).join('')}</tbody></table>
    <p class="muted small">Green: at or above the price of ${usd(base.price)}.</p>`;
}

function historyTable(a) {
  const H = a.history, T = a.ttm;
  const cell = (key, end, v, type = 'FY') => { const i = a.sources.find((s) => s.key === key && s.period.end === end && s.period.type === type); return `<td class="n" title="${esc(i ? `${i.concept} · ${i.source?.title} · ${i.statement}` : '')}">${i?.status === 'ok' ? link(i.source.url, mm(v)) : mm(v)}${i?.verification?.status === 'verified' ? '' : i ? '<sup class="neg">†</sup>' : ''}</td>`; };
  const r = (lbl, key, f, kind = 'reported') => `<tr><td>${lbl} ${kchip(kind)}</td>${H.map((h) => (kind === 'reported' ? cell(key, h.end, h[f]) : `<td class="n">${typeof f === 'function' ? f(h) : mm(h[f])}</td>`)).join('')}<td class="n">${kind === 'reported' && T[f] != null ? mm(T[f]) : typeof f === 'function' ? '' : '—'}</td></tr>`;
  return `<p class="muted small">$ millions. Reported figures link to the filing they come from; † = not confirmed in the document text (see Sources). TTM = fiscal year + year-to-date − prior year-to-date (calculated).</p>
  <div class="tablewrap"><table class="fin"><thead><tr><th></th>${H.map((h) => `<th class="n">FY${h.end.slice(0, 4)}</th>`).join('')}<th class="n">TTM ${esc(T.end)}</th></tr></thead><tbody>
  ${r('Revenue', 'revenue', 'revenue')}${r('Operating income', 'operatingIncome', 'ebit')}${r('Depreciation & amortization', 'da', 'da')}${r('Capital expenditures', 'capex', 'capex')}
  ${r('Operating working capital (year end)', null, (h) => mm(h.owc), 'calculated')}${r('Increase in operating working capital', null, (h) => mm(h.dOwc), 'calculated')}
  ${r('Operating margin', null, (h) => pct(h.margin), 'calculated')}${r('Effective tax rate', null, (h) => pct(h.taxRate), 'calculated')}
  ${r('Unlevered free cash flow (historical)', null, (h) => mm(h.ufcf), 'calculated')}</tbody></table></div>
  <p class="muted small">Operating working capital = (current assets − cash − short-term investments) − (current liabilities − current debt − short-term borrowings): cash and financing debt are excluded.</p>`;
}

function acquisitionHtml(a) {
  const q = a.acquisition; if (!q?.targets?.length) return '';
  const T = q.targets.filter((t) => t.status === 'ok'), rec = T.find((t) => t.ticker === q.recommended);
  const rows = (lbl, f) => `<tr><td>${lbl}</td>${T.map((t) => `<td class="n ${t.ticker === q.recommended ? 'hl' : ''}">${f(t)}</td>`).join('')}</tr>`;
  return `<section class="card"><h2>Acquisition pitch: ${esc(a.subject.name)} as a hypothetical buyer</h2>
    <h4>What the buyer says it needs</h4><ul class="tight small">${q.needs.map((n) => `<li><b>${esc(n.need)}.</b> ${esc(n.evidence)} ${link(n.url, esc(n.source))}</li>`).join('')}</ul>
    <h4>Targets on ${fmtDate(a.asOf)} prices (financials: trailing twelve months to each company's latest filing)</h4>
    <div class="tablewrap"><table class="mini"><thead><tr><th></th>${T.map((t) => `<th class="n">${esc(t.ticker)}${t.ticker === q.recommended ? ' ★' : ''}</th>`).join('')}</tr></thead><tbody>
    ${rows('Revenue (TTM)', (t) => bn(t.revenueTtm))}${rows('Revenue CAGR (3 FY)', (t) => pct(t.revenueCagr))}${rows('Operating margin (TTM)', (t) => pct(t.ebitMargin))}
    ${rows('Market cap', (t) => bn(t.marketCap))}${rows('Enterprise value', (t) => bn(t.ev))}${rows('EV / revenue', (t) => mult(t.evToRevenue))}${rows('EV / EBITDA', (t) => mult(t.evToEbitda))}${rows('EV / EBIT', (t) => mult(t.evToEbit))}
    ${rows('Financials through', (t) => esc(t.financialPeriod))}${rows('Price', (t) => `${usd(t.price?.close)} <span class="muted">${esc(t.price?.date || '')}</span>`)}
    ${rows('Walk-away price / share', (t) => usd(t.walkAway?.ceilingPerShare))}${rows('…if half the synergies arrive', (t) => usd(t.walkAwayHalf?.ceilingPerShare))}
    ${rows(`Offer at ${pct(T[0]?.offerPremium, 0)} premium`, (t) => `${usd(t.offerPerShare)} ${t.feasible ? '<span class="pos">fits</span>' : '<span class="neg">exceeds</span>'}`)}</tbody></table></div>
    <div class="targets">${T.map((t) => `<div class="tcard ${t.ticker === q.recommended ? 'rec' : ''}"><h4>${esc(t.name)} (${esc(t.ticker)})${t.ticker === q.recommended ? ' — recommended' : ''}</h4>
      <p class="small"><b>Need addressed:</b> ${esc(t.need?.need || '')}. ${esc(t.fit || '')}</p>
      <ul class="tight small">${t.evidence.map((e) => `<li><span class="chip info">${esc(e.type)}</span> ${esc(e.text)} ${link(e.url, esc(e.source))}</li>`).join('')}</ul>
      <p class="small"><b>Integration risk:</b> ${esc(t.integrationRisk || '')}</p></div>`).join('')}</div>
    ${rec ? walkHtml(rec, q.config) : ''}</section>`;
}
function walkHtml(t, c) {
  const w = t.walkAway, h = t.walkAwayHalf;
  const r = (lbl, a, b, kind) => `<tr><td>${lbl} ${kind ? kchip(kind) : ''}</td><td class="n">${a}</td><td class="n">${b}</td></tr>`;
  return `<h4>Walk-away price for ${esc(t.name)}</h4><table class="mini"><thead><tr><th></th><th class="n">Full synergies</th><th class="n">Half synergies</th></tr></thead><tbody>
    ${r('Standalone equity value (unaffected market cap)', bn(w.standalone), bn(h.standalone), 'calculated')}
    ${r(`+ PV of after-tax synergies (run-rate ${pct(c.runRateSynergyPctOfTargetRevenue)} of revenue)`, bn(w.pvSynergies), bn(h.pvSynergies), 'assumption')}
    ${r(`− PV of after-tax integration costs (${c.integrationCostMultiple}× run-rate)`, bn(-w.pvIntegration), bn(-h.pvIntegration), 'assumption')}
    ${r(`− Value retained for the buyer (${pct(c.buyerRetainedShare, 0)} of net synergies)`, bn(-w.retainedForBuyer), bn(-h.retainedForBuyer), 'assumption')}
    <tr class="tot"><td>Walk-away equity value</td><td class="n">${bn(w.ceilingEquity)}</td><td class="n">${bn(h.ceilingEquity)}</td></tr>
    <tr class="tot"><td>Per share (max premium)</td><td class="n">${usd(w.ceilingPerShare)} (${spct(w.ceilingPremium)})</td><td class="n">${usd(h.ceilingPerShare)} (${spct(h.ceilingPremium)})</td></tr></tbody></table>
    <p class="muted small">${esc(c.synergyNote)} ${esc(c.integrationNote)} ${esc(c.retainedNote)} Synergies discounted at the buyer's WACC.</p>`;
}

function eqHtml(a) {
  const e = a.earningsQuality; if (!e) return '';
  const cls = { timing: 'good', persistent: 'bad', unresolved: 'warn', 'one-time base effect': 'info' };
  const ex = (r, title) => r ? `<div class="tcard"><h4>${title}: ${esc(r.label)} vs ${esc(r.priorLabel)}</h4>
      <p class="small">Net income ${mm(r.niPrior)} → ${mm(r.ni)} (${mm(r.dNi)}); operating cash flow ${mm(r.ocfPrior)} → ${mm(r.ocf)} (${mm(r.dOcf)}) — $ millions.</p>
      <p class="small">${esc(r.why || '')}</p>
      <table class="mini"><thead><tr><th>Cash effect vs prior year</th><th class="n">${esc(r.priorLabel)}</th><th class="n">${esc(r.label)}</th><th class="n">Change</th><th>Evidence</th></tr></thead><tbody>
      ${r.driverDeltas.slice(0, 5).map((d) => `<tr><td>${esc(d.label)}</td><td class="n">${mm(d.prior)}</td><td class="n">${mm(d.now)}</td><td class="n">${mm(d.delta)}</td><td class="small">${[...new Map(d.sources.map((s) => [s.url, s])).values()].map((s) => link(s.url, esc(s.form))).join(' ')}</td></tr>`).join('')}</tbody></table>
      ${r.followUp ? `<p class="small muted">Follow-up: ${r.followUp.drivers.map((d) => `${esc(d.label)} ${mm(d.thisQuarter)} then ${d.next.map(mm).join(', ')}`).join('; ')} (${esc(r.followUp.quarters.join(', '))}).</p>` : ''}
      ${(r.quarter.mdna || []).slice(0, 1).map((m) => `<blockquote class="small">${esc(m.text)} ${link(m.url, 'filing')}</blockquote>`).join('')}</div>` : `<div class="tcard"><h4>${title}</h4><p class="small muted">The filings in this window do not show one.</p></div>`;
  return `<section class="card"><h2>Earnings quality: profit vs operating cash flow</h2><p class="muted small">${esc(e.method)}</p>
    <div class="tablewrap"><table class="mini"><thead><tr><th>Quarter</th><th class="n">Net income</th><th class="n">Δ vs year ago</th><th class="n">Operating cash flow</th><th class="n">Δ vs year ago</th><th>Finding</th></tr></thead><tbody>
    ${e.comparisons.map((r) => `<tr class="${r.flag ? 'flagrow' : ''}"><td>${esc(r.label)}</td><td class="n">${mm(r.ni)}</td><td class="n">${mm(r.dNi)}</td><td class="n">${link(r.quarter.filing?.url, mm(r.ocf))}${r.quarter.ocfBasis.derived ? '<sup title="derived from year-to-date figures">d</sup>' : ''}</td><td class="n">${mm(r.dOcf)}</td><td>${r.flag ? `<span class="chip ${cls[r.classification] || 'warn'}">${esc(r.classification)}</span>` : '<span class="muted small">—</span>'}</td></tr>`).join('')}</tbody></table></div>
    <p class="muted small">$ millions. d = derived from year-to-date disclosures.</p>
    <div class="targets">${ex(e.examples.timing, 'Timing-related example')}${ex(e.examples.persistent, 'Persistent divergence')}${e.flagged.filter((r) => r.classification === 'unresolved').map((r) => ex(r, 'Unresolved')).join('')}</div></section>`;
}

function sourcesHtml(a) {
  const v = a.verification, used = a.sources.filter((i) => i.status === 'ok');
  return `<p class="small">${v.verified} of ${v.total} reported figures confirmed in the filing text${v.numberOnly ? `, ${v.numberOnly} found without a matching line label` : ''}${v.notFound ? `, ${v.notFound} not found in the document` : ''}. Look-ahead check: latest filing used was filed ${fmtDate(a.lookAhead.maxFiled)}, price dated ${fmtDate(a.lookAhead.priceDate)}, risk-free rate dated ${fmtDate(a.lookAhead.riskFreeDate)} — ${a.lookAhead.ok ? '<span class="pos">nothing after the valuation date</span>' : '<span class="neg">data after the valuation date</span>'}.</p>
    <h4>Coverage gaps</h4><ul class="tight small">${a.gaps.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>
    <details><summary>All ${a.sources.length} inputs (reported figures with their filing, table and verification)</summary><div class="tablewrap"><table class="mini src"><thead><tr><th>Input</th><th>Period</th><th class="n">Value</th><th>Units as reported</th><th>Filing</th><th>Table / section</th><th>Verification</th></tr></thead><tbody>
    ${a.sources.map((i) => `<tr class="${i.status !== 'ok' ? 'dim' : ''}"><td>${esc(i.label)} ${kchip(i.kind)}<div class="muted small">${esc(i.concept || '')}</div></td><td>${esc(i.period.label)}</td><td class="n">${i.status === 'ok' ? (i.units === 'shares' ? (i.value / 1e6).toFixed(1) + 'M sh' : mm(i.value)) : '<span class="muted">missing</span>'}</td>
      <td class="small">${esc(i.verification?.reportedScale ? `$ ${i.verification.reportedScale} (shown as ${i.verification.reportedAs})` : '')}</td>
      <td class="small">${i.status === 'ok' ? `${link(i.source.url, esc(i.source.title))}` : esc(i.reason || '')}</td><td class="small">${esc(i.verification?.section || i.statement || '')}</td><td>${i.status === 'ok' ? vchip(i.verification) : ''}${i.verification?.snippet ? `<div class="muted small snip">${esc(i.verification.snippet)}</div>` : ''}</td></tr>`).join('')}</tbody></table></div></details>`;
}
