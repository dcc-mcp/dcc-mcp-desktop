import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CJK_RE = /[\u4e00-\u9fff]/;

function walkSourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['locales', 'node_modules', 'target', 'dist'].includes(entry.name)) continue;
      walkSourceFiles(full, out);
    } else if (/\.(ts|tsx|rs|css)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

test('source comments across src/ and src-tauri/src/ contain no CJK text', () => {
  const files = [
    ...walkSourceFiles(path.join(root, 'src')),
    ...walkSourceFiles(path.join(root, 'src-tauri', 'src')),
  ];
  const violations = [];
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (
        CJK_RE.test(trimmed) &&
        (trimmed.startsWith('//') ||
          trimmed.startsWith('/*') ||
          trimmed.startsWith('*') ||
          trimmed.startsWith('{/*'))
      ) {
        violations.push(`${path.relative(root, file)}:${idx + 1}: ${trimmed}`);
      }
    });
  }
  assert.deepEqual(
    violations,
    [],
    `Found CJK source comments that should be written in English:\n${violations.join('\n')}`,
  );
});

test('en-US, zh-CN, and ja-JP locale catalogs share exact keys for managed namespaces', () => {
  const locales = ['en-US', 'zh-CN', 'ja-JP'];
  const catalogs = Object.fromEntries(
    locales.map((code) => [
      code,
      JSON.parse(readFileSync(path.join(root, 'src', 'locales', `${code}.json`), 'utf8')),
    ]),
  );

  const managedNamespaces = ['portraitMotion', 'viewport', 'feed', 'composer', 'mobileAccess', 'cloudRelay'];
  for (const ns of managedNamespaces) {
    const enKeys = Object.keys(catalogs['en-US'][ns] ?? {}).sort();
    assert.ok(enKeys.length > 0, `en-US.json must define namespace "${ns}"`);
    for (const code of ['zh-CN', 'ja-JP']) {
      const keys = Object.keys(catalogs[code][ns] ?? {}).sort();
      assert.deepEqual(
        keys,
        enKeys,
        `${code}.json namespace "${ns}" keys must match en-US.json exactly`,
      );
    }
  }
});
