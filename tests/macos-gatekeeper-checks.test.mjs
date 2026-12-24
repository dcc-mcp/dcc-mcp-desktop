import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bundleIdentifier,
  hasBundleIdentifier,
  hasDeveloperIdAuthority,
  isGatekeeperAccepted,
  isTicketStapled,
  run,
} from '../scripts/ci/macos-gatekeeper-checks.mjs';

const developerIdDisplay = `Executable=/Applications/DCC Buddy.app/Contents/MacOS/dcc_mcp_desktop
Identifier=dev.dcc-mcp.desktop
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20500 size=...
Signature=adhoc
Authority=Developer ID Application: DCC-MCP (TEAMID)
Authority=Developer ID Certification Authority
Authority=Apple Root CA
Timestamp=2026-12-16 00:00:00 +0000`;

const adHocDisplay = `Identifier=dcc_mcp_desktop-aarch64-apple-darwin
Signature=adhoc
Authority=Ad-hoc`;

test('Developer ID authority is recognized', () => {
  assert.equal(hasDeveloperIdAuthority(developerIdDisplay), true);
  assert.equal(hasDeveloperIdAuthority(adHocDisplay), false);
});

test('bundle identifier is extracted from codesign output', () => {
  assert.equal(bundleIdentifier(developerIdDisplay), 'dev.dcc-mcp.desktop');
  assert.equal(bundleIdentifier(adHocDisplay), 'dcc_mcp_desktop-aarch64-apple-darwin');
  assert.equal(bundleIdentifier('no identifier here'), undefined);
});

test('Info.plist bundle identifier detection', () => {
  assert.equal(hasBundleIdentifier(Buffer.from('<?xml?><key>CFBundleIdentifier</key>')), true);
  assert.equal(hasBundleIdentifier(Buffer.from('<?xml?><key>CFBundleName</key>')), false);
});

test('stapled notarization ticket is recognized', () => {
  assert.equal(isTicketStapled('... validate action worked'), true);
  assert.equal(isTicketStapled('ticket found for path ... valid'), true);
  assert.equal(isTicketStapled('A signed resource has been added, modified, or deleted.'), false);
  assert.equal(isTicketStapled('invalid signature or ticket'), false);
});

test('Gatekeeper acceptance is recognized', () => {
  assert.equal(isGatekeeperAccepted('dev.dcc-mcp.desktop: accepted'), true);
  assert.equal(isGatekeeperAccepted('source=no usable signature'), false);
  assert.equal(isGatekeeperAccepted('rejected'), false);
  assert.equal(isGatekeeperAccepted('not accepted'), false);
});

test('run returns combined stdout and stderr on success', () => {
  // codesign --display writes its details to stderr; the authority check needs them.
  const script = "process.stdout.write('out:');process.stderr.write('err')";
  assert.equal(run(process.execPath, ['-e', script]), 'out:err');
});

test('run throws with combined output on nonzero exit', () => {
  const script = "process.stdout.write('bad stdout');process.stderr.write('bad stderr');process.exit(1)";
  assert.throws(
    () => run(process.execPath, ['-e', script]),
    (error) => error.message.includes('bad stdout') && error.message.includes('bad stderr'),
  );
});
