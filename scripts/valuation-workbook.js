// Offline and opt-in. No Python dependency is needed for serving the app.
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { valuation } from '../src/valuation.js';

const input = process.argv[2];
const acquisition = input ? JSON.parse(readFileSync(input, 'utf8')) :
  existsSync(new URL('../src/acquisition.js', import.meta.url)) ? (await import('../src/acquisition.js')).acquisition() : null;
const result = spawnSync(process.env.PYTHON || 'python3', ['scripts/valuation/workbook.py', 'data/valuation-exports'], {
  input: JSON.stringify({ ...valuation(), acquisition }), stdio: ['pipe', 'inherit', 'inherit'],
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
