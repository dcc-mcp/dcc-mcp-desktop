import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { copyFile, link, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import policy from '../config/magpie-windows.json' with { type: 'json' };
import { verifyMagpieFiles } from '../scripts/ci/verify-magpie-files.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const run = promisify(execFile);

async function fixture(t, adjust = () => {}) {
  const root = await mkdtemp(join(tmpdir(), 'magpie-inputs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  const app = join(root, 'extracted');
  const installed = join(app, 'magpie');
  const script = 'scripts/ci/verify-magpie-files.mjs';
  for (const dir of [source, installed, join(root, 'scripts/ci'), join(root, 'config')]) {
    await mkdir(dir, { recursive: true });
  }

  // A temporary copy uses ephemeral test pins. The production function and
  // CLI have no trust override. All files, including the .exe names, are text.
  const pins = structuredClone(policy);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  pins.releasePublicKey = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
  for (const [asset, name] of [
    [pins.bundle.asset, 'magpie.exe'], ['LICENSE', 'LICENSE'], ['THIRD_PARTY_NOTICES', 'THIRD_PARTY_NOTICES'],
  ]) {
    const text = 'Inert test text for ' + asset;
    await writeFile(join(source, asset), text);
    await writeFile(join(installed, name), text);
    if (name === 'magpie.exe') pins.bundle.sha256 = hash(text);
    else pins.notices[name] = hash(text);
  }
  adjust(pins);
  await copyFile(script, join(root, script));
  await writeFile(join(root, 'config/magpie-windows.json'), JSON.stringify(pins));
  const { verifyMagpieFiles: check, verifyMagpieRelease: release } = await import(pathToFileURL(join(root, script)).href);
  const row = pins.bundle.sha256 + '  ' + pins.bundle.asset + '\n';
  async function publish(sums = row, version = pins.version) {
    const bytes = Buffer.from('magpie release ' + version + '\n' + sums);
    await writeFile(join(source, 'SHA256SUMS'), sums);
    await writeFile(join(source, 'SHA256SUMS.sig'), sign(null, bytes, privateKey).toString('base64') + '\n');
  }
  await publish();
  return { root, source, app, installed, check, release, row, publish, pins };
}

test('release-only inspection never claims an installed file match', async t => {
  const f = await fixture(t);
  await unlink(join(f.installed, 'magpie.exe'));
  const report = await f.release(f.source);
  assert.equal(report.status, 'release-only');
  assert.equal(report.extractedFiles, 'not-checked');
  assert.equal(report.releaseListSignature, 'verified');
  await assert.rejects(f.check(f.source, f.app), /file set/);
  await writeFile(join(f.source, f.pins.bundle.asset), 'wrong');
  await assert.rejects(f.release(f.source), /Release file mismatch/);
});

test('a signed source and an extracted file set prove byte matches only', async t => {
  const f = await fixture(t);
  await assert.rejects(verifyMagpieFiles(f.source, f.app), /signature/);
  await assert.rejects(f.check(f.source), /directory/);
  await assert.rejects(f.check(f.installed, f.app), /Separate/);
  const result = await f.check(f.source, f.app);
  assert.equal(result.status, 'file-match');
  assert.equal(result.extractedFiles, 'verified');
  assert.equal(result.releaseListSignature, 'verified');
  assert.equal(result.cliSha256, f.pins.bundle.sha256);
  assert.equal(result.authenticode, 'not-checked');
  assert.equal(result.buildAttestation, 'not-checked');
  assert.equal(result.installerProvenance, 'not-checked');
  assert.ok(!JSON.stringify(result).includes(f.source));
});

test('version, original bytes and exactly one approved signed CLI row are required', async t => {
  const f = await fixture(t);
  await f.publish(f.row, policy.previous[0].version);
  await assert.rejects(f.check(f.source, f.app), /signature/);
  await f.publish();
  await writeFile(join(f.source, 'SHA256SUMS'), f.row.replace('\n', '\r\n'));
  await assert.rejects(f.check(f.source, f.app), /signature/);
  for (const invalid of [f.row + f.row, f.row.replace(f.pins.bundle.asset, policy.reuseOnly.asset),
    f.row.replace(f.pins.bundle.sha256, hash('wrong')), f.row.trimEnd() + ' extra\n']) {
    await f.publish(invalid);
    await assert.rejects(f.check(f.source, f.app), /checksum/);
  }
  await unlink(join(f.source, 'SHA256SUMS.sig'));
  await assert.rejects(f.check(f.source, f.app), { code: 'ENOENT' });
});

test('each source and extracted file is checked, including notices and portable markers', async t => {
  const f = await fixture(t);
  for (const [folder, names] of [
    [f.source, [f.pins.bundle.asset, 'LICENSE', 'THIRD_PARTY_NOTICES']],
    [f.installed, ['magpie.exe', 'LICENSE', 'THIRD_PARTY_NOTICES']],
  ]) {
    for (const name of names) {
      const path = join(folder, name);
      const original = await readFile(path);
      await writeFile(path, 'tampered');
      await assert.rejects(f.check(f.source, f.app), /file mismatch/);
      await writeFile(path, original);
    }
  }
  await writeFile(join(f.installed, '.portable'), '');
  await assert.rejects(f.check(f.source, f.app), /file set/);
  await unlink(join(f.installed, '.portable'));
  await unlink(join(f.installed, 'magpie.exe'));
  await assert.rejects(f.check(f.source, f.app), /file set/);
  await link(join(f.source, f.pins.bundle.asset), join(f.installed, 'magpie.exe'));
  await assert.rejects(f.check(f.source, f.app), /linked/);
});

test('accepts an alias through a directory ancestor but rejects a directory link', async t => {
  const f = await fixture(t);
  const aliasRoot = join(dirname(f.source), 'magpie-alias');
  try {
    await symlink(dirname(f.source), aliasRoot, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EACCES') return t.skip('directory links are unavailable');
    throw error;
  }
  t.after(() => rm(aliasRoot, { recursive: true, force: true }));
  const aliasedSource = join(aliasRoot, basename(f.source));
  const aliasedApp = join(aliasRoot, basename(f.app));
  const result = await f.check(aliasedSource, aliasedApp);
  assert.equal(result.status, 'file-match');

  const linkedSource = join(dirname(f.source), 'magpie-source-link');
  await symlink(f.source, linkedSource, process.platform === 'win32' ? 'junction' : 'dir');
  t.after(() => rm(linkedSource, { recursive: true, force: true }));
  await assert.rejects(f.release(linkedSource), /directory link/);

  await rm(f.installed, { recursive: true, force: true });
  await symlink(f.source, f.installed, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(f.check(f.source, f.app), /directory link/);
});

test('CLI accepts a canonicalized directory alias', async t => {
  const f = await fixture(t);
  const aliasRoot = join(dirname(f.source), 'magpie-cli-alias');
  try {
    await symlink(dirname(f.source), aliasRoot, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EACCES') return t.skip('directory links are unavailable');
    throw error;
  }
  t.after(() => rm(aliasRoot, { recursive: true, force: true }));
  const aliasedScript = join(aliasRoot, 'scripts/ci/verify-magpie-files.mjs');
  const { stdout } = await run(process.execPath, [aliasedScript, '--release-only', join(aliasRoot, basename(f.source))]);
  assert.equal(JSON.parse(stdout).status, 'release-only');
  await assert.rejects(
    run(process.execPath, [aliasedScript, '--release-only']),
    error => error.code === 1 && error.stderr.includes('Magpie file check failed'),
  );
});

for (const [name, adjust] of [
  ['wrong target', pins => { pins.target = 'aarch64-apple-darwin'; }],
  ['previous CLI', pins => { pins.bundle.sha256 = pins.previous[0].cli; }],
  ['desktop image', pins => { pins.bundle.sha256 = pins.reuseOnly.sha256; }],
  ['unreviewed distribution', pins => { pins.repository = 'other'; }],
]) {
  test('refuses ' + name + ' before inspecting payloads', async t => {
    const f = await fixture(t, adjust);
    await assert.rejects(f.check(f.source, f.app), /policy/);
  });
}
