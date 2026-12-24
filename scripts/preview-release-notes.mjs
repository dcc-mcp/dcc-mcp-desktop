// Generate a static local proof using the same resolved payload and renderer as Desktop.
import { readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { releaseVersion, resolveReleaseNotes } from './ci/release-notes.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const usage = 'Usage: node scripts/preview-release-notes.mjs <version> --output <new-file.html>\nUse an existing output directory outside release-notes/. Existing files are never overwritten.';

async function loadPreview() {
  // Compile trusted JSX and both local stylesheets in memory. Keep package imports native
  // so SSR and the component use one React. No Markdown is ever compiled or imported.
  const { outputFiles } = await build({
    absWorkingDir: repo, entryPoints: ['scripts/release-preview/Document.jsx'],
    bundle: true, write: false, outdir: 'out', format: 'esm', platform: 'node', jsx: 'automatic', minify: true,
    plugins: [{ name: 'installed-renderer-packages', setup(builder) {
      builder.onResolve({ filter: /^(react(?:\/jsx-runtime)?|react-dom\/server|react-markdown|remark-gfm)$/ },
        ({ path: name }) => ({ path: import.meta.resolve(name), external: true }));
    } }],
  });
  const module = outputFiles.find((file) => file.path.endsWith('.js'));
  const css = outputFiles.find((file) => file.path.endsWith('.css')).text;
  const { renderDocument } = await import(`data:text/javascript;base64,${Buffer.from(module.contents).toString('base64')}`);
  // Show every app language, including those that do not yet have an authored note.
  const localeDir = path.join(repo, 'src/locales');
  const names = (await readdir(localeDir)).filter((name) => name.endsWith('.json')).sort();
  const catalogs = await Promise.all(names.map(async (name) => {
    const { _meta, desktopUpdate } = JSON.parse(await readFile(path.join(localeDir, name), 'utf8'));
    return { locale: path.basename(name, '.json'), name: _meta.nativeName, copy: desktopUpdate };
  }));
  return (version, manifest) => renderDocument({ version, manifest, catalogs, css });
}

async function newHtmlPath(output, root) {
  if (!output || !/\.html$/i.test(path.basename(output)) || path.basename(output).includes(':')) {
    throw new Error('Choose a new .html output file.');
  }
  // Canonicalize the parent, not the as-yet nonexistent file. This also protects
  // against an alias/junction pointing back into the input tree on Windows.
  const parent = await realpath(path.dirname(path.resolve(output)));
  const sources = path.join(await realpath(root), 'release-notes');
  const target = path.join(parent, path.basename(output));
  const relative = path.relative(sources, target);
  if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
    throw new Error('Preview output must be outside the release-notes source directory.');
  }
  return target;
}

let renderer;
export async function writePreview(tag, output, { root = repo } = {}) {
  const version = releaseVersion(tag);
  const target = await newHtmlPath(output, root);
  const manifest = await resolveReleaseNotes(tag, { root });
  renderer ??= loadPreview();
  const html = (await renderer)(version, manifest);
  try {
    // Atomic create; existing files, hard links, and dangling symlinks are not replaced.
    await writeFile(target, html, { flag: 'wx', encoding: 'utf8' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`Output already exists; choose a new .html file: ${target}`);
  }
  return target;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 1 && ['-h', '--help'].includes(args[0])) console.log(usage);
    else {
      if (args.length !== 3 || args[1] !== '--output') throw new Error(usage);
      const target = await writePreview(args[0], args[2]);
      console.log(`Open this local file in your browser:\n${pathToFileURL(target).href}`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
