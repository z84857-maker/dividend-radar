// Reviewed transcription of the comparative columns in the linked filing tables.
// Keep this case independent of demo data, restatements and later rankings.
const filing = (title, filed, path) => ({ title, filed, url: 'https://www.sec.gov/Archives/edgar/data/' + path });
const annual = filing('Lockheed Martin FY2025 10-K', '2026-01-29', '936468/000162828026004195/lmt-20251231.htm');
const previous = filing('Lockheed Martin FY2024 10-K', '2025-01-28', '936468/000093646825000009/lmt-20241231.htm');
const quarter = filing('Lockheed Martin Q3 2026 10-Q', '2026-10-22', '936468/000162828026066928/lmt-20260927.htm');
const ir = {
  title: 'Lockheed Martin FY2025 results', filed: '2026-01-29',
  url: 'https://news.lockheedmartin.com/2026-01-29-Lockheed-Martin-Reports-Fourth-Quarter-and-Full-Year-2025-Financial-Results',
};
const balance = 'Consolidated balance sheets';
const earnings = 'Consolidated statements of earnings';
const flows = 'Consolidated statements of cash flows';
const units = 'USD millions';
const priceSource = 'FMP daily prices';
const asOf = '2026-12-11';

export const coverage = {
  selected: 'LMT', rankingDate: asOf, available: [{ ticker: 'LMT', rank: 1 }],
  rule: 'Highest ranked US-listed dividend payer with three annual statements and an operating company model. Banks, insurers and REITs excluded. Only LMT has a reviewed model.',
};

export function caseInputs() {
  const sources = [];
  function record(doc, period, section, prefix, fields) {
    for (const [key, value] of Object.entries(fields)) {
      sources.push({ ...doc, period, section, key: prefix + key, units, value, kind: 'reported' });
    }
  }
  const historicals = [
    // FY, sales, operating profit, D&A including accretion, capex (outflow magnitude),
    // income tax expense, pretax income, current assets, cash, current liabilities, current maturities
    [2023, 67571, 8507, 1430, 1691, 1178, 8098, 20521, 1442, 16937, 168],
    [2024, 71043, 7013, 1559, 1685, 884, 6220, 21849, 2483, 19420, 643],
    [2025, 75048, 7731, 1687, 1649, 905, 5922, 25362, 4121, 23335, 1168],
  ].map(([year, revenue, ebit, da, capex, tax, pretax, currentAssets, cash, currentLiabilities, currentDebt]) => {
    const end = year + '-12-31';
    const prefix = year + '.';
    record(annual, end, earnings, prefix, { revenue, ebit, tax, pretax });
    record(annual, end, flows, prefix, { da, capex });
    const doc = year === 2023 ? previous : annual;
    const working = { currentAssets, cash, currentLiabilities, currentDebt };
    record(doc, end, balance, prefix, working);
    const owc = currentAssets - cash - currentLiabilities + currentDebt;
    sources.push({ ...doc, period: end, section: balance, key: prefix + 'owc', units, value: owc,
      kind: 'calculated', formula: 'Current assets − cash − current liabilities + current debt',
      components: Object.keys(working).map(k => prefix + k) });
    return { year, end, revenue, ebit, da, capex, tax, pretax, ...working, owc };
  });
  record(ir, '2025-12-31', earnings, 'ir.', { revenue: 75048, ebit: 7731 });
  const end = '2026-09-27', sharesDate = '2026-10-19';
  // Current maturities shown as a dash and tagged as zero in this filing.
  const balances = { cash: 5960, currentDebt: 0, longTermDebt: 20498, otherClaims: 3938 };
  const debt = balances.currentDebt + balances.longTermDebt;
  record(quarter, end, balance, 'bridge.', balances);
  sources.push({ ...quarter, period: end, section: balance, key: 'bridge.debt', units, value: debt,
    kind: 'calculated', formula: 'Current maturities + noncurrent debt, net',
    components: ['bridge.currentDebt', 'bridge.longTermDebt'] });
  const shares = 231004640 / 1e6;
  sources.push({ ...quarter, period: sharesDate, section: 'Cover • common shares outstanding', key: 'bridge.shares',
    units: 'shares', reported: 231004640, normalizedUnits: 'millions', value: shares, kind: 'reported' });
  const peers = [
    ['GD', '2026-01-30', '40533/000004053326000006/gd-20251231.htm', 42272, 52550],
    ['NOC', '2026-01-27', '1133421/000113342126000003/noc-20251231.htm', 39290, 41954],
    // Use the annual statement, not the anomalous quarterly context in Companyfacts.
    ['LHX', '2026-02-12', '202058/000020205826000015/hrs-20260102.htm', 19419, 21865],
  ].map(([ticker, filed, path, first, last]) => {
    const doc = filing(ticker + ' FY2025 10-K', filed, path);
    const start = ticker === 'LHX' ? '2023-12-29' : '2023-12-31';
    const finish = ticker === 'LHX' ? '2026-01-02' : '2025-12-31';
    record(doc, start, 'Consolidated income statement • revenue', ticker + '.2023.', { revenue: first });
    record(doc, finish, 'Consolidated income statement • revenue', ticker + '.2025.', { revenue: last });
    return { ticker, growth: Math.sqrt(last / first) - 1, url: doc.url };
  });
  const price = 610.34, priceFetchedAt = '2026-12-11T21:26:08.145Z';
  sources.push({ title: priceSource, url: 'https://financialmodelingprep.com/financial-summary/LMT',
    period: asOf, filed: asOf, section: 'LMT close • retrieved ' + priceFetchedAt, units: 'USD/share',
    key: 'price', value: price, kind: 'reported' });
  if (sources.some(s => !Number.isFinite(s.value) || s.filed > asOf || s.period > asOf)) throw Error('Invalid case input');
  return {
    ticker: 'LMT', name: 'Lockheed Martin', rank: 1, rankingDate: asOf, asOf, units, shareUnits: 'millions',
    price, priceDate: asOf, priceSource, priceFetchedAt, historicals, sources, peers,
    bridge: { ...balances, debt, end, shares, sharesDate },
    snapshot: { builtAt: '2026-12-11T22:24:12.691Z', kind: 'real-sec-snapshot', retrievalError: null },
    gaps: [
      'Frozen December 11 ranking and close. Later screen refreshes do not update this case.',
      'FY2025 is a proxy for the starting run rate. Forecasts cover five forward 12-month periods. No 2026 annual results assumed.',
      'D&A includes accretion. Other claims deduct accrued pension liabilities at book value. Shares are common outstanding, not weighted or diluted.',
      'The September balance sheet predates the Ultra Maritime closing. No pro forma adjustment or incremental cash flow is modeled.',
      'Terminal cash flow grows year-five UFCF directly. It retains year-five reinvestment intensity when growth changes.',
      'Peer growth compares FY2023 to FY2025 for three US aerospace and defense contractors. LHX uses a fiscal week calendar.',
    ],
  };
}
