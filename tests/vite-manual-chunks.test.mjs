import assert from 'node:assert/strict';
import test from 'node:test';
import { extractNodeModulePackage, resolveManualChunk } from '../scripts/build/viteManualChunks.mjs';

test('extractNodeModulePackage handles POSIX, Windows, scoped, and nested node_modules paths', () => {
  assert.equal(extractNodeModulePackage('C:\\repo\\node_modules\\three\\build\\three.module.js'), 'three');
  assert.equal(
    extractNodeModulePackage('/workspace/node_modules/@lobehub/ui/es/Button/index.js'),
    '@lobehub/ui',
  );
  assert.equal(
    extractNodeModulePackage('/workspace/node_modules/foo/node_modules/lucide-react/dist/esm/index.js'),
    'lucide-react',
  );
  assert.equal(extractNodeModulePackage('/workspace/src/components/UniversalAssetViewport.tsx'), null);
  assert.equal(extractNodeModulePackage(''), null);
});

test('resolveManualChunk routes heavy vendor groups into stable split chunks and keeps app code natural', () => {
  assert.equal(
    resolveManualChunk('C:\\repo\\node_modules\\three\\build\\three.module.js'),
    'vendor-three-core',
  );
  assert.equal(
    resolveManualChunk('C:\\repo\\node_modules\\three\\examples\\jsm\\controls\\OrbitControls.js'),
    'vendor-three-core',
  );
  assert.equal(
    resolveManualChunk('C:\\repo\\node_modules\\three\\examples\\jsm\\loaders\\GLTFLoader.js'),
    undefined,
  );
  assert.equal(resolveManualChunk('/app/node_modules/react-dom/client.js'), 'vendor-react');
  assert.equal(resolveManualChunk('/app/node_modules/zustand/esm/index.mjs'), 'vendor-react');
  assert.equal(resolveManualChunk('/app/node_modules/i18next/dist/esm/i18next.js'), 'vendor-i18n');
  assert.equal(resolveManualChunk('/app/node_modules/motion/dist/es/index.mjs'), 'vendor-motion');
  assert.equal(resolveManualChunk('/app/node_modules/lucide-react/dist/esm/icons/box.js'), 'vendor-icons');
  assert.equal(resolveManualChunk('/app/node_modules/react-markdown/index.js'), 'vendor-markdown');
  assert.equal(resolveManualChunk('/app/node_modules/shiki/dist/index.mjs'), 'vendor-markdown');
  assert.equal(resolveManualChunk('/app/node_modules/@lobehub/ui/es/index.js'), 'vendor-ui-kit');
  assert.equal(resolveManualChunk('/app/node_modules/antd/es/button/index.js'), 'vendor-ui-kit');
  assert.equal(resolveManualChunk('/app/src/windows/main/MainWorkbench.tsx'), undefined);
});
