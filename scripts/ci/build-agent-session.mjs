// Produce a relocatable Node entry point. No application settings, runtime
// credentials, native helpers or web assets belong in this package.
import { build } from 'vite';
import { isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, resolve } from 'node:path';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const root = fileURLToPath(new URL('../../', import.meta.url));
const name = 'dcc-buddy-agent.mjs';

async function notices(moduleIds) {
  const packages = new Set();
  for (const id of moduleIds) {
    const parts = id.replace(/^\0/, '').replaceAll('\\', '/').split('/');
    const offset = parts.lastIndexOf('node_modules') + 1;
    if (!offset) continue;
    const end = offset + (parts[offset].startsWith('@') ? 2 : 1);
    const folder = resolve(parts.slice(0, end).join('/'));
    if (relative(root, folder).replaceAll('\\', '/').startsWith('node_modules/')) packages.add(folder);
  }
  const entries = [await readFile(join(root, 'LICENSE'), 'utf8')];
  for (const folder of [...packages].sort()) {
    const meta = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'));
    const files = (await readdir(folder, { withFileTypes: true })).filter(file =>
      file.isFile() && /^(?:LICENSE|COPYING|NOTICE)(?:[-.].+)?$/i.test(file.name));
    const contents = await Promise.all(files.map(file => readFile(join(folder, file.name), 'utf8')));
    entries.push([meta.name + ' ' + meta.version, meta.license, ...contents].filter(Boolean).join('\n'));
  }
  return entries.join('\n\n----\n\n');
}

export async function buildAgentSession(out) {
  const destination = resolve(out);
  const entry = join(destination, name);
  const result = await build({
    root, configFile: false, envFile: false, publicDir: false, logLevel: 'error',
    ssr: { noExternal: true },
    build: {
      ssr: join(root, 'scripts/agent-session.ts'), target: 'node22', write: false, minify: 'esbuild',
      rollupOptions: { output: {
        format: 'es', entryFileNames: name, inlineDynamicImports: true,
        banner: '#!/usr/bin/env node\nconsole.info = console.error;',
      } },
    },
  });
  const [chunk] = result.output;
  if (result.output.length !== 1 || chunk.type !== 'chunk' || chunk.fileName !== name ||
      chunk.dynamicImports.length || chunk.imports.some(id => !isBuiltin(id))) {
    throw new Error('Agent command contains unexpected runtime dependencies');
  }
  const files = new Map([
    ['DCC-Buddy-agent-NOTICES.txt', await notices(Object.keys(chunk.modules))],
    ['DCC-Buddy-agent.md', await readFile(join(root, 'docs/agent-session-contract.md'), 'utf8')],
    [name, chunk.code],
  ]);
  await mkdir(destination, { recursive: true });
  if ((await readdir(destination)).some(file => !files.has(file))) {
    throw new Error('Choose an empty directory for the agent package.');
  }
  for (const [file, contents] of files) {
    const target = join(destination, file);
    const temporary = join(dirname(target), '.' + randomUUID() + '.tmp');
    await writeFile(temporary, contents, { flag: 'wx', mode: file === name ? 0o755 : 0o644 });
    try {
      await rename(temporary, target);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
  }
  return entry;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(await buildAgentSession(process.argv[2] || 'dist-agent-session'));
}
