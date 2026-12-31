/// <reference types="vitest/config" />
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { assayDevBridgePlugin } from './scripts/assayDevBridge.mjs';
import { resolveManualChunk } from './scripts/build/viteManualChunks.mjs';

const projectDir = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react(), assayDevBridgePlugin(projectDir)],
  clearScreen: false,
  resolve: {
    alias: [
      // Exact matches only: a prefix alias would rewrite
      // `@dcc-mcp/live-call/peer` into `.../index.ts/peer`.
      { find: /^@dcc-mcp\/live-call$/, replacement: resolve(projectDir, 'packages/live-call/src/index.ts') },
      { find: /^@dcc-mcp\/live-call\/peer$/, replacement: resolve(projectDir, 'packages/live-call/src/peer.ts') },
      { find: /^@dcc-mcp\/live-call\/events$/, replacement: resolve(projectDir, 'packages/live-call/src/realtimeEvents.ts') },
      { find: /^@dcc-mcp\/live-call\/shortcuts$/, replacement: resolve(projectDir, 'packages/live-call/src/shortcuts.ts') },
      { find: /^@dcc-mcp\/live-call\/ringback$/, replacement: resolve(projectDir, 'packages/live-call/src/ringback.ts') },
      { find: /^@dcc-mcp\/live-call\/types$/, replacement: resolve(projectDir, 'packages/live-call/src/types.ts') },
      { find: /^@dcc-mcp\/agent-screen$/, replacement: resolve(projectDir, 'packages/agent-screen/src/index.ts') },
      { find: /^@dcc-mcp\/agent-screen\/types$/, replacement: resolve(projectDir, 'packages/agent-screen/src/types.ts') },
      { find: /^@dcc-mcp\/agent-screen\/protocol$/, replacement: resolve(projectDir, 'packages/agent-screen/src/protocol.ts') },
      { find: /^@dcc-mcp\/agent-screen\/replay$/, replacement: resolve(projectDir, 'packages/agent-screen/src/replay.ts') },
      { find: /^@dcc-mcp\/agent-screen\/machine$/, replacement: resolve(projectDir, 'packages/agent-screen/src/machine.ts') },
    ],
  },
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'packages/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      reportsDirectory: 'coverage',
      reporter: ['text-summary', 'json-summary'],
      include: ['src/**/*.{ts,tsx}', 'packages/live-call/src/**/*.ts'],
      exclude: [
        'src/**/*.test.{ts,tsx}',
        'src/**/*.d.ts',
        'src/vendor/**',
        'src/types/**',
        'packages/**/*.test.ts',
        'packages/**/*.d.ts',
      ],
    },
  },
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(projectDir, 'index.html'),
        tray: resolve(projectDir, 'tray.html'),
      },
      output: {
        manualChunks: resolveManualChunk,
      },
    },
  },
});
