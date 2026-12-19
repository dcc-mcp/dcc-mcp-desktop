// Only an explicit refresh reads a local Artwork checkout. Builds consume the pin.
import { deepStrictEqual } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pin = resolve(root, 'src/lib/portraitAssets.json');
const version = '0.2.0-rc.1';
const profiles = ['classic', 'fold', 'chick'];
const poses = ['idle', 'thinking', 'searching', 'executing', 'waiting', 'speaking', 'success', 'failed'];
const stills = profiles.flatMap(id => [...poses, 'blink'].map(pose =>
  id + (pose === 'idle' ? '' : '-' + pose) + '.webp'));
const sheets = profiles.flatMap(id => [...poses, 'mcp', 'cua'].map(state => 'motion/' + id + '/' + state + '.webp'));

export function validatePortrait(bytes, name, motion) {
  const bad = () => { throw new Error('Invalid transparent WebP: ' + name); };
  if (bytes.length < 30 || bytes.toString('ascii', 0, 4) !== 'RIFF' ||
      bytes.readUInt32LE(4) + 8 !== bytes.length || bytes.toString('ascii', 8, 12) !== 'WEBP') bad();
  const format = bytes.toString('ascii', 12, 16);
  let width, height;
  if (format === 'VP8X' && (bytes[20] & 0x12) === 0x10) {
    width = bytes.readUIntLE(24, 3) + 1;
    height = bytes.readUIntLE(27, 3) + 1;
  } else if (format === 'VP8L' && bytes[20] === 0x2f && (bytes[24] & 0xf0) === 0x10) {
    const packed = bytes.readUInt32LE(21);
    width = (packed & 0x3fff) + 1;
    height = ((packed >>> 14) & 0x3fff) + 1;
  }
  if (width !== (motion ? 1536 : 256) || height !== (motion ? 1280 : 256)) bad();
}

export function checkMotionManifest(source, entries, sha256) {
  const { actors } = source;
  const expected = {
    product: 'DCC Buddy', parent: version, format: 'webp', cell: 128, columns: 12, rows: 10,
    frames: 120, fps: 60, durationMs: 2000, layout: 'row-major',
    oneShot: ['success', 'failed'], dispatch: ['mcp', 'cua'],
  };
  for (const [field, value] of Object.entries(expected)) {
    deepStrictEqual(source[field], value, 'Unexpected motion manifest field: ' + field);
  }
  deepStrictEqual(Object.keys(actors).sort(), [...profiles].sort());
  for (const id of profiles) {
    deepStrictEqual(Object.keys(actors[id]).sort(), [...poses, ...source.dispatch].sort());
    for (const [state, data] of Object.entries(actors[id])) {
      const path = 'motion/' + id + '/' + state + '.webp';
      if (data.unique !== source.frames || data.bytes !== entries.get(path).length || data.sha256 !== sha256[path]) {
        throw new Error('Motion manifest mismatch: ' + path);
      }
    }
  }
}

export async function portraitAssets(directory, motion = true) {
  const entries = new Map();
  const sha256 = {};
  for (const name of motion ? [...stills, ...sheets] : stills) {
    const bytes = await readFile(resolve(directory, name));
    validatePortrait(bytes, name, name.startsWith('motion/'));
    entries.set(name, bytes);
    sha256[name] = createHash('sha256').update(bytes).digest('hex');
  }
  if (motion) {
    const name = 'motion/manifest.json';
    // Match the Studio LF source even on Windows checkouts with autocrlf.
    const bytes = Buffer.from((await readFile(resolve(directory, name), 'utf8')).replaceAll('\r\n', '\n'));
    checkMotionManifest(JSON.parse(bytes.toString('utf8')), entries, sha256);
    entries.set(name, bytes);
    sha256[name] = createHash('sha256').update(bytes).digest('hex');
  }
  return { entries, manifest: JSON.stringify({ version, motion, sha256 }, null, 2) + '\n' };
}

async function main([mode, directory, flag, ...rest]) {
  const refresh = mode === '--sync' && directory && (!flag || flag === '--motion');
  if ((!refresh && (mode !== '--check' || flag)) || rest.length) {
    throw new Error('Usage: portrait-assets.mjs --sync <artwork> [--motion] | --check [public|dist]');
  }
  const target = resolve(root, refresh ? 'public' : directory || 'public', 'branding/portraits');
  const previous = await readFile(pin, 'utf8').then(text => text.replaceAll('\r\n', '\n'));
  const motion = refresh ? flag === '--motion' : JSON.parse(previous).motion;
  if (refresh) {
    const system = JSON.parse(await readFile(resolve(directory, 'studio/system.json'), 'utf8'));
    if (system.version !== version || system.products.desktop !== 'DCC Buddy') throw new Error('Unexpected Artwork version');
    if (!motion && JSON.parse(previous).motion) throw new Error('Use --motion to preserve the full set');
    const { entries, manifest } = await portraitAssets(resolve(directory, 'studio/portraits'), motion);
    for (const [name, bytes] of entries) {
      const file = resolve(target, name);
      const existing = await readFile(file).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (existing?.equals(bytes)) continue;
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, bytes);
    }
    await writeFile(pin, manifest);
  }
  const { entries, manifest } = await portraitAssets(target, motion);
  if (manifest !== (refresh ? await readFile(pin, 'utf8') : previous)) throw new Error('Portrait digest mismatch');
  for (const file of await readdir(target, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const path = resolve(file.parentPath, file.name);
    if (![...entries.keys()].some(name => resolve(target, name) === path)) throw new Error('Unexpected portrait: ' + path);
  }
  console.log('DCC Buddy Studio ' + version + ' verified ' + entries.size + ' asset files in ' + target);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
