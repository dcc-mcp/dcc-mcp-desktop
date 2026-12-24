// Host-independent helpers for the macOS Gatekeeper acceptance check. Kept
// separate so they can be unit tested on any host, while
// verify-macos-gatekeeper.mjs drives the actual bundle discovery on macOS.
import { spawnSync } from 'node:child_process';

// Run a command and return combined stdout + stderr on success. codesign
// --display and spctl write their details to stderr, so returning only stdout
// would leave the authority/assessment checks with empty input. Nonzero exits
// still throw, and process-spawn errors propagate.
export function run(command, args) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) throw result.error;
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed${output ? `:\n${output}` : ''}`);
  }
  return output;
}

export function hasDeveloperIdAuthority(displayOutput) {
  return /Authority=Developer ID Application:/i.test(displayOutput);
}

export function bundleIdentifier(displayOutput) {
  return /Identifier=([^\s]+)/.exec(displayOutput)?.[1];
}

export function hasBundleIdentifier(infoPlistBuffer) {
  return infoPlistBuffer.includes(Buffer.from('CFBundleIdentifier'));
}

export function isTicketStapled(staplerOutput) {
  // Word boundaries avoid matching "invalid"; Tauri/Apple print one of these on success.
  return /\bvalid\b|already stapled|validate action worked|ticket found/i.test(staplerOutput);
}

export function isGatekeeperAccepted(assessmentOutput) {
  // spctl prints "<bundle>: accepted"; guard against "not accepted".
  return /(?<!not )\baccepted\b/i.test(assessmentOutput);
}
