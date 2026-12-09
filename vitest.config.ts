import { defineConfig } from 'vitest/config';

// The repository's own suite runs on `node --test` (see package.json).
// This config keeps vitest scoped to the TypeScript unit tests under src/ so the
// two runners never pick up each other's files.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
