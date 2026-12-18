// Vendor only the reviewed browser runtime. The app never fetches SDK code at startup.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const target = fileURLToPath(new URL('../src/vendor/guidekit/', import.meta.url));
const files = ['LICENSE', 'core.js', 'dom.js', 'guidekit.css', 'i18n.js', 'index.d.ts', 'index.js', 'runtime.js', 'runtime.d.ts', 'surface.js', 'wasm.js', 'engine.js'];
const normalize = (source) => source.replaceAll('\r\n', '\n');
const sha = (source) => createHash('sha256').update(normalize(source)).digest('hex');
const [source, revision] = process.argv.slice(2);
const lockPath = join(target, 'source.json');
const repository = 'https://github.com/dcc-mcp/guidekit.git';

if (source === '--check') {
  const lock = JSON.parse(await readFile(lockPath, 'utf8'));
  if (lock.repository !== repository || !/^[0-9a-f]{40}$/.test(lock.revision)) {
    throw new Error('Expected a pinned GuideKit revision');
  }
  for (const file of files) {
    if (sha(await readFile(join(target, file), 'utf8')) !== lock.sha256[file]) {
      throw new Error('GuideKit SDK drift in ' + file);
    }
  }
  const unexpected = (await readdir(target)).filter((file) => ![...files, 'source.json'].includes(file));
  if (unexpected.length) throw new Error('Unexpected SDK files: ' + unexpected.join(', '));
  console.log('Verified GuideKit SDK ' + lock.revision);
} else {
  if (!source || !/^[0-9a-f]{40}$/.test(revision ?? '')) {
    throw new Error('Usage: vx node scripts/vendor-guidekit.mjs <guidekit-checkout> <40-character-commit> | --check');
  }
  const git = (...args) => execFileSync('vx', ['git', '-C', resolve(source), ...args], { encoding: 'utf8' });
  if (git('remote', 'get-url', 'origin').trim() !== repository) throw new Error('Unexpected GuideKit origin');
  const read = (file) => normalize(git('show', revision + ':sdk/' + file));
  const pkg = JSON.parse(read('package.json'));
  if (pkg.name !== '@dcc-mcp/guidekit' || pkg.license !== 'MIT') throw new Error('Unexpected GuideKit package');
  const contents = files.map((file) => [file, read(file)]);
  const sha256 = Object.fromEntries(contents.map(([file, value]) => [file, sha(value)]));
  await mkdir(target, { recursive: true });
  for (const [file, value] of contents) await writeFile(join(target, file), value);
  await writeFile(lockPath, JSON.stringify({ repository, revision, version: pkg.version, sha256 }, null, 2) + '\n');
}
