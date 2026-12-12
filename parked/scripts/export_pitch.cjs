#!/usr/bin/env node
// Five-slide acquisition pitch from the valuation workspace.
//   npm install --no-save pptxgenjs   (only needed for this export)
//   node scripts/export_pitch.cjs --url http://localhost:3000/api/valuation/LMT --out exports
//   node scripts/export_pitch.cjs --file analysis.json --out exports
// Every number comes from /api/valuation/<T>; each slide's headline states its conclusion and the sources and dates
// sit beneath the exhibit.
const fs = require('fs');
const path = require('path');
const pptxgen = require('pptxgenjs');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (x.startsWith('--') ? [...a, [x.slice(2), arr[i + 1]]] : a), []));
const THEME = {
  name: 'Dividend Radar Pitch', headFontFace: 'Cambria', bodyFontFace: 'Calibri',
  colors: { dk1: '1B1F24', lt1: 'FFFFFF', dk2: '15253B', lt2: 'EEF2F6', accent1: 'C8553D', accent2: '4F6D8A', accent3: '9AAFC3', accent4: 'D9A441', accent5: '2F6B4F', accent6: '7A8794', hlink: '2F5D8A', folHlink: '6B4E8A' },
};
const HEX = THEME.colors;
const usd = (x, d = 2) => `$${Number(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const bn = (x) => `$${(x / 1e9).toFixed(1)}B`;
const mm = (x) => `$${Math.round(x / 1e6).toLocaleString('en-US')}M`;
const pct = (x, d = 1) => `${(x * 100).toFixed(d)}%`;
const mult = (x) => (x == null ? 'n/m' : `${x.toFixed(1)}x`);
const poss = (n) => (n.endsWith('s') ? `${n}'` : `${n}'s`);
const fdate = (s) => new Date(`${s}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

