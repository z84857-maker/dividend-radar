// Traceable financial dataset from SEC XBRL company facts. Pure (runs in Node and the browser).
// Every input keeps: concept, period, value, filing (form, accession, filing date, URL, title), and later a
// verification against the filing document. Only facts filed on or before the valuation date are eligible
// (no look-ahead); when a period was reported in several filings, the latest filing on or before that date wins
// (so restatements are picked up, later ones are not).

const DAY = 86400000;
const d = (s) => new Date(`${String(s).slice(0, 10)}T00:00:00Z`).getTime();
export const daysBetween = (a, b) => Math.round((d(b) - d(a)) / DAY);
export const addDays = (s, n) => new Date(d(s) + n * DAY).toISOString().slice(0, 10);

/** Concept candidates per input (first match wins per period). Statement = where the figure lives in the filing. */
export const CONCEPTS = {
  revenue: { label: 'Revenue', statement: 'income', c: ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'SalesRevenueNet', 'RevenueFromContractWithCustomerIncludingAssessedTax'], words: ['net sales', 'revenue', 'sales'] },
  operatingIncome: { label: 'Operating income', statement: 'income', c: ['OperatingIncomeLoss'], words: ['operating profit', 'operating income', 'operating earnings', 'income from operations', 'operating loss', 'operating (loss) income', 'operating income (loss)'] },
  pretax: { label: 'Pre-tax income', statement: 'income', c: ['IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesDomestic'], words: ['before income tax', 'before taxes', 'before provision for income tax'] },
  tax: { label: 'Income tax expense', statement: 'income', c: ['IncomeTaxExpenseBenefit'], words: ['income tax'] },
  netIncome: { label: 'Net income', statement: 'income', c: ['NetIncomeLoss', 'ProfitLoss', 'NetIncomeLossAvailableToCommonStockholdersBasic'], words: ['net earnings', 'net income', 'net loss'] },
  interestExpense: { label: 'Interest expense', statement: 'income', c: ['InterestExpenseNonoperating', 'InterestExpense', 'InterestExpenseDebt', 'InterestExpenseNet', 'InterestPaidNet'], words: ['interest expense', 'interest'] },
  da: { label: 'Depreciation & amortization', statement: 'cashflow', c: ['DepreciationAmortizationAndAccretionNet', 'DepreciationDepletionAndAmortization', 'DepreciationAndAmortization', 'DepreciationAmortizationAndOther'], words: ['depreciation and amortization', 'depreciation, depletion', 'depreciation'] },
  capex: { label: 'Capital expenditures', statement: 'cashflow', c: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'], words: ['capital expenditures', 'purchases of property', 'property, plant and equipment', 'property and equipment', 'capital expenditure'] },
  ocf: { label: 'Operating cash flow', statement: 'cashflow', c: ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'], words: ['operating activities'] },
  chgReceivables: { label: 'Change in receivables (cash flow)', statement: 'cashflow', c: ['IncreaseDecreaseInReceivables', 'IncreaseDecreaseInAccountsReceivable', 'IncreaseDecreaseInAccountsAndOtherReceivables'], words: ['receivables'] },
  chgContractAssets: { label: 'Change in contract assets (cash flow)', statement: 'cashflow', c: ['IncreaseDecreaseInContractWithCustomerAsset'], words: ['contract assets'] },
  chgInventory: { label: 'Change in inventories (cash flow)', statement: 'cashflow', c: ['IncreaseDecreaseInInventories'], words: ['inventories'] },
  chgPayables: { label: 'Change in accounts payable (cash flow)', statement: 'cashflow', c: ['IncreaseDecreaseInAccountsPayable', 'IncreaseDecreaseInAccountsPayableAndAccruedLiabilities'], words: ['accounts payable'] },
  chgContractLiabilities: { label: 'Change in contract liabilities (cash flow)', statement: 'cashflow', c: ['IncreaseDecreaseInContractWithCustomerLiability'], words: ['contract liabilities', 'customer advances'] },
  pensionContrib: { label: 'Pension contributions', statement: 'notes', c: ['DefinedBenefitPlanContributionsByEmployer'], words: ['contribution'] },
  assetsCurrent: { label: 'Total current assets', statement: 'balance', c: ['AssetsCurrent'], words: ['total current assets', 'current assets'] },
  liabilitiesCurrent: { label: 'Total current liabilities', statement: 'balance', c: ['LiabilitiesCurrent'], words: ['total current liabilities', 'current liabilities'] },
  cash: { label: 'Cash and cash equivalents', statement: 'balance', c: ['CashAndCashEquivalentsAtCarryingValue'], words: ['cash and cash equivalents'] },
  shortTermInvestments: { label: 'Short-term investments', statement: 'balance', c: ['ShortTermInvestments', 'MarketableSecuritiesCurrent', 'AvailableForSaleSecuritiesDebtSecuritiesCurrent'], words: ['short-term investments', 'marketable securities'] },
  currentDebt: { label: 'Current maturities of debt', statement: 'balance', c: ['LongTermDebtCurrent', 'DebtCurrent', 'LongTermDebtAndCapitalLeaseObligationsCurrent'], words: ['current maturities', 'current portion', 'short-term debt', 'current debt', 'debt, current'] },
  shortTermBorrowings: { label: 'Short-term borrowings', statement: 'balance', c: ['ShortTermBorrowings', 'CommercialPaper'], words: ['short-term borrowings', 'commercial paper'] },
  noncurrentDebt: { label: 'Long-term debt', statement: 'balance', c: ['LongTermDebtNoncurrent', 'LongTermDebtAndCapitalLeaseObligations', 'ConvertibleNotesPayableNoncurrent', 'SeniorNotesNoncurrent'], words: ['long-term debt', 'senior notes', 'convertible', 'debt'] },
  pensionLiability: { label: 'Accrued pension liabilities', statement: 'balance', c: ['DefinedBenefitPensionPlanLiabilitiesNoncurrent', 'PensionAndOtherPostretirementDefinedBenefitPlansLiabilitiesNoncurrent'], words: ['pension'] },
  nci: { label: 'Noncontrolling interests', statement: 'balance', c: ['MinorityInterest'], words: ['noncontrolling'] },
  oneTimePension: { label: 'Pension settlement charge (non-cash)', statement: 'notes', c: ['DefinedBenefitPlanRecognizedNetGainLossDueToSettlements1', 'DefinedBenefitPlanRecognizedNetGainLossDueToSettlements'], words: ['settlement'] },
  oneTimeImpairment: { label: 'Impairment charges', statement: 'income', c: ['GoodwillImpairmentLoss', 'AssetImpairmentCharges', 'ImpairmentOfIntangibleAssetsExcludingGoodwill', 'GoodwillAndIntangibleAssetImpairment'], words: ['impairment'] },
  oneTimeRestructuring: { label: 'Severance and restructuring charges', statement: 'income', c: ['RestructuringCharges', 'SeveranceCosts1', 'RestructuringSettlementAndImpairmentProvisions'], words: ['severance', 'restructuring'] },
  receivables: { label: 'Receivables', statement: 'balance', c: ['ReceivablesNetCurrent', 'AccountsReceivableNetCurrent'], words: ['receivable'] },
  contractAssets: { label: 'Contract assets', statement: 'balance', c: ['ContractWithCustomerAssetNetCurrent'], words: ['contract asset', 'unbilled', 'unbilled receivable'] },
  inventory: { label: 'Inventories', statement: 'balance', c: ['InventoryNet'], words: ['inventor'] },
  payables: { label: 'Accounts payable', statement: 'balance', c: ['AccountsPayableCurrent'], words: ['accounts payable', 'trade payables', 'payables'] },
  contractLiabilities: { label: 'Contract liabilities', statement: 'balance', c: ['ContractWithCustomerLiabilityCurrent'], words: ['contract liabilit', 'customer advances', 'advance', 'deferred revenue', 'billings in excess'] },
};
export const STATEMENT_TITLES = { income: 'Statement of earnings / operations', cashflow: 'Statement of cash flows', balance: 'Balance sheet', notes: 'Notes to the financial statements', cover: 'Cover page' };

const durationKind = (f) => {
  if (!f.start) return 'instant';
  const n = daysBetween(f.start, f.end);
  return n >= 350 && n <= 380 ? 'year' : n >= 80 && n <= 100 ? 'quarter' : n >= 170 && n <= 190 ? 'half' : n >= 260 && n <= 285 ? 'nine' : 'other';
};

/** All facts for a concept (USD or shares), filed on or before asOf, as plain objects. */
export function factsOf(cf, concept, asOf, ns = 'us-gaap') {
  const units = cf?.facts?.[ns]?.[concept]?.units;
  if (!units) return [];
  const list = units.USD || units.shares || units['USD/shares'] || Object.values(units)[0] || [];
  return list.filter((f) => f.form && /^(10-K|10-Q|10-KT|10-K\/A|10-Q\/A|20-F|40-F)/.test(f.form) && (!asOf || f.filed <= asOf))
    .map((f) => ({ concept, ns, start: f.start || null, end: f.end, val: f.val, accn: f.accn, form: f.form, fy: f.fy, fp: f.fp, filed: f.filed, frame: f.frame || null, kind: durationKind(f) }));
}

/** Pick the value of `key` for a period (end date + kind [+ start]) from the latest filing on or before asOf. */
export function pick(cf, key, { end, kind, start = null, tolerance = 4 }, asOf) {
  for (const concept of CONCEPTS[key].c) {
    const m = factsOf(cf, concept, asOf).filter((f) => f.kind === kind && Math.abs(daysBetween(f.end, end)) <= tolerance && (!start || Math.abs(daysBetween(f.start, start)) <= tolerance));
    if (m.length) return m.sort((a, b) => (a.filed < b.filed ? 1 : a.filed > b.filed ? -1 : 0))[0];
  }
  return null;
}

/** Fiscal periods available on asOf: the last three fiscal years (10-K) and the latest quarterly filing after them. */
export function fiscalCalendar(cf, asOf) {
  const rev = CONCEPTS.revenue.c.flatMap((c) => factsOf(cf, c, asOf));
  const fyEnds = [...new Set(rev.filter((f) => f.kind === 'year' && /10-K/.test(f.form)).map((f) => f.end))].sort();
  const fy = fyEnds.slice(-3);
  const lastFy = fy.at(-1);
  // latest 10-Q year-to-date period after the last fiscal year end (for trailing-twelve-month figures)
  const q = rev.filter((f) => /10-Q/.test(f.form) && f.end > lastFy && ['quarter', 'half', 'nine'].includes(f.kind) && Math.abs(daysBetween(f.start, addDays(lastFy, 1))) <= 4)
    .sort((a, b) => (a.end < b.end ? 1 : -1))[0] || null;
  return { fyEnds: fy, lastFyEnd: lastFy, ytd: q ? { start: q.start, end: q.end, kind: q.kind, fp: q.fp, accn: q.accn } : null, priorFyEnd: fyEnds.at(-4) || null };
}

const fyLabel = (end) => `FY${end.slice(0, 4)}${end.slice(5, 7) !== '12' ? ` (ends ${end})` : ''}`;

/** Filing metadata (URL, title) from the SEC submissions index. */
export function filingIndex(subs, cik, company) {
  const r = subs?.filings?.recent || {};
  const out = {};
  for (let i = 0; i < (r.accessionNumber || []).length; i++) {
    const accn = r.accessionNumber[i], noDash = accn.replace(/-/g, '');
    out[accn] = { accn, form: r.form[i], filed: r.filingDate[i], reportDate: r.reportDate[i], primaryDocument: r.primaryDocument[i],
      url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${noDash}/${r.primaryDocument[i]}`,
      indexUrl: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${noDash}/`,
      title: `${company} — Form ${r.form[i]} for the period ended ${r.reportDate[i]} (filed ${r.filingDate[i]})` };
  }
  return out;
}

function record(key, fact, filings, period, extra = {}) {
  const C = CONCEPTS[key];
  if (!fact) return { key, label: C.label, kind: 'reported', status: 'missing', period, value: null, reason: `No ${C.c.join(' / ')} fact filed for ${period.label} on or before the valuation date`, ...extra };
  const fil = filings?.[fact.accn];
  return {
    key, label: C.label, kind: 'reported', status: 'ok', period, value: fact.val, units: 'USD',
    concept: `${fact.ns}:${fact.concept}`, statement: STATEMENT_TITLES[C.statement],
    source: { accn: fact.accn, form: fact.form, filed: fact.filed, fiscalPeriod: `${fact.fy} ${fact.fp}`, url: fil?.url || `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&type=${fact.form}`, title: fil?.title || `Form ${fact.form} filed ${fact.filed}`, indexUrl: fil?.indexUrl || null },
    verification: { status: 'pending' }, ...extra,
  };
}

/** Annual values for the three fiscal years plus TTM (= FY + YTD − prior-year YTD) and balance sheets at each date. */
export function buildDataset(cf, subs, { cik, company, ticker, asOf }) {
  const filings = filingIndex(subs, cik, company);
  const cal = fiscalCalendar(cf, asOf);
  const inputs = [];
  const flowKeys = ['revenue', 'operatingIncome', 'da', 'capex', 'pretax', 'tax', 'netIncome', 'ocf', 'interestExpense'];
  const bsKeys = ['assetsCurrent', 'liabilitiesCurrent', 'cash', 'shortTermInvestments', 'currentDebt', 'shortTermBorrowings', 'noncurrentDebt', 'pensionLiability', 'nci', 'receivables', 'contractAssets', 'inventory', 'payables', 'contractLiabilities'];
  const optional = new Set(['shortTermInvestments', 'shortTermBorrowings', 'pensionLiability', 'nci', 'contractAssets', 'contractLiabilities', 'interestExpense', 'inventory', 'receivables', 'payables', 'currentDebt']);
  const annual = {}, bs = {};
  // fiscal years (flows) — plus the year before the first one for growth/working-capital change
  const fyAll = [cal.priorFyEnd, ...cal.fyEnds].filter(Boolean);
  for (const end of fyAll) {
    annual[end] = {};
    for (const k of flowKeys) {
      const f = pick(cf, k, { end, kind: 'year' }, asOf);
      const r = record(k, f, filings, { type: 'FY', end, start: f?.start || null, label: fyLabel(end) }, { optional: optional.has(k) });
      annual[end][k] = r; if (cal.fyEnds.includes(end)) inputs.push(r);
    }
  }
  for (const end of fyAll) {
    bs[end] = {};
    for (const k of bsKeys) {
      const f = pick(cf, k, { end, kind: 'instant' }, asOf);
      const r = record(k, f, filings, { type: 'instant', end, label: `as of ${end}` }, { optional: optional.has(k) });
      bs[end][k] = r; if (cal.fyEnds.includes(end) || end === cal.priorFyEnd) inputs.push(r);
    }
  }
  // trailing twelve months at the latest 10-Q
  let ttm = null;
  if (cal.ytd) {
    const y = cal.ytd, priorStart = addDays(y.start, -365), priorEnd = addDays(y.end, -364);
    ttm = { end: y.end, label: `TTM to ${y.end}`, parts: {} };
    for (const k of flowKeys) {
      const cur = pick(cf, k, { end: y.end, kind: y.kind, start: y.start }, asOf);
      const prior = pick(cf, k, { end: priorEnd, kind: y.kind, start: priorStart, tolerance: 8 }, asOf);
      const fyv = annual[cal.lastFyEnd]?.[k];
      const rc = record(k, cur, filings, { type: 'YTD', start: y.start, end: y.end, label: `YTD to ${y.end}` }, { optional: optional.has(k) });
      const rp = record(k, prior, filings, { type: 'YTD', start: prior?.start || priorStart, end: prior?.end || priorEnd, label: `prior-year YTD to ${prior?.end || priorEnd}` }, { optional: optional.has(k) });
      inputs.push(rc, rp);
      const ok = cur && prior && fyv?.status === 'ok';
      ttm.parts[k] = {
        key: `${k}_ttm`, baseKey: k, label: `${CONCEPTS[k].label} (TTM)`, kind: 'calculated', status: ok ? 'ok' : 'missing', optional: optional.has(k),
        period: { type: 'TTM', end: y.end, label: `TTM to ${y.end}` },
        value: ok ? fyv.value + cur.val - prior.val : null,
        formula: `${fyLabel(cal.lastFyEnd)} + YTD ${y.end} − YTD ${prior?.end || priorEnd}`, from: ok ? [fyv, rc, rp].map((x) => `${x.key}@${x.period.end}${x.period.type === 'YTD' ? 'YTD' : ''}`) : [],
      };
    }
    bs[y.end] = {};
    for (const k of bsKeys) {
      const f = pick(cf, k, { end: y.end, kind: 'instant' }, asOf);
      const r = record(k, f, filings, { type: 'instant', end: y.end, label: `as of ${y.end}` }, { optional: optional.has(k) });
      bs[y.end][k] = r; inputs.push(r);
    }
  }
  // shares outstanding: cover page of the latest filing on or before asOf
  const sh = factsOf(cf, 'EntityCommonStockSharesOutstanding', asOf, 'dei').sort((a, b) => (a.filed < b.filed ? 1 : a.filed > b.filed ? -1 : 0));
  let shares = null;
  if (sh.length) {
    const latest = sh[0];
    const val = sh.filter((x) => x.accn === latest.accn && x.end === latest.end).reduce((a, x) => a + x.val, 0); // sums share classes
    const fil = filings[latest.accn];
    shares = { key: 'sharesOutstanding', label: 'Common shares outstanding (cover page)', kind: 'reported', status: 'ok', value: val, units: 'shares', concept: 'dei:EntityCommonStockSharesOutstanding', statement: STATEMENT_TITLES.cover,
      period: { type: 'instant', end: latest.end, label: `as of ${latest.end}` },
      source: { accn: latest.accn, form: latest.form, filed: latest.filed, fiscalPeriod: `${latest.fy} ${latest.fp}`, url: fil?.url, title: fil?.title, indexUrl: fil?.indexUrl }, verification: { status: 'pending' } };
    inputs.push(shares);
  }
  return { ticker, company, cik, asOf, calendar: cal, filings, annual, balance: bs, ttm, shares, inputs };
}

/** Operating working capital = (current assets − cash − short-term investments) − (current liabilities − current debt − short-term borrowings). */
export function owcAt(bsAt) {
  const v = (k) => (bsAt?.[k]?.status === 'ok' ? bsAt[k].value : 0);
  if (bsAt?.assetsCurrent?.status !== 'ok' || bsAt?.liabilitiesCurrent?.status !== 'ok') return null;
  return (v('assetsCurrent') - v('cash') - v('shortTermInvestments')) - (v('liabilitiesCurrent') - v('currentDebt') - v('shortTermBorrowings'));
}
export const totalDebtAt = (bsAt) => ['currentDebt', 'shortTermBorrowings', 'noncurrentDebt'].reduce((a, k) => a + (bsAt?.[k]?.status === 'ok' ? bsAt[k].value : 0), 0);
