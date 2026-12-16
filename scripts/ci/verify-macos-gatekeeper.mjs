// Offline macOS Gatekeeper acceptance check for a Tauri bundle.
// Run on a macOS host after `tauri build`; no npm install required.
// Usage: node scripts/ci/verify-macos-gatekeeper.mjs [bundle-dir] [expected-identifier]
//
// `bundle-dir` defaults to <CARGO_TARGET_DIR>/<triple>/release/bundle (or
// src-tauri/target/release/bundle). It must contain a macos/ directory with
// the built .app and a dmg/ directory with the .dmg. This mirrors the checks a
// user's Gatekeeper does.
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  bundleIdentifier,
  hasBundleIdentifier,
  hasDeveloperIdAuthority,
  isGatekeeperAccepted,
  isTicketStapled,
  run,
} from './macos-gatekeeper-checks.mjs';

const root = process.cwd();
const bundleArg = process.argv[2];
const expectedIdentifier = process.argv[3] ?? 'dev.dcc-mcp.desktop';
const cargoTargetDir = process.env.CARGO_TARGET_DIR
  ? path.resolve(process.env.CARGO_TARGET_DIR)
  : path.join(root, 'src-tauri', 'target');
const bundleDir = bundleArg
  ? path.resolve(root, bundleArg)
  : path.join(cargoTargetDir, 'release', 'bundle');
const macosDir = path.join(bundleDir, 'macos');
const dmgDir = path.join(bundleDir, 'dmg');

async function requireFile(file) {
  const details = await stat(file).catch(() => undefined);
  if (!details || details.size === 0) throw new Error(`missing or empty: ${file}`);
}

async function findBundle(extension) {
  // Tauri writes .app bundles to bundle/macos but .dmg bundles to bundle/dmg.
  const dir = extension === '.dmg' ? dmgDir : macosDir;
  let entries;
  try {
    entries = await readdir(dir);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`bundle directory not found: ${dir}`);
    throw error;
  }
  const found = entries.find((entry) => path.extname(entry).toLowerCase() === extension);
  if (!found) throw new Error(`no ${extension} bundle found in ${dir}`);
  return path.join(dir, found);
}

if (process.platform !== 'darwin') {
  throw new Error('Gatekeeper verification must run on a macOS host');
}

const app = await findBundle('.app');
const dmg = await findBundle('.dmg');
await requireFile(app);
await requireFile(dmg);

// The .app is what Gatekeeper evaluates after the DMG is mounted and copied.
console.log(`Checking ${path.basename(app)} and ${path.basename(dmg)}`);

// A Developer ID signature must replace the linker's ad-hoc identity.
const display = run('codesign', ['--display', '--verbose=4', app]);
if (!hasDeveloperIdAuthority(display)) {
  throw new Error('app is not signed with a Developer ID Application certificate (ad-hoc or unknown signature)');
}
const identifier = bundleIdentifier(display);
if (identifier !== expectedIdentifier) {
  throw new Error(`bundle identifier ${JSON.stringify(identifier)} does not match ${JSON.stringify(expectedIdentifier)}`);
}

// Bundle-level signature must seal Info.plist and resources.
await requireFile(path.join(app, 'Contents', '_CodeSignature', 'CodeResources'));

// Deep strict verification catches unsealed nested binaries and broken entitlements.
run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);

// Info.plist must declare the bundle identifier.
const infoPlistPath = path.join(app, 'Contents', 'Info.plist');
const infoPlist = await readFile(infoPlistPath);
if (!hasBundleIdentifier(infoPlist)) {
  throw new Error('Info.plist does not declare CFBundleIdentifier');
}

// Notarization ticket must be stapled so offline Gatekeeper checks pass.
const stapler = run('xcrun', ['stapler', 'validate', app]);
if (!isTicketStapled(stapler)) {
  throw new Error(`notarization ticket is not stapled:\n${stapler}`);
}

// Final Gatekeeper assessment: this is exactly what blocks "is damaged".
// Use -t execute because we are assessing an .app, not an installer package.
const assessment = run('spctl', ['-a', '-vvv', '-t', 'execute', app]);
if (!isGatekeeperAccepted(assessment)) {
  throw new Error(`Gatekeeper rejected the app:\n${assessment}`);
}

console.log(assessment || 'Gatekeeper accepted the app');
console.log('macOS Gatekeeper verification passed');