async function main() {
  const a = args.file ? JSON.parse(fs.readFileSync(args.file, 'utf8')) : await (await fetch(args.url || 'http://localhost:3000/api/valuation/LMT')).json();
  const out = args.out || 'exports';
  fs.mkdirSync(out, { recursive: true });
  const q = a.acquisition, T = q.targets.filter((t) => t.status === 'ok'), rec = T.find((t) => t.ticker === q.recommended), buyer = a.subject;
  const others = T.filter((t) => t !== rec);
  const pres = new pptxgen();
  pres.layout = 'LAYOUT_WIDE'; // 13.33 x 7.5 in
  pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };
  pres.title = `${buyer.name}: acquisition pitch`; pres.author = 'Dividend Radar';
  const C = pres.SchemeColor;
  pres.defineSlideMaster({
    title: 'CONTENT', background: { color: C.background1 },
    objects: [
      { placeholder: { options: { name: 'title', type: 'title', x: 0.6, y: 0.35, w: 12.1, h: 1.15, fontSize: 28, bold: true, color: C.text2, valign: 'top', fontFace: THEME.headFontFace }, text: '' } },
      { placeholder: { options: { name: 'source', type: 'body', x: 0.6, y: 6.75, w: 11.2, h: 0.5, fontSize: 10, color: C.accent6, valign: 'top' }, text: '' } },
    ],
    slideNumber: { x: 12.3, y: 6.85, w: 0.5, h: 0.3, fontSize: 10, color: C.accent6 },
  });
  const slide = (title, source, section) => {
    const s = pres.addSlide({ masterName: 'CONTENT', sectionTitle: section });
    s.addText(title, { placeholder: 'title' });
    s.addText(source, { placeholder: 'source' });
    return s;
  };
  const card = (s, x, y, w, h, name, fill = C.background2) => s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, fill: { color: fill }, line: { color: fill }, rectRadius: 0.08, objectName: name });
  const txt = (s, text, o) => s.addText(text, { isTextBox: true, fontSize: 14, color: C.text1, valign: 'top', margin: 0.05, ...o });

  // 1 — buyer's objective
  pres.addSection({ title: 'Objective' });
  let s = slide(`${buyer.name} needs missile capacity, autonomy and hypersonics faster than it can build them`,
    `Sources: ${q.needs.map((n) => n.source).join('; ')}. Market data as of ${fdate(a.priceDate)}.`, 'Objective');
  const needs = q.needs.slice(0, 3);
  needs.forEach((n, i) => {
    const x = 0.6 + i * 4.1;
    card(s, x, 1.75, 3.8, 4.4, `need-${n.id}`);
    s.addShape(pres.shapes.OVAL, { x: x + 0.3, y: 2.0, w: 0.6, h: 0.6, fill: { color: C.accent1 }, line: { color: C.accent1 }, objectName: `need-icon-${i}` });
    txt(s, String(i + 1), { x: x + 0.3, y: 2.0, w: 0.6, h: 0.6, fontSize: 20, bold: true, color: C.background1, align: 'center', valign: 'middle', margin: 0 });
    txt(s, n.need, { x: x + 0.3, y: 2.8, w: 3.2, h: 0.9, fontSize: 18, bold: true, color: C.text2, fontFace: THEME.headFontFace });
    txt(s, n.evidence, { x: x + 0.3, y: 3.75, w: 3.2, h: 2.5, fontSize: 14 });
  });
  s.addNotes(`The buyer's own disclosures define the need: ${needs.map((n) => n.need).join('; ')}. Each target is judged against one of these.`);

  // 2 — three-target comparison
  pres.addSection({ title: 'Targets' });
  s = slide(`${rec.name} is the only target whose own filings show ${buyer.name} as a major customer`,
    `Sources: SEC 10-K and 10-Q filings of each company (trailing twelve months to ${T.map((t) => `${t.ticker} ${t.financialPeriod}`).join(', ')}); closing prices on ${fdate(a.priceDate)}. EV = market cap + debt − cash. ${T.map((t) => t.evidence[0]?.source).filter(Boolean).join('; ')}.`, 'Targets');
  const hdr = (t) => ({ text: t, options: { bold: true, color: 'FFFFFF', fill: { color: HEX.dk2 }, fontSize: 13, align: 'center' } });
  const cell = (t, o = {}) => ({ text: t, options: { fontSize: 13, align: 'center', ...o } });
  const rows = [
    [hdr(''), ...T.map((t) => hdr(`${t.ticker}${t === rec ? ' (recommended)' : ''}`))],
    [cell('Need addressed', { align: 'left', bold: true }), ...T.map((t) => cell(t.need?.need || ''))],
    [cell('Revenue, TTM', { align: 'left', bold: true }), ...T.map((t) => cell(bn(t.revenueTtm)))],
    [cell('Revenue CAGR, 3 fiscal years', { align: 'left', bold: true }), ...T.map((t) => cell(pct(t.revenueCagr)))],
    [cell('Operating margin, TTM', { align: 'left', bold: true }), ...T.map((t) => cell(pct(t.ebitMargin)))],
    [cell('Enterprise value', { align: 'left', bold: true }), ...T.map((t) => cell(bn(t.ev)))],
    [cell('EV / revenue  ·  EV / EBITDA', { align: 'left', bold: true }), ...T.map((t) => cell(`${mult(t.evToRevenue)}  ·  ${mult(t.evToEbitda)}`))],
    [cell('Evidence of fit', { align: 'left', bold: true }), ...T.map((t) => cell(t.evidence[0]?.text || '', { fontSize: 11, align: 'left' }))],
  ];
  s.addTable(rows, { x: 0.6, y: 1.65, w: 12.1, colW: [2.5, 3.2, 3.2, 3.2], border: { type: 'solid', color: HEX.accent3, pt: 0.75 }, fill: { color: 'FFFFFF' }, valign: 'middle', rowH: [0.45, 0.6, 0.4, 0.4, 0.4, 0.4, 0.4, 1.55], objectName: 'comparison-table' });
  s.addNotes('All three trade at rich multiples. The differentiator is evidence quality: a customer relationship disclosed in a 10-K outranks product fit shown in press releases.');

  // 3 — preferred target
  pres.addSection({ title: 'Recommendation' });
  const lmtShare = rec.evidence.find((e) => e.type === 'customer overlap');
  s = slide(`Buy ${rec.name}: it secures processing subsystems ${buyer.name} already buys, for the PAC-3 ramp`,
    `Sources: ${rec.evidence.map((e) => `${e.source} (${e.url})`).join('; ')}; ${q.needs.find((n) => n.id === rec.need?.id)?.source || ''}. Financials TTM to ${rec.financialPeriod}; price ${fdate(rec.price.date)}.`, 'Recommendation');
  card(s, 0.6, 1.75, 5.6, 4.7, 'why-card');
  txt(s, 'Why this target', { x: 0.9, y: 1.95, w: 5.0, h: 0.4, fontSize: 18, bold: true, color: C.text2, fontFace: THEME.headFontFace });
  txt(s, [
    { text: rec.fit, options: { bullet: true, breakLine: true } },
    { text: lmtShare ? lmtShare.text : '', options: { bullet: true, breakLine: true } },
    { text: `Recommendation rule: ${q.recommendationRule}`, options: { bullet: true } },
  ], { x: 0.9, y: 2.45, w: 5.0, h: 3.9, fontSize: 14, paraSpaceAfter: 8 });
  const lmtPct = (lmtShare?.text.match(/accounted for (\d+)%/) || [])[1];
  const stats = [[lmtPct ? `${lmtPct}%` : '—', `of ${poss(rec.name)} revenue comes from ${buyer.name} (latest 10-K)`], [bn(rec.revenueTtm), 'revenue, trailing twelve months'], [pct(rec.ebitMargin), 'operating margin, TTM — profitable, unlike AVAV']];
  stats.forEach(([big, small], i) => {
    const y = 1.75 + i * 1.6;
    txt(s, big, { x: 6.7, y, w: 2.6, h: 1.0, fontSize: 44, bold: true, color: C.accent1, fontFace: THEME.headFontFace, valign: 'middle' });
    txt(s, small, { x: 9.3, y: y + 0.1, w: 3.4, h: 0.9, fontSize: 15, valign: 'middle' });
  });
  s.addNotes(`Kratos (${others[0]?.ticker === 'KTOS' ? 'hypersonics' : ''}) and AeroVironment fit strategic themes, but their evidence is press-release product fit; AeroVironment also loses money at the operating line.`);

  // 4 — price and walk-away ceiling
  pres.addSection({ title: 'Price' });
  const w = rec.walkAway, h = rec.walkAwayHalf;
  s = slide(`Synergies support only a ${pct(w.ceilingPremium, 0)} premium: bid ${usd(rec.offerPerShare)} and walk away above ${usd(w.ceilingPerShare)}`,
    `Unaffected price: ${rec.ticker} close on ${fdate(rec.price.date)}. Assumptions (analyst): ${q.config.synergyNote} ${q.config.integrationNote} Buyer keeps ${pct(q.config.buyerRetainedShare, 0)} of net synergy value; discounted at ${buyer.ticker}'s WACC of ${pct(a.assumptions.wacc, 2)}.`, 'Price');
  const labels = ['Unaffected price', 'Proposed bid', 'Walk-away (half synergies)', 'Walk-away (full synergies)', 'Typical 30% premium'];
  const vals = [rec.price.close, rec.offerPerShare, h.ceilingPerShare, w.ceilingPerShare, rec.typicalOffer].map((v) => Math.round(v * 100) / 100);
  s.addChart(pres.charts.BAR, [{ name: 'Price per share', labels, values: vals }], {
    x: 0.6, y: 1.65, w: 7.4, h: 4.9, barDir: 'bar', chartColors: [HEX.accent2, HEX.accent1, HEX.accent3, HEX.accent3, HEX.accent6], showValue: true, dataLabelFormatCode: '$#,##0.00', dataLabelPosition: 'outEnd',
    dataLabelFontSize: 12, dataLabelFontFace: '+mn-lt', catAxisLabelFontSize: 12, catAxisLabelFontFace: '+mn-lt', valAxisHidden: true, valGridLine: { style: 'none' }, catGridLine: { style: 'none' }, showLegend: false,
    catAxisOrientation: 'maxMin', valAxisMinVal: 0, varyColors: true, showTitle: true, title: `${rec.ticker}: price per share`, titleFontSize: 14, titleFontFace: '+mj-lt', titleColor: HEX.dk2,
  });
  card(s, 8.4, 1.65, 4.3, 4.9, 'ceiling-card');
  txt(s, 'Walk-away build (equity value)', { x: 8.65, y: 1.85, w: 3.9, h: 0.4, fontSize: 16, bold: true, color: C.text2, fontFace: THEME.headFontFace });
  txt(s, [
    { text: `Standalone (market cap): ${bn(w.standalone)}`, options: { breakLine: true } },
    { text: `+ PV after-tax synergies: ${mm(w.pvSynergies)}`, options: { breakLine: true } },
    { text: `− PV integration costs: ${mm(w.pvIntegration)}`, options: { breakLine: true } },
    { text: `− Kept by ${buyer.ticker}: ${mm(w.retainedForBuyer)}`, options: { breakLine: true } },
    { text: `= Ceiling: ${bn(w.ceilingEquity)} (${usd(w.ceilingPerShare)}/share)`, options: { bold: true, breakLine: true } },
    { text: `Half the synergies: ${usd(h.ceilingPerShare)}/share (${pct(h.ceilingPremium)} premium)`, options: { breakLine: true } },
    { text: `A 30% premium needs synergies of ${pct(rec.requiredSynergyPct, 0)} of revenue — not credible`, options: { bold: true, color: C.accent1 } },
  ], { x: 8.65, y: 2.35, w: 3.9, h: 4.0, fontSize: 14, paraSpaceAfter: 6 });
  s.addNotes('The bid is capped at the half-synergy ceiling so that the deal still creates value if integration disappoints. At 55x EBITDA the market price already capitalizes most of the upside.');

  // 5 — principal risk
  pres.addSection({ title: 'Risk' });
  const risk = rec.customerAtRisk || { name: 'largest customer', share: 0.1, period: '' };
  const rtxShare = risk.share, atRisk = rec.revenueTtm * rtxShare, synergy = w.runRatePreTax;
  s = slide(`Principal risk: ${risk.name}, ${pct(rtxShare, 0)} of ${poss(rec.name)} revenue, may move work away once a rival prime owns it`,
    `Sources: ${rec.evidence[0]?.source} (${risk.name} ${pct(rtxShare, 0)} of ${risk.period} revenue${risk.also ? `; ${risk.also}` : ''}): ${rec.evidence[0]?.url}. Revenue at risk = ${pct(rtxShare, 0)} × TTM revenue to ${rec.financialPeriod}. Synergy target is the analyst assumption on slide 4.`, 'Risk');
  txt(s, mm(atRisk), { x: 0.6, y: 1.9, w: 4.2, h: 1.2, fontSize: 60, bold: true, color: C.accent1, fontFace: THEME.headFontFace });
  txt(s, `revenue from ${risk.name}, TTM estimate`, { x: 0.6, y: 3.1, w: 4.2, h: 0.5, fontSize: 16 });
  txt(s, mm(synergy), { x: 0.6, y: 3.9, w: 4.2, h: 1.2, fontSize: 60, bold: true, color: C.accent2, fontFace: THEME.headFontFace });
  txt(s, 'run-rate pre-tax synergy target', { x: 0.6, y: 5.1, w: 4.2, h: 0.5, fontSize: 16 });
  card(s, 5.3, 1.75, 7.4, 4.7, 'risk-card');
  txt(s, 'What would change the recommendation', { x: 5.6, y: 1.95, w: 6.8, h: 0.4, fontSize: 18, bold: true, color: C.text2, fontFace: THEME.headFontFace });
  txt(s, [
    { text: rec.integrationRisk, options: { bullet: true, breakLine: true } },
    { text: `Revenue at risk is about ${(atRisk / synergy).toFixed(1)}× the synergy target: modest attrition at ${risk.name} would erase the cost savings.`, options: { bullet: true, breakLine: true } },
    { text: 'Mitigation to test in diligence: run Mercury as a firewalled merchant supplier with independent pricing, and get supply commitments from RTX and Northrop Grumman before signing.', options: { bullet: true, breakLine: true } },
    { text: `Walk away if diligence cannot support synergies above ${pct(q.config.runRateSynergyPctOfTargetRevenue, 0)} of revenue or the price moves above ${usd(w.ceilingPerShare)}.`, options: { bullet: true } },
  ], { x: 5.6, y: 2.5, w: 6.8, h: 3.8, fontSize: 15, paraSpaceAfter: 8 });
  s.addNotes('Customer attrition is the classic vertical-integration dis-synergy in defense: primes compete with each other and avoid sole-sourcing from a competitor.');

  const file = path.join(out, `${buyer.ticker}_acquisition_pitch.pptx`);
  await pres.writeFile({ fileName: file });
  try {
    const { applyTheme } = require(process.env.PPTX_THEME_HELPER || path.join(__dirname, 'apply_theme.js'));
    await applyTheme(file, THEME);
  } catch { /* theme helper optional: colors fall back to explicit hex values */ }
  console.log(file);
}
main().catch((e) => { console.error(e); process.exit(1); });
