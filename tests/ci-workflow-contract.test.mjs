import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const ciWorkflowPath = path.join(rootDir, '.github/workflows/ci.yml');
const validationModeScript = path.join(rootDir, 'scripts/ci/desktop-validation-mode.mjs');

function extractConcurrencyGroup(workflowText) {
  const match = workflowText.match(/^concurrency:\r?\n  group: >-\r?\n((?:    .+\r?\n)+)/m);
  assert.ok(match, 'ci.yml must define a folded concurrency.group expression');
  return match[1].replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
}

function evalConcurrencyGroup(expr, github) {
  const inner = expr.match(/^ci-\$\{\{\s*(.+)\s*\}\}$/)?.[1];
  assert.ok(inner, `unexpected concurrency expression: ${expr}`);
  const format = (template, ...args) =>
    template.replace(/\{(\d+)\}/g, (_, idx) => String(args[Number(idx)]));
  const fn = new Function('github', 'format', `return (${inner});`);
  return `ci-${fn(github, format)}`;
}

function extractResultScript(workflowText) {
  const match = workflowText.match(
    /- name: Require all checks selected for this change\r?\n\s+run: \|\r?\n((?:          .+\r?\n?)+)/,
  );
  assert.ok(match, 'ci.yml must define the Require all checks step');
  return match[1].replace(/^          /gm, '');
}

function runValidationMode(cwd, env) {
  const outFile = path.join(cwd, 'github-output.txt');
  fs.writeFileSync(outFile, '', 'utf8');
  const res = spawnSync(process.execPath, [validationModeScript], {
    cwd,
    env: { ...process.env, ...env, GITHUB_OUTPUT: outFile },
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const match = fs.readFileSync(outFile, 'utf8').match(/^mode=(\w+)$/m);
  assert.ok(match, 'validation mode script must write mode=<value>');
  return match[1];
}

function initFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-ci-fixture-'));
  const git = (...args) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-b', 'main');
  git('config', 'user.email', 'ci-fixture@example.com');
  git('config', 'user.name', 'CI Fixture');
  fs.writeFileSync(path.join(dir, 'README.md'), '# base\n');
  git('add', 'README.md');
  git('commit', '-m', 'base');
  const baseSha = git('rev-parse', 'HEAD');
  return { dir, git, baseSha };
}

test('ci.yml unifies PR synchronize and ci:macos label concurrency while isolating noop labels', () => {
  const workflow = fs.readFileSync(ciWorkflowPath, 'utf8');
  const groupExpr = extractConcurrencyGroup(workflow);

  const prOpened = evalConcurrencyGroup(groupExpr, {
    event_name: 'pull_request',
    run_id: 10,
    ref: 'refs/pull/42/merge',
    event: { action: 'opened', pull_request: { number: 42 } },
  });
  const prSync = evalConcurrencyGroup(groupExpr, {
    event_name: 'pull_request',
    run_id: 11,
    ref: 'refs/pull/42/merge',
    event: { action: 'synchronize', pull_request: { number: 42 } },
  });
  const prMacLabel = evalConcurrencyGroup(groupExpr, {
    event_name: 'pull_request',
    run_id: 12,
    ref: 'refs/pull/42/merge',
    event: { action: 'labeled', label: { name: 'ci:macos' }, pull_request: { number: 42 } },
  });
  const prUnrelatedLabel = evalConcurrencyGroup(groupExpr, {
    event_name: 'pull_request',
    run_id: 13,
    ref: 'refs/pull/42/merge',
    event: { action: 'labeled', label: { name: 'documentation' }, pull_request: { number: 42 } },
  });
  const mainPush = evalConcurrencyGroup(groupExpr, {
    event_name: 'push',
    run_id: 14,
    ref: 'refs/heads/main',
    event: {},
  });
  const manualDispatch = evalConcurrencyGroup(groupExpr, {
    event_name: 'workflow_dispatch',
    run_id: 15,
    ref: 'refs/heads/main',
    event: {},
  });

  assert.equal(prOpened, 'ci-pr-42');
  assert.equal(prSync, prOpened);
  assert.equal(prMacLabel, prOpened);
  assert.equal(prUnrelatedLabel, 'ci-pr-label-noop-13');
  assert.notEqual(prUnrelatedLabel, prOpened);
  assert.equal(mainPush, 'ci-refs/heads/main');
  assert.equal(manualDispatch, 'ci-15');
});

test('desktop-validation-mode classifies docs, web, full/mac-sensitive, and push events dynamically', () => {
  const { dir, git, baseSha } = initFixtureRepo();
  try {
    git('checkout', '-b', 'docs-only', baseSha);
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'docs/note.md'), 'docs change\n');
    git('add', 'docs/note.md');
    git('commit', '-m', 'docs');
    const docsSha = git('rev-parse', 'HEAD');
    assert.equal(
      runValidationMode(dir, {
        GITHUB_EVENT_NAME: 'pull_request',
        BASE_SHA: baseSha,
        HEAD_SHA: docsSha,
      }),
      'docs',
    );

    git('checkout', '-b', 'web-only', baseSha);
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src/app.tsx'), 'export const App = () => null;\n');
    git('add', 'src/app.tsx');
    git('commit', '-m', 'web');
    const webSha = git('rev-parse', 'HEAD');
    assert.equal(
      runValidationMode(dir, {
        GITHUB_EVENT_NAME: 'pull_request',
        BASE_SHA: baseSha,
        HEAD_SHA: webSha,
      }),
      'web',
    );

    git('checkout', '-b', 'mac-sensitive', baseSha);
    fs.mkdirSync(path.join(dir, 'src-tauri/src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src-tauri/src/main.rs'), 'fn main() {}\n');
    git('add', 'src-tauri/src/main.rs');
    git('commit', '-m', 'tauri');
    const fullSha = git('rev-parse', 'HEAD');
    assert.equal(
      runValidationMode(dir, {
        GITHUB_EVENT_NAME: 'pull_request',
        BASE_SHA: baseSha,
        HEAD_SHA: fullSha,
      }),
      'full',
    );
    assert.equal(
      runValidationMode(dir, {
        GITHUB_EVENT_NAME: 'push',
        BASE_SHA: baseSha,
        HEAD_SHA: docsSha,
      }),
      'full',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the passive Windows updater cannot be blocked by a language selection dialog', () => {
  const config = JSON.parse(fs.readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url)));
  assert.equal(config.plugins.updater.windows.installMode, 'passive');
  assert.equal(config.bundle.windows.nsis.displayLanguageSelector, false);
  assert.ok(config.bundle.windows.nsis.languages.includes('English'));
  assert.ok(config.bundle.windows.nsis.languages.includes('SimpChinese'));
  const upgrade = fs.readFileSync(new URL('../scripts/ci/windows-upgrade.ps1', import.meta.url), 'utf8');
  assert.match(upgrade, /targetConfig\s*=\s*Get-Content[\s\S]*tauri\.conf\.json/);
  assert.match(upgrade, /targetDisplaysLanguageSelector/);
  assert.match(upgrade, /saved-target-config/);
});

