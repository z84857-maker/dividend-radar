// Live retrieval for the valuation workspace (runs on the machine with network access).
// Fetches SEC company facts and filing documents for the subject company, its peers and acquisition targets, verifies
// every figure used against the filing text, adds a timestamped market price, a 10-year Treasury yield and weekly
// price history for beta, and saves one dated bundle. If retrieval fails, the last verified bundle stays in place.
import fs from 'node:fs';
import path from 'node:path';
import { secGet, cikFor, priceHistory, fredSeries } from '../providers/live.js';
import { STATUS } from '../net.js';
import { CONCEPTS, buildDataset, addDays } from './dataset.js';
import { htmlToText, verifyValue } from './verify.js';

export const BUNDLE_VERSION = 2; // bump when retrieval/verification logic changes → rebuilt on start
export const DEFAULT_SET = { subject: 'LMT', peers: ['GD', 'NOC', 'LHX'], targets: ['MRCY', 'KTOS', 'AVAV'], benchmark: 'SPY' };
const dir = () => path.join(process.env.DATA_DIR || 'data', 'live', 'valuation');
export const bundlePath = (t) => path.join(dir(), `${t.toUpperCase()}.json`);
export function loadBundle(t) { try { return JSON.parse(fs.readFileSync(bundlePath(t), 'utf8')); } catch { return null; } }

const KEEP = new Set(Object.values(CONCEPTS).flatMap((c) => c.c));
function slimFacts(cf) {
  const out = { entityName: cf.entityName, cik: cf.cik, facts: { 'us-gaap': {}, dei: {} } };
  for (const [k, v] of Object.entries(cf.facts?.['us-gaap'] || {})) if (KEEP.has(k)) out.facts['us-gaap'][k] = { units: v.units };
  if (cf.facts?.dei?.EntityCommonStockSharesOutstanding) out.facts.dei.EntityCommonStockSharesOutstanding = { units: cf.facts.dei.EntityCommonStockSharesOutstanding.units };
  return out;
}

/** Sentences containing every term in `all` and at least one in `any` (case-insensitive), up to `max`. */
export function sentences(text, all = [], any = [], max = 2, maxLen = 360) {
  const out = [];
  const parts = text.replace(/\s+/g, ' ').split(/(?<=[.;])\s+(?=[A-Z])/);
  for (const s of parts) {
    const l = s.toLowerCase();
    if (s.length < 50 || s.length > 1200 || /\|/.test(s)) continue;
    if (all.every((t) => l.includes(t.toLowerCase())) && (!any.length || any.some((t) => l.includes(t.toLowerCase())))) {
      out.push(s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s);
      if (out.length >= max) break;
    }
  }
  return out;
}

const EVIDENCE_QUERIES = {
  subject: [
    { id: 'strategy', topic: 'Stated strategy', all: ['21st century security'], any: [] },
    { id: 'autonomy', topic: 'Autonomy and uncrewed systems', all: [], any: ['autonomy', 'uncrewed', 'unmanned'] },
    { id: 'hypersonic', topic: 'Hypersonics', all: ['hypersonic'], any: [] },
    { id: 'capacity', topic: 'Production capacity', all: [], any: ['production capacity', 'production rates', 'increase production', 'expanding production'] },
    { id: 'supply', topic: 'Supply chain', all: ['supplie'], any: ['sole source', 'single source', 'shortage', 'lead times', 'sub-tier'] },
    { id: 'srm', topic: 'Solid rocket motors', all: ['solid rocket motor'], any: [] },
  ],
  target: [
    { id: 'customer-lmt', topic: 'Lockheed Martin as a customer', all: ['lockheed'], any: [] },
    { id: 'customers', topic: 'Customer concentration', all: [], any: ['% of our revenue', 'percent of our revenue', '% of revenue', '% of total revenue', 'comprised'] },
    { id: 'products', topic: 'Products', all: [], any: ['hypersonic', 'uncrewed', 'unmanned', 'solid rocket', 'processing', 'loitering', 'counter-uas', 'subsystem'] },
    { id: 'risk-customer', topic: 'Customer and competition risk', all: [], any: ['compete with our customers', 'competitors of', 'loss of', 'concentration'] },
  ],
};

