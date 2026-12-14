// LMT, Consolidated Statements of Cash Flows, YTD USD millions. Signs show cash
// contributions. EDGAR Companyfacts checked against the filing tables (2023
// Q1 and Q2 against the comparative columns in the corresponding 2024 10-Qs).
const fields = ['netIncome', 'ocf', 'receivables', 'inventory', 'payables', 'contractAssets', 'contractLiabilities'];
const disclosures = [
  ['2023-03-26', 1, '2023-04-18', '0000936468-23-000051', 1689, 1564, -78, -383, 1217, -871, -152],
  ['2023-06-25', 2, '2023-07-19', '0000936468-23-000099', 3370, 2664, -922, -410, 1397, -690, -304],
  ['2023-09-24', 3, '2023-10-17', '0000936468-23-000123', 5054, 5555, 100, -224, 1731, -1287, -552],
  ['2023-12-31', 4, '2024-01-23', '0000936468-24-000010', 6920, 7920, 373, -44, 151, -865, 702],
  ['2024-03-31', 1, '2024-04-23', '0000936468-24-000052', 1545, 1635, -125, -146, 1301, -867, -445],
  ['2024-06-30', 2, '2024-07-23', '0000936468-24-000095', 3186, 3511, -798, 35, 1052, -724, -9],
  ['2024-09-29', 3, '2024-10-22', '0000936468-24-000110', 4809, 5949, -9, -102, 970, -1041, -139],
  ['2024-12-31', 4, '2025-01-28', '0000936468-25-000009', 5336, 6972, -219, -478, -93, -109, 605],
  ['2025-03-30', 1, '2025-04-22', '0000936468-25-000035', 1712, 1409, 327, -125, 1680, -1720, -420],
  ['2025-06-29', 2, '2025-07-22', '0001628280-25-035565', 2054, 1610, -955, -461, 1500, -2178, -360],
  ['2025-09-28', 3, '2025-10-21', '0001628280-25-045693', 3673, 5338, -1493, -511, 1644, -1231, 38],
  ['2025-12-31', 4, '2026-01-29', '0001628280-26-004195', 5017, 8557, -1550, -286, 1341, -283, 1219],
  ['2026-03-29', 1, '2026-04-23', '0001628280-26-026836', 1488, 220, 1579, -727, 1222, -2884, -705],
  ['2026-06-28', 2, '2026-07-23', '0001628280-26-049411', 3324, 3455, 545, -887, 1409, -3037, 711],
  ['2026-09-27', 3, '2026-10-22', '0001628280-26-066928', 5169, 6893, 805, -463, 1488, -3898, 1204],
].map(([end, quarter, filed, accession, ...values]) => ({
  year: Number(end.slice(0, 4)), quarter, end, filed,
  url: `https://www.sec.gov/Archives/edgar/data/936468/${accession.replaceAll('-', '')}/lmt-${end.replaceAll('-', '')}.htm`,
  ytd: Object.fromEntries(fields.map((key, i) => [key, values[i]])),
}));

// Read alongside MD&A, Operating Activities. A reversal in a cash-flow line
// does not establish that a particular invoice was collected.
const evidence = {
  '2025-06-29': 'H1 contract assets still absorbed $2,178m. Management cited milestone timing. The Consolidated Statements of Cash Flows also add back $1,615m on the Program losses line.',
  '2025-12-31': 'The full-year contract asset drag narrowed to $283m, but receivables absorbed $1,550m. Management also cited payment timing and lower tax payments.',
  '2026-03-29': 'Receivables released $1,579m in Q1, while new contract assets absorbed $2,884m.',
  '2026-06-28': 'Management attributed the H1 recovery in part to customer receipts. This supports a timing component, without tracing individual invoices.',
};

export function earningsQuality(asOf) {
  const rows = [];
  for (const filing of disclosures.filter(d => d.filed <= asOf)) {
    const { year, quarter, ytd, end } = filing;
    const prior = rows.find(r => r.year === year && r.quarter === quarter - 1);
    const base = rows.find(r => r.year === year - 1 && r.quarter === quarter);
    const row = {
      ...filing, ytd: { ...ytd }, previousUrl: prior?.url ?? null,
      kind: quarter === 1 ? 'reported' : 'calculated',
      basis: quarter === 1 ? 'Q1 10-Q' : quarter === 4 ? '10-K less nine months' : '10-Q YTD less prior YTD',
      assessment: null, status: null, followUp: [],
    };
    for (const key of fields) {
      row[key] = quarter === 1 ? ytd[key] : prior ? ytd[key] - prior.ytd[key] : null;
      row[key + 'Change'] = row[key] != null && base?.[key] != null ? row[key] - base[key] : null;
    }
    row.flag = row.netIncomeChange == null || row.ocfChange == null ? null : row.netIncomeChange > 0 && row.ocfChange < 0;
    if (end === '2025-03-30') {
      row.followUp = disclosures.filter(d => evidence[d.end] && d.filed <= asOf)
        .map(({ filed, url, end }) => ({ filed, url, note: evidence[end] }));
      row.status = row.followUp.some(d => d.filed === '2026-07-23') ? 'timing' : 'unresolved';
      row.assessment = `Management cited milestones, insurance costs and employee payment timing. Contract assets took $${-row.contractAssetsChange}m more cash YoY. Receivables, inventory and payables offset $${row.receivablesChange}m, $${row.inventoryChange}m and $${row.payablesChange}m respectively. ` +
        (row.followUp.at(-1)?.note ?? 'Timing unresolved.');
    }
    if (end === '2026-09-27') {
      row.status = 'unresolved';
      row.assessment = `Unresolved. Contract assets swung from a $${base.contractAssets}m inflow to an $${-row.contractAssets}m outflow. Receivables and inventory improved $${row.receivablesChange}m and $${row.inventoryChange}m YoY, while payables contributed $${-row.payablesChange}m less. Management cited stronger nine-month receipts and lower tax payments. No later filing confirms collection or a persistent divergence.`;
    }
    rows.push(row);
  }
  if (rows.length > 4) rows.at(-1).summary = `No persistent divergence confirmed through ${rows.at(-1).end} in filings available by ${asOf}.`;
  return rows;
}
