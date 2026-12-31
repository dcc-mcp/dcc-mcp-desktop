import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const repository = 'https://github.com/try-auroraview/auroraview-agent-ui/releases/download';
const read = file => JSON.parse(readFileSync(file, 'utf8'));

/** Both clients must point at the immutable GitHub asset, including the same byte integrity. */
export function releasePin(module, manifest = read('package.json'), lock = read('package-lock.json')) {
  assert(['icons', 'agent-ui'].includes(module), 'Unknown AuroraView package');
  const name = '@auroraview/' + module;
  const entry = lock.packages?.['node_modules/' + name];
  assert(entry, 'Missing locked package ' + name);
  const { version, resolved, integrity } = entry;
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const tag = (module === 'icons' ? 'icons-v' : 'v') + version;
  const expected = repository + '/' + tag + '/auroraview-' + module + '-' + version + '.tgz';
  assert.equal(manifest.dependencies?.[name], expected, 'Unexpected release URL for ' + name);
  assert.equal(lock.packages['']?.dependencies?.[name], expected, 'Lock and manifest differ for ' + name);
  assert.equal(resolved, expected, 'Unexpected tarball for ' + name);
  assert.match(integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
  return { name, version, resolved, integrity };
}

export function verifyAssistantRelease(upstreamManifest, upstreamLock) {
  const current = releasePin('agent-ui');
  const candidate = releasePin('agent-ui', upstreamManifest, upstreamLock);
  assert.deepEqual(candidate, current, 'The upstream assistant must use the same Agent UI release as Desktop');
  return current;
}
