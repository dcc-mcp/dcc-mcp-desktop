import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function importTsModule(relPath) {
  const absPath = path.resolve(rootDir, relPath);
  const built = await esbuild.build({
    entryPoints: [absPath],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  return import(dataUrl);
}

test('PlatformAdapter resolves same-origin CueMesh URL on mobile/LAN HTTP and loopback on Tauri', async () => {
  const mod = await importTsModule('src/platform/platformAdapter.ts');

  // 1. Mobile phone visiting `http://192.168.1.88:7474/?mobile=1` directly hosted by CueMesh
  globalThis.window = {
    location: {
      protocol: 'http:',
      hostname: '192.168.1.88',
      port: '7474',
      origin: 'http://192.168.1.88:7474',
      search: '?mobile=1',
    },
    innerWidth: 390,
    navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' },
    localStorage: { getItem: () => null },
  };
  assert.equal(mod.resolveCueMeshOrigin(), 'http://192.168.1.88:7474');
  assert.equal(mod.resolveLocalStudioBridgeOrigin(), null);
  assert.equal(
    mod.resolveWorkspaceStreamUrl('P:/tmp/dcc_buddy_e2e/hero.glb'),
    'http://192.168.1.88:7474/api/v1/files/stream?path=P%3A%2Ftmp%2Fdcc_buddy_e2e%2Fhero.glb',
  );
  const mobileCaps = mod.detectPlatformCapabilities(390);
  assert.equal(mobileCaps.surface, 'mobile-web');
  assert.equal(mobileCaps.isMobileWeb, true);
  assert.equal(mobileCaps.canManageNativeTrayAndPet, false);
  assert.equal(mobileCaps.canEmbedNativeChildWebview, false);

  // 2. Desktop Tauri shell (`__TAURI_INTERNALS__` present)
  globalThis.window = {
    __TAURI_INTERNALS__: {},
    location: {
      protocol: 'http:',
      hostname: 'tauri.localhost',
      port: '',
      origin: 'http://tauri.localhost',
      search: '',
    },
    innerWidth: 1440,
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    localStorage: { getItem: () => null },
  };
  assert.equal(mod.resolveCueMeshOrigin(), 'http://127.0.0.1:7474');
  const desktopCaps = mod.detectPlatformCapabilities(1440);
  assert.equal(desktopCaps.surface, 'desktop-tauri');
  assert.equal(desktopCaps.canManageNativeTrayAndPet, true);

  delete globalThis.window;
});

test('Magpie & Mobile HTTP UI modules remain zero-coupled from @tauri-apps/api', () => {
  const pureWebFiles = [
    'src/platform/platformAdapter.ts',
    'src/api/artifactsClient.ts',
    'src/components/artifacts/MagpieArtifactSurface.tsx',
    'src/components/mobile/MobileBottomNav.tsx',
    'src/windows/main/settings/MobileHttpAccessCard.tsx',
  ];
  for (const rel of pureWebFiles) {
    const src = fs.readFileSync(path.resolve(rootDir, rel), 'utf8');
    assert.ok(
      !src.includes('@tauri-apps/api'),
      `${rel} must not import @tauri-apps/api directly so CueMesh HTTP mobile bundle stays decoupled`,
    );
  }

  const manifest = JSON.parse(
    fs.readFileSync(path.resolve(rootDir, 'public/manifest.webmanifest'), 'utf8'),
  );
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.start_url.includes('mobile=1'));
});
