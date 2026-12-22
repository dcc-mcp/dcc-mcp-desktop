import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { extractArchive, resolveArchiveExtractCommand } from '../scripts/ci/fetch-sidecars.mjs';

test('resolveArchiveExtractCommand prefers Windows System32 bsdtar to avoid Git Bash GNU tar drive-letter failures', () => {
  const res = resolveArchiveExtractCommand(
    'C:\\Temp\\dcc-cua-1.29.0-x86_64-pc-windows-msvc.zip',
    'C:\\Temp\\out',
    {
      platform: 'win32',
      systemRoot: 'C:\\Windows',
      fileExists: (p) => p.endsWith('System32\\tar.exe') || p.endsWith('System32/tar.exe'),
    },
  );
  assert.match(res.command, /System32[\\/]tar\.exe$/i);
  assert.deepEqual(res.args, [
    '-xf',
    'C:\\Temp\\dcc-cua-1.29.0-x86_64-pc-windows-msvc.zip',
    '-C',
    'C:\\Temp\\out',
  ]);
});

test('resolveArchiveExtractCommand falls back to PowerShell Expand-Archive for zip when System32 tar is absent', () => {
  const res = resolveArchiveExtractCommand(
    'C:\\Temp\\dcc-cua.zip',
    'C:\\Temp\\out',
    {
      platform: 'win32',
      fileExists: () => false,
    },
  );
  assert.equal(res.command, 'powershell.exe');
  assert.ok(res.args.some((a) => a.includes('Expand-Archive')));
});

test('resolveArchiveExtractCommand adds --force-local for non-zip tar archives on Windows fallback and stays standard on POSIX', () => {
  const winTar = resolveArchiveExtractCommand('C:\\Temp\\sidecar.tar.gz', 'C:\\Temp\\out', {
    platform: 'win32',
    fileExists: () => false,
  });
  assert.equal(winTar.command, 'tar');
  assert.equal(winTar.args[0], '--force-local');

  const linuxTar = resolveArchiveExtractCommand('/tmp/sidecar.tar.gz', '/tmp/out', {
    platform: 'linux',
  });
  assert.equal(linuxTar.command, 'tar');
  assert.deepEqual(linuxTar.args, ['-xf', '/tmp/sidecar.tar.gz', '-C', '/tmp/out']);
});

test('extractArchive unpacks a real zip archive on Windows even when Git Bash bin is prepended to PATH', { skip: process.platform !== 'win32' }, () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-fetch-sidecars-test-'));
  try {
    const srcFile = path.join(workDir, 'sample.txt');
    const zipFile = path.join(workDir, 'sample.zip');
    const outDir = path.join(workDir, 'out');
    fs.writeFileSync(srcFile, 'sidecar-ok', 'utf8');
    fs.mkdirSync(outDir, { recursive: true });
    execFileSync(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Compress-Archive -LiteralPath '${srcFile}' -DestinationPath '${zipFile}' -Force`,
      ],
      { stdio: 'pipe' },
    );
    const oldPath = process.env.PATH;
    try {
      process.env.PATH = `C:\\Program Files\\Git\\usr\\bin;${oldPath || ''}`;
      extractArchive(zipFile, outDir);
    } finally {
      process.env.PATH = oldPath;
    }
    assert.equal(fs.readFileSync(path.join(outDir, 'sample.txt'), 'utf8'), 'sidecar-ok');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
