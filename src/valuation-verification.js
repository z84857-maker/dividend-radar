// Column definitions for these specific EDGAR accessions only. The balance
// sheet in the 2024 10-K supplies the comparative 2023 column.
const rows = {
  revenue: 'Total sales', ebit: 'Operating profit', pretax: 'Earnings before income taxes',
  tax: 'Income tax expense', capex: 'Capital expenditures', da: 'Depreciation and amortization',
  currentAssets: 'Total current assets', cash: 'Cash and cash equivalents',
  currentLiabilities: 'Total current liabilities', currentDebt: 'Current maturities of long-term debt',
  longTermDebt: 'Long-term debt, net', otherClaims: 'Accrued pension liabilities',
};

const plain = html => html.replace(/<[^>]*>/g,' ').replace(/&#160;|&nbsp;|\$/g,' ').replace(/\s+/g,' ').trim();

export function verifyRows(html, sources) {
  const table = (html.match(/<tr\b[^]*?<\/tr>/gi) || []).map(plain);
  return sources.filter(s => {
    const [group, field, peerField] = s.key.split('.');
    if (field === 'shares') {
      const date = new Date(s.period).toLocaleDateString('en-US', { timeZone:'UTC', dateStyle:'long' });
      return !plain(html).includes(s.reported.toLocaleString('en-US') + ' shares of our common stock, 1 par value per share, outstanding as of ' + date)
        || s.reported / 1e6 !== s.value;
    }
    const label = peerField && group !== 'NOC' ? 'Total revenue' : rows[peerField ?? field];
    const column = group === 'bridge' ? 0 : 2025 - Number(peerField ? field : group);
    const index = group === '2023' && ['cash','currentDebt','currentAssets','currentLiabilities'].includes(field) ? 1 : column;
    const sign = ['tax','capex'].includes(field) ? -1 : 1;
    return !table.some(row => {
      if (!label || !row.startsWith(label + ' ')) return false;
      const values = row.slice(label.length).trim().replace(/&#8212;/g,'0')
        .replaceAll(',','').replace(/\(\s*(\d+)\s*\)/g,'-$1').split(' ');
      return /^-?\d+$/.test(values[index]) && Number(values[index]) === sign * s.value;
    });
  }).map(s => s.key);
}

// Compare only the live screen for this case. A newer close does not belong
// to a historical ranking and must never replace the case price by itself.
export function verifyScreen(model, ranking, stock) {
  return Boolean(ranking?.top?.type === 'operating' && ranking.top.rank === 1 &&
    ranking.top.ticker === model.ticker && ranking.asOf === model.rankingDate &&
    ranking.generatedAt === model.snapshot.builtAt && stock?.price?.last === model.price &&
    stock.price.date === model.priceDate &&
    stock.sources?.some(s => s.label === model.priceSource && s.fetchedAt === model.priceFetchedAt) &&
    stock.dividends?.some(d => d.kind === 'regular' && d.amount > 0 && d.exDate <= model.asOf));
}
