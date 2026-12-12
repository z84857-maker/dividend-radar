// Minimal settings loader (no dependency). Reads .env, then config/settings.env. Existing environment variables win.
import fs from 'node:fs';
for (const file of ['.env', 'config/settings.env']) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m || process.env[m[1]] !== undefined || m[2] === '') continue;
      process.env[m[1]] = m[2].replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
    }
  } catch { /* file absent */ }
}
