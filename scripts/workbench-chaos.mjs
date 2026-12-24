/**
 * Run the real workbench store against an in-process, deny-by-default transport.
 * Only synthetic case names, variants and observed effects are recorded.
 */
import { spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    seed: { type: 'string' }, steps: { type: 'string' },
    replay: { type: 'string' }, out: { type: 'string' },
  },
});
if (values.replay && (values.seed || values.steps)) {
  throw new Error('Replay uses the recorded schedule. Omit --steps and --seed.');
}
const replay = values.replay ? resolve(values.replay) : undefined;
const seed = Number(values.seed ?? randomInt(1, 0x100000000));
const steps = Number(values.steps ?? 45);
if (!Number.isInteger(steps) || steps < 1 || steps > 500) throw new Error('Expected 1–500 cases');
if (!Number.isInteger(seed) || seed < 1 || seed > 0xffffffff) throw new Error('Expected a positive 32-bit seed');

const out = resolve(values.out ?? '.audit-output/workbench-' + Date.now() + '.json');
if (existsSync(out)) throw new Error('Choose a new report path for --out');
const result = spawnSync(process.execPath, [
  'node_modules/vitest/vitest.mjs', 'run', 'src/stores/workbenchChaos.test.ts',
], {
  env: { ...process.env, DCC_BUDDY_CHAOS_OPTIONS: JSON.stringify({ seed, steps, replay, out }) },
  windowsHide: true,
  stdio: 'inherit',
});
if (result.error) throw result.error;
if (!existsSync(out)) throw new Error('The workbench did not produce a report');
const report = JSON.parse(readFileSync(out, 'utf8'));
console.log(`Seed ${report.seed} · ${report.trace.length}/${report.schedule.length} cases · ${report.fingerprint}`);
if (report.firstFailure) console.error('First failed case', report.firstFailure);
console.log('Replay with vx node scripts/workbench-chaos.mjs --replay ' + JSON.stringify(out.replaceAll('\\', '/')));
process.exitCode = result.status ?? 1;
if (report.firstFailure || report.trace.length !== report.schedule.length) process.exitCode = 1;
