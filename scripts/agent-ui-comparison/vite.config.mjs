import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const comparisonDir = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: comparisonDir,
  cacheDir: resolve(comparisonDir, ".vite-cache"),
  plugins: [react()],
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 4179,
    strictPort: true,
    open: false,
  },
  build: {
    outDir: resolve(comparisonDir, ".build"),
    emptyOutDir: true,
    manifest: true,
    sourcemap: false,
  },
});
