import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const TAURI_DIR = resolve(ROOT, 'src-tauri');
const conf = JSON.parse(readFileSync(resolve(TAURI_DIR, 'tauri.conf.json'), 'utf8'));

function inspectBmp24(filePath) {
  const buf = readFileSync(filePath);
  assert.equal(buf.subarray(0, 2).toString('ascii'), 'BM', `${filePath} must have BM header`);
  const width = buf.readInt32LE(18);
  const height = Math.abs(buf.readInt32LE(22));
  const bpp = buf.readUInt16LE(28);
  const compression = buf.readUInt32LE(30);
  return { width, height, bpp, compression };
}

function inspectPng(filePath) {
  const buf = readFileSync(filePath);
  assert.ok(
    buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    `${filePath} must have valid PNG signature`,
  );
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

test('NSIS installer configures DCC Buddy logo, welcome sidebar, header, and hooks', () => {
  const nsis = conf.bundle?.windows?.nsis;
  assert.ok(nsis, 'bundle.windows.nsis must be configured');
  assert.equal(nsis.installerIcon, 'icons/icon.ico');
  assert.equal(nsis.headerImage, 'installer/nsis-header.bmp');
  assert.equal(nsis.sidebarImage, 'installer/nsis-sidebar.bmp');
  assert.equal(nsis.installerHooks, 'installer/hooks.nsh');

  assert.ok(existsSync(resolve(TAURI_DIR, nsis.installerIcon)));
  assert.ok(existsSync(resolve(TAURI_DIR, nsis.installerHooks)));

  const header = inspectBmp24(resolve(TAURI_DIR, nsis.headerImage));
  assert.deepEqual(header, { width: 150, height: 57, bpp: 24, compression: 0 });

  const sidebar = inspectBmp24(resolve(TAURI_DIR, nsis.sidebarImage));
  assert.deepEqual(sidebar, { width: 164, height: 314, bpp: 24, compression: 0 });
});

test('WiX MSI installer configures DCC Buddy banner and welcome dialog artwork', () => {
  const wix = conf.bundle?.windows?.wix;
  assert.ok(wix, 'bundle.windows.wix must be configured');
  assert.equal(wix.bannerPath, 'installer/wix-banner.bmp');
  assert.equal(wix.dialogImagePath, 'installer/wix-dialog.bmp');

  const banner = inspectBmp24(resolve(TAURI_DIR, wix.bannerPath));
  assert.deepEqual(banner, { width: 493, height: 58, bpp: 24, compression: 0 });

  const dialog = inspectBmp24(resolve(TAURI_DIR, wix.dialogImagePath));
  assert.deepEqual(dialog, { width: 493, height: 312, bpp: 24, compression: 0 });
});

test('macOS DMG installer configures branded background and drop layout', () => {
  const dmg = conf.bundle?.macOS?.dmg;
  assert.ok(dmg, 'bundle.macOS.dmg must be configured');
  assert.equal(dmg.background, 'installer/dmg-background.png');
  assert.deepEqual(dmg.windowSize, { width: 660, height: 400 });
  assert.deepEqual(dmg.appPosition, { x: 180, y: 210 });
  assert.deepEqual(dmg.applicationFolderPosition, { x: 480, y: 210 });

  const png = inspectPng(resolve(TAURI_DIR, dmg.background));
  assert.deepEqual(png, { width: 660, height: 400 });
});
