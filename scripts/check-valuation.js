// Re-check reviewed numbers without replacing the last good case or calling FMP.
import '../src/env.js';
import { readCache } from '../src/net.js';
import { secGet } from '../src/providers/live.js';
import { caseInputs } from '../src/valuation-inputs.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyRows, verifyScreen } from '../src/valuation-verification.js';

const model = caseInputs();
if (process.argv.includes('--screen')) {
  const load = name => JSON.parse(readFileSync(join(process.env.DATA_DIR || 'data', 'live', name + '.json'), 'utf8'));
  const matched = verifyScreen(model, load('state').rankings.dividend, load('snapshots')[model.ticker]);
  console.log('Dividend rank, operating status, dividend, close and timestamps', matched ? 'matched' : 'not matched');
  if (!matched) process.exitCode = 1;
}

const reported = model.sources.filter(s => s.kind === 'reported' && s.url.startsWith('https://www.sec.gov/Archives/'));
for (const url of new Set(reported.map(s => s.url))) {
  const sources = reported.filter(s => s.url === url);
  // Immutable accession URLs. Read any cached copy before considering a request.
  let html = readCache(url)?.body;
  if (!html && process.env.SEC_USER_AGENT?.includes('@')) {
    const result = await secGet(url, 24*365, {
      as: 'text', headers: { 'User-Agent': process.env.SEC_USER_AGENT, Accept: 'text/html' },
      validate: body => typeof body === 'string' && /<ix:nonFraction/i.test(body),
    });
    html = result.data;
  }
  if (!html) {
    console.error('Unavailable. Check SEC_USER_AGENT or cache.', url);
    process.exitCode = 1;
    continue;
  }
  const failed = verifyRows(html, sources);
  console.log(url, sources.length - failed.length, '/', sources.length, 'matched', failed.join(', '));
  if (failed.length) process.exitCode = 1;
}
if (process.exitCode) console.error('Review required. Retained case dated', model.asOf);
