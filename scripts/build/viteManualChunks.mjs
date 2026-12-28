/**
 * Deterministic Rollup `manualChunks` classifier for `dcc-mcp-desktop`.
 *
 * Separates heavy vendor ecosystems (`three`, `@lobehub/ui`, markdown/shiki,
 * `motion`, `i18next`, `lucide-react`, `react` runtime) out of feature bundles
 * (`MainWorkbench`, `GatewayCenterPrototype`, `UniversalAssetViewport`,
 * `UpdateReleaseModal`) so first-paint payloads stay bounded and heavy 3D/HDR
 * assets load strictly on demand.
 */

const REACT_PACKAGES = new Set(['react', 'react-dom', 'scheduler', 'zustand', 'use-sync-external-store']);
const I18N_PACKAGES = new Set(['i18next', 'react-i18next']);
const MOTION_PACKAGES = new Set(['motion', 'motion-dom', 'motion-utils', 'framer-motion']);
const ICON_PACKAGES = new Set(['lucide-react']);

const MARKDOWN_PREFIXES = [
  'react-markdown',
  'remark-',
  'rehype-',
  'unified',
  'micromark',
  'mdast-',
  'hast-',
  'unist-',
  'vfile',
  'shiki',
  '@shikijs/',
  '@lobehub/streamdown',
  'streamdown',
];

const UI_KIT_PREFIXES = [
  '@lobehub/ui',
  '@lobehub/icons',
  '@lobehub/fluent-emoji',
  'antd',
  '@ant-design/',
  'rc-',
  '@rc-component/',
  'antd-style',
  '@emotion/',
];

/**
 * Extract the npm package name (supporting scoped `@scope/pkg` and pnpm/nested `node_modules`)
 * from a Rollup module ID. Returns `null` for non-`node_modules` paths.
 */
export function extractNodeModulePackage(moduleId) {
  if (typeof moduleId !== 'string' || !moduleId) return null;
  const normalized = moduleId.replace(/\\/g, '/');
  const marker = '/node_modules/';
  const idx = normalized.lastIndexOf(marker);
  if (idx === -1) return null;
  const rest = normalized.slice(idx + marker.length);
  if (!rest) return null;
  const parts = rest.split('/');
  if (parts[0].startsWith('@') && parts.length >= 2) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0] || null;
}

/**
 * Map a Rollup module ID to a stable vendor chunk name, or `undefined` to let
 * Rollup keep app source and lazy dynamic chunks in their natural entry/async chunks.
 */
export function resolveManualChunk(moduleId) {
  const pkg = extractNodeModulePackage(moduleId);
  if (!pkg) return undefined;

  if (pkg === 'three') {
    const normalized = moduleId.replace(/\\/g, '/');
    if (normalized.includes('/node_modules/three/examples/jsm/loaders/')) {
      return undefined;
    }
    return 'vendor-three-core';
  }
  if (REACT_PACKAGES.has(pkg)) return 'vendor-react';
  if (I18N_PACKAGES.has(pkg)) return 'vendor-i18n';
  if (MOTION_PACKAGES.has(pkg)) return 'vendor-motion';
  if (ICON_PACKAGES.has(pkg)) return 'vendor-icons';
  if (MARKDOWN_PREFIXES.some((prefix) => pkg === prefix || pkg.startsWith(prefix))) {
    return 'vendor-markdown';
  }
  if (UI_KIT_PREFIXES.some((prefix) => pkg === prefix || pkg.startsWith(prefix))) {
    return 'vendor-ui-kit';
  }
  return undefined;
}
