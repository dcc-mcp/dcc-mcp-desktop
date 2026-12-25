import { readFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const read = async (relative) => JSON.parse(await readFile(path.join(root, relative), 'utf8'));
const packageJson = await read('package.json');
const tauriConfig = await read('src-tauri/tauri.conf.json');
const lock = await readFile(path.join(root, 'src-tauri', 'Cargo.lock'), 'utf8');
// Cargo writes one [[package]] table per resolution. Registry and git entries
// carry a source, even when they share a name with a workspace member.
const packageFields = (entry) => ({
  name: entry.match(/^name\s*=\s*"([^"]+)"/m)?.[1],
  version: entry.match(/^version\s*=\s*"([^"]+)"/m)?.[1] ?? null,
});
const localPackages = lock.split(/^\[\[package\]\]\s*$/m).slice(1)
  .filter((entry) => !/^source\s*=/m.test(entry))
  .map(packageFields);
const expected = process.argv[2];
const expectedVersion = expected?.replace(/^v/, '');

const versions = {
  'package.json': packageJson.version,
  'tauri.conf.json': tauriConfig.version,
};
for (const file of ['src-tauri/Cargo.toml', 'src-tauri/crates/dcc-voice-bridge/Cargo.toml']) {
  const cargo = await readFile(path.join(root, file), 'utf8');
  const { name, version } = packageFields(cargo.split(/^\[package\]\s*$/m)[1]?.split(/^\[/m)[0] ?? '');
  const matches = localPackages.filter((entry) => entry.name === name);
  versions[file] = version;
  versions[`src-tauri/Cargo.lock (${name})`] = name && matches.length === 1 ? matches[0].version : null;
}
const unique = new Set(Object.values(versions));
if (unique.size !== 1 || (expectedVersion && !unique.has(expectedVersion))) {
  console.error(JSON.stringify({ versions, expected }, null, 2));
  process.exit(1);
}
console.log(`version contract ok: ${[...unique][0]}`);
