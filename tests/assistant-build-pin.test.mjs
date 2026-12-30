import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const pin = JSON.parse(readFileSync('docs/assistant-build-pin.json', 'utf8'));
const check = (...paths) => spawnSync(process.env.PYTHON || 'python', [
  '-I', '-B', '-c',
  "from pathlib import Path; import runpy,sys; d=runpy.run_path('scripts/packaging/build_buddy_preview.py');print(d['release_digest'](*map(Path,sys.argv[1:])))",
  ...paths,
], { encoding: 'utf8' });

test('kit builder consumes the same pinned release as the native preview', () => {
  const result = check();
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.equal(result.stdout.trim(), pin.sha256);
});

test('kit builder rejects invalid or divergent build manifests before staging', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'buddy-pin-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'release.json');
  for (const invalid of [
    { schema: 'unknown' }, { upstream_repository: 'unreviewed' },
    { archive: 'latest.zip' }, { version: null }, { sha256: 'missing' },
    { sha256: '0'.repeat(64) },
  ]) {
    writeFileSync(path, JSON.stringify({ ...pin, ...invalid }));
    const result = check(path);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /ValueError/);
  }
});