async function companyBundle(ticker, role, asOf, log) {
  const errors = [];
  const c = await cikFor(ticker);
  if (c.status !== STATUS.OK) return { ticker, role, status: 'unavailable', errors: [`CIK: ${c.error}`] };
  const cik = c.cik;
  const [cfR, subR] = await Promise.all([
    secGet(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, 20),
    secGet(`https://data.sec.gov/submissions/CIK${cik}.json`, 20),
  ]);
  if (cfR.status !== STATUS.OK || subR.status !== STATUS.OK) return { ticker, role, cik, status: 'unavailable', errors: [`SEC company facts: ${cfR.status}${cfR.error ? ` (${cfR.error})` : ''}`, `SEC submissions: ${subR.status}`] };
  const cf = cfR.data, subs = subR.data;
  const name = cf.entityName || subs.name || ticker;
  const ds = buildDataset(cf, subs, { cik, company: name, ticker, asOf });
  // documents: every filing that supplies a figure (+ the subject's recent quarterly filings for earnings quality)
  const accns = new Set(ds.inputs.filter((i) => i.status === 'ok' && i.source?.accn).map((i) => i.source.accn));
  if (role === 'subject') {
    for (const f of Object.values(ds.filings)) if (/^10-[KQ]$/.test(f.form) && f.filed <= asOf && f.filed >= addDays(asOf, -1200)) accns.add(f.accn);
  }
  const docs = {}, verification = {}, evidence = [], mdna = {};
  for (const accn of accns) {
    const fil = ds.filings[accn];
    if (!fil) { errors.push(`filing ${accn} not in the submissions index`); continue; }
    const r = await secGet(fil.url, 24 * 30, { as: 'text', cacheKey: fil.url, timeoutMs: 45000 });
    if (r.status !== STATUS.OK) { errors.push(`${fil.form} ${fil.reportDate}: ${r.status}${r.error ? ` (${r.error})` : ''}`); docs[accn] = { status: r.status }; continue; }
    const text = htmlToText(r.data);
    docs[accn] = { status: 'ok', form: fil.form, reportDate: fil.reportDate, filed: fil.filed, url: fil.url, title: fil.title, fetchedAt: r.fetchedAt, chars: text.length };
    for (const inp of ds.inputs.filter((i) => i.status === 'ok' && i.source?.accn === accn)) {
      const words = inp.key === 'sharesOutstanding' ? ['outstanding', 'shares'] : CONCEPTS[inp.key].words;
      const pref = inp.statement?.includes('cash') ? 'cash flows' : inp.statement?.includes('Balance') ? 'balance' : inp.statement?.includes('earnings') ? 'earnings' : null;
      const v = verifyValue(text, inp.value, words, inp.key === 'sharesOutstanding' ? { scale: { scale: 1, label: 'units' } } : { preferSection: pref });
      verification[`${accn}|${inp.concept}|${inp.period.start || ''}|${inp.period.end}`] = v;
    }
    if (role === 'subject' && /^10-[KQ]$/.test(fil.form)) {
      mdna[accn] = sentences(text, ['operating activities'], ['primarily', 'due to', 'driven by', 'reflect'], 3, 520);
    }
    const latestK = Object.values(ds.filings).filter((f) => f.form === '10-K' && f.filed <= asOf).sort((a, b) => (a.filed < b.filed ? 1 : -1))[0];
    if (latestK?.accn === accn) {
      for (const q of EVIDENCE_QUERIES[role === 'subject' ? 'subject' : 'target']) {
        for (const s of sentences(text, q.all, q.any, 2)) evidence.push({ id: q.id, topic: q.topic, text: s, url: fil.url, title: fil.title, filed: fil.filed });
      }
    }
  }
  // price on the valuation date and weekly history for beta
  const px = await priceHistory(ticker, asOf, { days: 800 });
  let price = null;
  if (px.status === STATUS.OK && px.history.length) {
    const bar = px.history.filter((b) => b.d <= asOf).at(-1);
    price = { close: bar.c, date: bar.d, source: px.source, fetchedAt: px.fetchedAt, convention: 'official closing price' };
  } else errors.push(`price: ${px.status}${px.note ? ` (${px.note})` : ''}`);
  return { ticker, role, cik, name, status: 'ok', cf: slimFacts(cf), subs: { filings: Object.fromEntries(Object.entries(ds.filings).filter(([k]) => accns.has(k) || ds.inputs.some((i) => i.source?.accn === k))) },
    docs, verification, evidence, mdna, price, history: (px.history || []).filter((b) => b.d <= asOf).map((b) => ({ d: b.d, c: b.c })), errors };
}

export async function buildBundle({ set = DEFAULT_SET, asOf, ranking = null, log = console.log } = {}) {
  const t0 = Date.now();
  const companies = {};
  const roles = [[set.subject, 'subject'], ...set.peers.map((p) => [p, 'peer']), ...set.targets.map((p) => [p, 'target'])];
  for (const [t, role] of roles) {
    log(`[valuation] ${t} (${role})…`);
    try { companies[t] = await companyBundle(t, role, asOf, log); } catch (e) { companies[t] = { ticker: t, role, status: 'unavailable', errors: [e.message] }; }
  }
  const spy = await priceHistory(set.benchmark, asOf, { etf: true, days: 800 });
  const dgs = await fredSeries('DGS10', asOf, 30);
  const rf = dgs?.filter((r) => r.d <= asOf).at(-1) || null;
  const bundle = {
    version: BUNDLE_VERSION, asOf, builtAt: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), set, ranking,
    companies,
    benchmark: { ticker: set.benchmark, status: spy.status, source: spy.source, fetchedAt: spy.fetchedAt, history: (spy.history || []).filter((b) => b.d <= asOf).map((b) => ({ d: b.d, c: b.c })) },
    riskFree: rf ? { value: rf.v / 100, date: rf.d, series: 'DGS10', label: '10-year U.S. Treasury constant-maturity yield', source: 'FRED, Federal Reserve Bank of St. Louis', url: 'https://fred.stlouisfed.org/series/DGS10' } : null,
  };
  const subj = companies[set.subject];
  const fatal = subj?.status !== 'ok' ? `subject company data unavailable (${(subj?.errors || []).join('; ')})` : !subj.price ? 'subject price unavailable' : null;
  const prev = loadBundle(set.subject);
  if (fatal) {
    if (prev) { prev.retrievalError = { at: new Date().toISOString(), asOf, reason: fatal }; fs.mkdirSync(dir(), { recursive: true }); fs.writeFileSync(bundlePath(set.subject), JSON.stringify(prev)); }
    log(`[valuation] FAILED: ${fatal}${prev ? ` — keeping verified snapshot from ${prev.asOf}` : ''}`);
    return { failed: fatal, kept: prev?.asOf || null };
  }
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(bundlePath(set.subject), JSON.stringify(bundle));
  const v = Object.values(subj.verification);
  log(`[valuation] saved ${set.subject} bundle (${bundle.seconds}s): ${v.filter((x) => x.status === 'verified').length}/${v.length} subject figures verified against filing text`);
  return { asOf, seconds: bundle.seconds };
}
