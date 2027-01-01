import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const repo = path.resolve(import.meta.dirname, '..', '..');
const sidecarsPath = path.join(repo, 'config', 'sidecars.json');

function run(command, args) {
  return execFileSync(command, args, {
    cwd: repo,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  }).trim();
}

function parseJson(command, args) {
  return JSON.parse(run(command, args));
}

export function normalizeVersion(value) {
  const match = String(value ?? '').match(/(?:^|\s|v)(\d+\.\d+\.\d+)(?:\s|$)/);
  return match?.[1] ?? null;
}

export function validateDccCuaContract({ sidecars, cliVersion, ping, manifest }) {
  const errors = [];
  const pinned = sidecars.binaries?.find(item => item.name === 'dcc-cua')?.releaseTag?.replace(/^v/, '');
  const versions = {
    pinned: normalizeVersion(pinned),
    cli: normalizeVersion(cliVersion),
    host: normalizeVersion(ping?.host_version),
    manifest: normalizeVersion(manifest?.version),
  };
  const unique = [...new Set(Object.values(versions).filter(Boolean))];
  if (Object.values(versions).some(value => !value)) {
    errors.push(`missing dcc-cua version evidence ${JSON.stringify(versions)}`);
  } else if (unique.length !== 1) {
    errors.push(`dcc-cua version mismatch ${JSON.stringify(versions)}`);
  }
  const manifestProtocol = manifest?.host?.protocol_version ?? manifest?.protocol_version;
  if (ping?.protocol_version !== manifestProtocol) {
    errors.push(`dcc-cua protocol mismatch cli=${ping?.protocol_version} manifest=${manifestProtocol}`);
  }

  const capabilities = new Set(manifest?.host?.capabilities ?? []);
  for (const capability of [
    'exact_window_state',
    'session_health',
    'scoped_raw_input',
    'background_first_input_delivery',
  ]) {
    if (!capabilities.has(capability)) errors.push(`missing safety capability ${capability}`);
  }
  const health = manifest?.host?.session_health ?? {};
  for (const component of ['interactive_input', 'exact_target_window', 'action_evidence_epoch', 'transition_sequence']) {
    if (!health.components?.includes(component)) errors.push(`session_health missing component ${component}`);
  }
  if (health.fresh_observation_required !== true) errors.push('session_health must require a fresh observation');
  if (health.safe_to_input_authority !== 'preflight_only') errors.push('session_health safe_to_input_authority must be preflight_only');
  if (health.state_changed_during_probe_blocker !== 'state_changed_during_probe') {
    errors.push('session_health must block input when target state changes during probe');
  }
  const authorization = manifest?.host?.task_authorization ?? {};
  if (authorization.exact_window_identity !== true) errors.push('task authorization must bind an exact window identity');
  if (authorization.expiry_and_revocation_checked_per_action !== true) {
    errors.push('task authorization must check expiry and revocation per action');
  }
  return { ok: errors.length === 0, errors, versions };
}

export function collectDccCuaContract() {
  const sidecars = JSON.parse(fs.readFileSync(sidecarsPath, 'utf8'));
  return {
    sidecars,
    cliVersion: run('dcc-cua', ['--version']),
    ping: parseJson('dccmcp', ['cua', '--', 'ping']),
    manifest: parseJson('dccmcp', ['cua', '--', 'manifest']),
  };
}

function main() {
  try {
    const result = validateDccCuaContract(collectDccCuaContract());
    const output = { ...result, checked_at: new Date().toISOString() };
    if (process.argv.includes('--json')) console.log(JSON.stringify(output));
    else console.log(`dcc-cua contract ${result.ok ? 'PASS' : 'FAIL'} ${JSON.stringify(result.versions)}`);
    if (!result.ok) {
      for (const error of result.errors) console.error(`- ${error}`);
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`dcc-cua contract unavailable: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) main();