test('ci.yml result job enforces installed upgrades and required macOS checks', () => {
  const workflow = fs.readFileSync(ciWorkflowPath, 'utf8');
  const script = extractResultScript(workflow);
  const runCase = (env) =>
    spawnSync('bash', ['-euo', 'pipefail', '-c', script], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
    }).status;

  assert.equal(
    runCase({
      SCOPE: 'success', CONTRACT: 'success', MODE: 'docs',
      UI: 'skipped', SMOKE: 'skipped', MAC: 'skipped', UPGRADE: 'skipped',
      EVENT: 'pull_request', HAS_MAC_LABEL: 'false',
    }),
    0,
  );
  assert.equal(
    runCase({
      SCOPE: 'success', CONTRACT: 'success', MODE: 'web',
      UI: 'success', SMOKE: 'success', MAC: 'skipped', UPGRADE: 'success',
      EVENT: 'pull_request', HAS_MAC_LABEL: 'false',
    }),
    0,
  );
  assert.equal(
    runCase({
      SCOPE: 'success', CONTRACT: 'success', MODE: 'full',
      UI: 'success', SMOKE: 'success', MAC: 'skipped', UPGRADE: 'success',
      EVENT: 'pull_request', HAS_MAC_LABEL: 'false',
    }),
    0,
  );
  assert.equal(
    runCase({
      SCOPE: 'success', CONTRACT: 'success', MODE: 'full',
      UI: 'success', SMOKE: 'success', MAC: 'success', UPGRADE: 'success',
      EVENT: 'pull_request', HAS_MAC_LABEL: 'true',
    }),
    0,
  );
  for (const upgrade of ['cancelled', 'skipped', 'failure', '']) {
    for (const mode of ['web', 'full']) {
      assert.notEqual(runCase({
        SCOPE: 'success', CONTRACT: 'success', MODE: mode, UPGRADE: upgrade,
        UI: 'success', SMOKE: 'success', MAC: 'skipped', EVENT: 'pull_request', HAS_MAC_LABEL: 'false',
      }), 0, 'Changes requiring upgrade coverage must fail without an installed pass');
    }
  }
  for (const badMac of ['cancelled', 'skipped', 'failure']) {
    assert.notEqual(
      runCase({
        SCOPE: 'success', CONTRACT: 'success', MODE: 'full',
        UI: 'success', SMOKE: 'success', MAC: badMac, UPGRADE: 'success',
        EVENT: 'pull_request', HAS_MAC_LABEL: 'true',
      }),
      0,
      `PR with ci:macos must fail when macOS result is ${badMac}`,
    );
    assert.notEqual(
      runCase({
        SCOPE: 'success', CONTRACT: 'success', MODE: 'full',
        UI: 'success', SMOKE: 'success', MAC: badMac, UPGRADE: 'success',
        EVENT: 'push', HAS_MAC_LABEL: 'false',
      }),
      0,
      `main push must fail when macOS result is ${badMac}`,
    );
  }
});
