import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();

async function collectSourceFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectSourceFiles(full)));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

test('1-to-1 Tauri IPC contract: every frontend invoke() command is registered in src-tauri/src/main.rs', async () => {
  const rustMain = await readFile(path.join(root, 'src-tauri/src/main.rs'), 'utf8');
  // A cfg attribute has its own closing bracket. Only terminate at
  // the handler list's closing line, and never count an attribute as a command.
  const handlerMatch = rustMain.match(/tauri::generate_handler!\[([\s\S]*?)^\s*\]/m);
  assert.ok(handlerMatch, 'tauri::generate_handler![...] block must exist in src-tauri/src/main.rs');

  const registeredCommands = new Set();
  for (const rawLine of handlerMatch[1].split('\n')) {
    const cleaned = rawLine.replace(/\/\/.*$/, '').trim().replace(/,$/, '');
    if (!cleaned || cleaned.startsWith('#[')) continue;
    const fnName = cleaned.split('::').at(-1)?.trim();
    if (fnName) {
      registeredCommands.add(fnName);
    }
  }
  assert.ok(registeredCommands.size >= 40, `expected >= 40 registered Tauri commands, got ${registeredCommands.size}`);

  const srcFiles = await collectSourceFiles(path.join(root, 'src'));
  const invokeLiteralRegex = /\binvoke(?:<[\s\S]*?>)?\(\s*['"]([a-z0-9_]+)['"]/g;
  const commandConstRegex = /\b[A-Z0-9_]+_COMMAND\s*=\s*['"]([a-z0-9_]+)['"]/g;

  const missing = [];
  let checkedCount = 0;

  for (const file of srcFiles) {
    const content = await readFile(file, 'utf8');
    const rel = path.relative(root, file);
    for (const regex of [invokeLiteralRegex, commandConstRegex]) {
      regex.lastIndex = 0;
      let match;
      while ((match = regex.exec(content)) !== null) {
        const cmd = match[1];
        checkedCount += 1;
        if (!registeredCommands.has(cmd)) {
          missing.push(`${cmd} (referenced in ${rel})`);
        }
      }
    }
  }

  assert.ok(checkedCount >= 35, `expected to scan >= 35 frontend Tauri command invocations, scanned ${checkedCount}`);
  assert.deepEqual(
    missing,
    [],
    `Unregistered Tauri IPC commands referenced by frontend:\n${missing.join('\n')}`,
  );
});

test('1-to-1 Tauri window, capability, and 4-sidecar packaging contract', async () => {
  const tauriConf = JSON.parse(await readFile(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
  const capabilities = JSON.parse(
    await readFile(path.join(root, 'src-tauri/capabilities/default.json'), 'utf8'),
  );
  const sidecars = JSON.parse(await readFile(path.join(root, 'config/sidecars.json'), 'utf8'));

  const capWindows = new Set(capabilities.windows ?? []);
  for (const win of tauriConf.app.windows) {
    assert.ok(
      capWindows.has(win.label),
      `window "${win.label}" in tauri.conf.json must be authorized in capabilities/default.json`,
    );
    const htmlFile = String(win.url || 'index.html').split('?')[0];
    assert.ok(
      existsSync(path.join(root, htmlFile)) || existsSync(path.join(root, 'public', htmlFile)),
      `window "${win.label}" entry HTML "${htmlFile}" must exist at repository root or public/`,
    );
  }

  const externalBins = new Set(tauriConf.bundle.externalBin ?? []);
  const firstPartyBuiltSidecars = ['binaries/dcc-voice-bridge'];
  for (const bin of sidecars.binaries) {
    const expectedEntry = `binaries/${bin.name}`;
    assert.ok(
      externalBins.has(expectedEntry),
      `sidecar "${bin.name}" in config/sidecars.json must be bundled via "${expectedEntry}" in tauri.conf.json`,
    );
  }
  for (const entry of firstPartyBuiltSidecars) {
    assert.ok(
      externalBins.has(entry),
      `first-party local voice bridge sidecar "${entry}" must be bundled in tauri.conf.json`,
    );
  }
  assert.equal(
    externalBins.size,
    sidecars.binaries.length + firstPartyBuiltSidecars.length,
    'tauri.conf.json externalBin count must match config/sidecars.json + first-party built sidecars 1-to-1',
  );
});
