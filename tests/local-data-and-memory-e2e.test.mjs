import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);

async function loadTsModule(entryPoint) {
  const result = await build({
    entryPoints: [entryPoint],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'externalize-node-modules',
        setup(builder) {
          // Vite's import.meta.glob is unavailable in Node esbuild bundles; resolve
          // the locale catalog statically so modules importing ../i18n can load.
          builder.onLoad({ filter: /src[\\/]i18n[\\/]index\.ts$/ }, () => {
            const localesDir = path.resolve('src/locales');
            const entries = readdirSync(localesDir)
              .filter((name) => name.endsWith('.json'))
              .sort()
              .map((name) => {
                const code = name.replace(/\.json$/i, '');
                const resource = JSON.parse(readFileSync(path.join(localesDir, name), 'utf8'));
                return `${JSON.stringify(code)}:${JSON.stringify(resource)}`;
              })
              .join(',');
            return {
              loader: 'js',
              contents: `
                import i18n from 'i18next';
                const resources = {${entries}};
                // Keep the child test runner's output channel free of library banners.
                i18n.init({ resources, lng: 'en-US', fallbackLng: ['en-US'], showSupportNotice: false });
                export default i18n;
                export const DEFAULT_LOCALE = 'en-US';
                export const FALLBACK_LOCALE = 'en-US';
              `,
            };
          });
          builder.onResolve({ filter: /^[^./]/ }, (args) => {
            if (args.kind === 'entry-point' || path.isAbsolute(args.path) || args.path.startsWith('@auroraview/agent-ui')) {
              return null;
            }
            return {
              path: pathToFileURL(require.resolve(args.path)).href,
              external: true,
            };
          });
        },
      },
    ],
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

/**
 * Real disk-backed local Personal Memory HTTP server implementing the CueMesh
 * `/api/v1/personal/:agentId/memory*` contract for true end-to-end verification.
 */
async function startLocalMemoryServer(workspaceDir) {
  const memoryDir = path.join(workspaceDir, 'memory');
  await fs.mkdir(memoryDir, { recursive: true });
  const corePath = path.join(workspaceDir, 'MEMORY.md');
  await fs.writeFile(corePath, '# Personal Core Memory\n- [desktop] 初始测试记忆\n', 'utf8');

  const resolveSafe = (relPath) => {
    const clean = relPath.replace(/^\/+/, '');
    const full = path.resolve(workspaceDir, clean);
    if (!full.startsWith(path.resolve(workspaceDir))) {
      throw new Error('path traversal rejected');
    }
    return full;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    const jsonBody = bodyText ? JSON.parse(bodyText) : {};

    const send = (status, payload) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    try {
      if (req.method === 'GET' && /^\/api\/v1\/personal\/[^/]+\/memory$/.test(url.pathname)) {
        const text = await fs.readFile(corePath, 'utf8');
        const topicFiles = (await fs.readdir(memoryDir)).filter((f) => f.endsWith('.md'));
        return send(200, {
          workspace_path: workspaceDir,
          memory_md: text,
          hash: sha256(text),
          gauge: {
            lines: text.split(/\r?\n/).length,
            max_lines: 200,
            bytes: Buffer.byteLength(text, 'utf8'),
            max_bytes: 24 * 1024,
          },
          topics: topicFiles.map((file) => ({ path: `memory/${file}`, name: file.replace(/\.md$/, '') })),
          episodes: [],
        });
      }

      if (req.method === 'GET' && /^\/api\/v1\/personal\/[^/]+\/memory\/file$/.test(url.pathname)) {
        const rel = url.searchParams.get('path') || 'MEMORY.md';
        const full = resolveSafe(rel);
        const text = await fs.readFile(full, 'utf8');
        return send(200, {
          path: rel,
          text,
          hash: sha256(text),
          bytes: Buffer.byteLength(text, 'utf8'),
        });
      }

      if (req.method === 'PUT' && /^\/api\/v1\/personal\/[^/]+\/memory\/file$/.test(url.pathname)) {
        const rel = jsonBody.path;
        const full = resolveSafe(rel);
        await fs.mkdir(path.dirname(full), { recursive: true });
        if (jsonBody.expected_hash) {
          const existing = await fs.readFile(full, 'utf8').catch(() => '');
          if (sha256(existing) !== jsonBody.expected_hash) {
            return send(409, { error: 'hash mismatch' });
          }
        }
        await fs.writeFile(full, jsonBody.text, 'utf8');
        return send(200, {
          ok: true,
          path: rel,
          hash: sha256(jsonBody.text),
          gauge: {
            lines: jsonBody.text.split(/\r?\n/).length,
            max_lines: 200,
            bytes: Buffer.byteLength(jsonBody.text, 'utf8'),
            max_bytes: 24 * 1024,
          },
        });
      }

      if (req.method === 'POST' && /^\/api\/v1\/personal\/[^/]+\/memory\/update$/.test(url.pathname)) {
        const current = await fs.readFile(corePath, 'utf8');
        const next = `${current.trimEnd()}\n- [${jsonBody.source || 'desktop'}] ${jsonBody.content}\n`;
        await fs.writeFile(corePath, next, 'utf8');
        return send(200, { ok: true, hash: sha256(next) });
      }

      if (req.method === 'GET' && /^\/api\/v1\/personal\/[^/]+\/memory\/recall$/.test(url.pathname)) {
        const q = (url.searchParams.get('q') || '').trim().toLowerCase();
        const files = [corePath, ...(await fs.readdir(memoryDir)).map((f) => path.join(memoryDir, f))];
        const hits = [];
        for (const file of files) {
          const text = await fs.readFile(file, 'utf8');
          for (const line of text.split(/\r?\n/)) {
            if (q && line.toLowerCase().includes(q)) {
              hits.push(line.trim());
            }
          }
        }
        return send(200, { query: q, hits });
      }

      if (req.method === 'DELETE' && /^\/api\/v1\/personal\/[^/]+\/memory\/file$/.test(url.pathname)) {
        const rel = url.searchParams.get('path') || '';
        const full = resolveSafe(rel);
        await fs.unlink(full);
        return send(200, { ok: true });
      }

      return send(404, { error: `not found: ${req.method} ${url.pathname}` });
    } catch (error) {
      return send(500, { error: error instanceof Error ? error.message : String(error) });
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('@auroraview/agent-ui resolveAgentHostSurface never defaults to maya', async () => {
  const hostContractBuild = await build({
    stdin: {
      contents: `export { resolveAgentHostSurface, AGENT_HOST_CONTRACT_SCHEMA } from '@auroraview/agent-ui';`,
      resolveDir: process.cwd(),
      loader: 'js',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    logLevel: 'silent',
  });
  const { resolveAgentHostSurface, AGENT_HOST_CONTRACT_SCHEMA } = await import(
    `data:text/javascript;base64,${Buffer.from(hostContractBuild.outputFiles[0].text).toString('base64')}`,
  );
  const { normalizeDccKey } = await loadTsModule('src/config/dccCatalog.ts');

  const desktop = resolveAgentHostSurface('', normalizeDccKey);
  assert.equal(desktop.schema, AGENT_HOST_CONTRACT_SCHEMA);
  assert.equal(desktop.kind, 'desktop');
  assert.equal(desktop.isEmbeddedDcc, false);
  assert.equal(desktop.dccApp, null);

  const genericAurora = resolveAgentHostSurface('?surface=auroraview', normalizeDccKey);
  assert.equal(genericAurora.kind, 'dcc-dock');
  assert.equal(genericAurora.isEmbeddedDcc, true);
  assert.equal(genericAurora.dccApp, null);

  const c4dDock = resolveAgentHostSurface('?surface=auroraview&dcc=cinema4d&instanceId=c4d-01', normalizeDccKey);
  assert.equal(c4dDock.dccApp, 'c4d');
  assert.equal(c4dDock.instanceId, 'c4d-01');
  assert.equal(c4dDock.isEmbeddedDcc, true);
});

test('end-to-end local personal memory lifecycle: read, optimistic write, remember, CJK recall, and delete', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dcc-mcp-memory-e2e-'));
  const server = await startLocalMemoryServer(tmpDir);
  try {
    const { CueMeshClient } = await loadTsModule('src/api/cuemeshClient.ts');
    const client = new CueMeshClient(server.baseUrl);

    // 1. Overview & initial read
    const overview = await client.getPersonalMemory('voxy-lead');
    assert.equal(overview.workspace_path, tmpDir);
    assert.match(overview.memory_md, /初始测试记忆/);

    // 2. Remember a cross-DCC fact and verify persistence on disk
    await client.updatePersonalMemory({
      agentId: 'voxy-lead',
      action: 'remember',
      content: '项目默认单位为厘米，导出 FBX 使用 Y-Up',
      source: 'houdini',
    });
    const diskCore = await fs.readFile(path.join(tmpDir, 'MEMORY.md'), 'utf8');
    assert.match(diskCore, /\[houdini\] 项目默认单位为厘米/);

    // 3. Create a typed topic file and verify optimistic-hash protection
    const topicPath = 'memory/fbx-pipeline.md';
    const writeRes = await client.writePersonalMemoryFile({
      agentId: 'voxy-lead',
      path: topicPath,
      content: '---\nname: fbx-pipeline\n---\nFBX export requires smoothed normals.\n',
    });
    assert.equal(writeRes.ok, true);

    const readBack = await client.readPersonalMemoryFile(topicPath, 'voxy-lead');
    assert.match(readBack.content, /smoothed normals/);
    assert.equal(readBack.hash, writeRes.hash);

    // Stale hash must be rejected with HTTP 409
    await assert.rejects(
      () =>
        client.writePersonalMemoryFile({
          agentId: 'voxy-lead',
          path: topicPath,
          content: 'stale write',
          expectedHash: 'deadbeef00000000',
        }),
      /409/,
    );

    // 4. Full-text CJK & English recall across MEMORY.md + topic files
    const cjkRecall = await client.recallPersonalMemory('厘米', 'voxy-lead');
    assert.ok(cjkRecall.results.some((line) => line.includes('厘米')));

    const enRecall = await client.recallPersonalMemory('smoothed normals', 'voxy-lead');
    assert.ok(enRecall.results.some((line) => line.includes('smoothed normals')));

    // 5. Delete topic file and confirm removal on disk
    await client.deletePersonalMemoryFile(topicPath, 'voxy-lead');
    await assert.rejects(() => fs.stat(path.join(tmpDir, topicPath)));
  } finally {
    await server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('local ~/.dcc-mcp profile and live registry files remain readable when present on disk', async () => {
  const dccMcpRoot = path.join(os.homedir(), '.dcc-mcp');
  const profilesPath = path.join(dccMcpRoot, 'gateway-profiles.json');
  try {
    const raw = await fs.readFile(profilesPath, 'utf8');
    const parsed = JSON.parse(raw);
    assert.equal(typeof parsed, 'object');
    assert.ok(parsed !== null);
  } catch (error) {
    if (error && error.code === 'ENOENT') return;
    throw error;
  }
});
