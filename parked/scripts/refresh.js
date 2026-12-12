// CLI: node scripts/refresh.js [daily|themes|all|advance|reset]
// Use from cron/launchd/GitHub Actions for scheduled refreshes when the server isn't running.
import '../src/env.js';
import { refreshDaily, refreshThemes, mode } from '../src/pipeline.js';
import { resetData } from '../src/store.js';

const cmd = process.argv[2] || 'daily';
if (cmd === 'reset') { resetData(); console.log('Cleared data/state.json and data/snapshots.json'); process.exit(0); }
const n = cmd === 'advance' ? Number(process.argv[3] || 1) : 1;
for (let i = 0; i < n; i++) {
  if (['daily', 'all', 'advance'].includes(cmd)) console.log(await refreshDaily({ reason: `cli:${cmd}` }));
  if (['themes', 'all'].includes(cmd) || (cmd === 'advance' && i === 0)) console.log(await refreshThemes({ reason: `cli:${cmd}` }));
}
console.log(`mode=${mode()}`);
