import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

export const fixtureOrigin = 'https://personal-workbench.invalid';
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html',
  '.webm': 'video/webm', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg':'image/jpeg', '.woff2': 'font/woff2' };

// Deliberately no dev/preview server, proxy, host RPC, or TCP listener. Only immutable
// Rollup outputs and the enumerated fixture/static files can ever reach a browser.
export async function buildFixture() {
  const result = await build({ root, configFile: false, publicDir: false, logLevel: 'error',
    esbuild: { jsx: 'automatic' }, build: { write: false, minify: false, reportCompressedSize: false,
      rollupOptions: { input: resolve(here, 'fixture.tsx') } } });
  const files = new Map();
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(r => r.output);
  for (const out of outputs) files.set(`/${out.fileName}`, out.type === 'chunk' ? out.code : out.source);
  const entry = outputs.find(out => out.type === 'chunk' && out.isEntry);
  assert.ok(entry);
  const styles = [...entry.viteMetadata.importedCss].map(name => `<link rel="stylesheet" href="/${name}">`).join('');
  assert.ok(styles, 'The production stylesheet must be present');
  files.set('/', `<!doctype html><html lang="en-US"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Workbench browser fixture</title>${styles}<body><div id="root"></div><script type="module" src="/${entry.fileName}"></script></body></html>`);
  for (const name of ['sample.svg', 'sample.webm', 'report.html']) {
    files.set(`/fixtures/${name}`, await readFile(resolve(here, 'fixtures', name)));
  }
  // Workstation logos are the application's local static assets, never remote requests.
  for (const subdir of ['dcc-logos','branding/dcc']) {
    for (const name of await readdir(resolve(root,'public',subdir))) {
      if (/\.(?:svg|png|jpg)$/i.test(name)) files.set(`/${subdir}/${name}`,await readFile(resolve(root,'public',subdir,name)));
    }
  }
  const artifact = { id:'fixture-report', version:1, head_version:1, title:'Fixture artifact report',
    comment_count:0, capabilities:{}, path:'/a/fixture-report', version_path:'/a/fixture-report/v/1/',
    url:`${fixtureOrigin}/a/fixture-report`, version_url:`${fixtureOrigin}/a/fixture-report/v/1/`,
    created_at:'2025-01-01T12:00:00Z', updated_at:'2025-01-01T12:00:00Z' };
  files.set('/api/v1/artifacts',JSON.stringify({artifacts:[artifact]}));
  files.set('/api/v1/gateway/reviews',JSON.stringify({available:false,publications:[]}));
  files.set('/api/v1/artifacts/fixture-report/versions',JSON.stringify({versions:[artifact]}));
  files.set('/api/v1/artifacts/fixture-report/comments',JSON.stringify({comments:[]}));
  files.set('/a/fixture-report/v/1/',files.get('/fixtures/report.html'));
  return files;
}

// Enumerate URLs, never concatenate request URLs into filesystem paths. CSP also
// denies cross-origin connections, worker startup and third-party frames before a request occurs.
const csp = ["default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:", "media-src 'self'", "font-src 'self' data:", "frame-src 'self'",
  "connect-src 'self'", "object-src 'none'", "form-action 'none'", "base-uri 'none'"].join('; ');
export async function installFixtureRoute(context, files) {
  const unexpected = [];
  const fixtureReads = new Set();
  await context.route('**/*', async route => {
    const {origin, pathname} = new URL(route.request().url());
    if (origin !== fixtureOrigin || !files.has(pathname) || route.request().method() !== 'GET') {
      unexpected.push(`${route.request().method()} ${origin}${pathname}`);
      return route.abort('blockedbyclient');
    }
    const body = files.get(pathname);
    if (pathname.startsWith('/api/') || pathname.startsWith('/a/')) fixtureReads.add(pathname);
    return route.fulfill({ body: typeof body === 'string' ? body : Buffer.from(body),
      contentType: pathname.endsWith('/') ? 'text/html' : pathname.startsWith('/api/') ? 'application/json' : mime[extname(pathname)] || 'application/octet-stream',
      headers: { 'Content-Security-Policy': csp, 'Cache-Control': 'no-store' } });
  });
  // No SSE producer exists in this fixture. MainWorkbench owns the real graceful
  // EventSource-unavailable branch; don't open the product's gateway subscription.
  await context.addInitScript(() => { window.EventSource = undefined; });
  return {unexpected, fixtureReads};
}
