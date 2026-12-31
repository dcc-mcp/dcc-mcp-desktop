import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = file => JSON.parse(readFileSync(file, 'utf8'));

/** Require exact npm versions in both manifests and canonical public registry archives. */
export function releasePin(module, manifest, lock) {
  assert(['icons', 'agent-ui'].includes(module), 'Unknown AuroraView package');
  assert(manifest && lock, 'Missing package manifest or lockfile');
  const name = '@auroraview/' + module;
  const entry = lock.packages?.['node_modules/' + name];
  assert(entry, 'Missing locked package ' + name);
  const { version, resolved, integrity } = entry;
  assert.match(version, /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/);
  assert.equal(manifest.dependencies?.[name], version, 'Expected an exact npm version for ' + name);
  assert.equal(lock.packages['']?.dependencies?.[name], version, 'Lock and manifest differ for ' + name);
  assert.equal(resolved, `https://registry.npmjs.org/${name}/-/${module}-${version}.tgz`,
    'Unexpected npm registry archive for ' + name);
  assert.match(integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
  return { name, version, resolved, integrity };
}

export function verifyAssistantRelease(upstreamManifest, upstreamLock) {
  const manifest = read('package.json');
  const lock = read('package-lock.json');
  function shared(module) {
    const current = releasePin(module, manifest, lock);
    const candidate = releasePin(module, upstreamManifest, upstreamLock);
    assert.deepEqual(candidate, current, 'Desktop and the assistant must use the same npm package for ' + current.name);
    return current;
  }
  return { shared_component: shared('agent-ui'), shared_icons: shared('icons') };
}
