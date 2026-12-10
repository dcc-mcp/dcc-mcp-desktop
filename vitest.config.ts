import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const projectDir = dirname(fileURLToPath(import.meta.url));

// The repository's own suite runs on `node --test` (see package.json). This
// config keeps vitest scoped to the TypeScript unit tests so the two runners
// never pick up each other's files.
export default defineConfig({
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
    ],
  },
  test: {
    include: ['src/**/*.test.ts', 'packages/**/*.test.ts'],
    environment: 'node',
  },
});
