import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const origin = 'https://update-notes.invalid';

// No dev server, production config proxies, filesystem URL mapping or network fallback.
export async function bundleFixture() {
  const result = await build({ root, configFile: false, publicDir: false, logLevel: 'error',
    esbuild: { jsx: 'automatic' }, build: { write: false, minify: false,
      rollupOptions: { input: resolve(root, 'tests/update-notes-browser/fixture.tsx') } } });
  const files = new Map();
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(x => x.output);
  const entry = outputs.find(x => x.type === 'chunk' && x.isEntry);
  assert.ok(entry);
  for (const x of outputs) files.set(`/${x.fileName}`, x.type === 'chunk' ? x.code : x.source);
  const css = [...entry.viteMetadata.importedCss].map(x => `<link rel="stylesheet" href="/${x}">`).join('');
  assert.ok(css, 'Real product theme required');
  files.set('/', `<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Updater UI fixture</title>${css}<body><div id="root"></div><script type="module" src="/${entry.fileName}"></script></body></html>`);
  return files;
}
export async function installRoutes(context, files) {
  const denied = [];
  const policy = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  await context.route('**/*', async route => {
    const req = route.request(); const url = new URL(req.url());
    if (req.method() !== 'GET' || url.origin !== origin || !files.has(url.pathname)) {
      denied.push({ method: req.method(), url: `${url.origin}${url.pathname}` });
      return route.abort('blockedbyclient');
    }
    const body = files.get(url.pathname);
    return route.fulfill({ body: typeof body === 'string' ? body : Buffer.from(body),
      contentType: url.pathname === '/' ? 'text/html' : url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript',
      headers: { 'Content-Security-Policy': policy, 'Cache-Control': 'no-store' } });
  });
  return denied;
}
