// CLI: node scripts/refresh.js [daily|advance|reset]
// Use from cron/launchd/GitHub Actions for scheduled refreshes when the server isn't running.
import '../src/env.js';
import { refreshDaily, mode } from '../src/pipeline.js';
import { resetData } from '../src/store.js';

const cmd = process.argv[2] || 'daily';
if (!['daily', 'advance', 'reset'].includes(cmd)) throw new Error('Expected daily, advance or reset');
if (cmd === 'reset') { resetData(); console.log('Cleared current mode rankings and snapshots'); process.exit(0); }
const n = cmd === 'advance' ? Number(process.argv[3] || 1) : 1;
for (let i = 0; i < n; i++) {
  console.log(await refreshDaily({ reason: `cli:${cmd}` }));
}
console.log(`mode=${mode()}`);
