import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync as read } from 'node:fs';
import { test } from 'node:test';
import { build } from 'esbuild';
import { checkMotionManifest, portraitAssets, validatePortrait } from '../scripts/portrait-assets.mjs';

test('the pinned profile inventory is complete and matches every packaged digest', async () => {
  const pin = JSON.parse(read('src/lib/portraitAssets.json', 'utf8'));
  const { manifest, entries } = await portraitAssets('public/branding/portraits', pin.motion);
  assert.deepEqual(JSON.parse(manifest), pin);
  assert.equal(pin.motion, true);
  assert.equal(entries.size, 58);
  const source = JSON.parse(entries.get('motion/manifest.json'));
  assert.equal(Object.keys(source.actors).length, 3);
  assert.equal([...entries.keys()].filter(name => name.startsWith('motion/') && name.endsWith('.webp')).length, 30);
  assert.throws(() => checkMotionManifest({ ...source, fps: 30 }, entries, pin.sha256), /fps/);
  const wrongState = structuredClone(source);
  wrongState.actors.fold.speaking.sha256 = source.actors.classic.speaking.sha256;
  assert.throws(() => checkMotionManifest(wrongState, entries, pin.sha256), /fold\/speaking/);
  const sheet = Buffer.from(entries.get('motion/classic/idle.webp'));
  assert.throws(() => validatePortrait(sheet, 'idle', false), /Invalid transparent WebP/);
  sheet[20] = 0;
  assert.throws(() => validatePortrait(sheet, 'idle', true), /Invalid transparent WebP/);
});

test('Every selectable Studio companion is localized, packaged, and cycleable', async () => {
  const output = await build({entryPoints:['src/types/workbench.ts'],write:false,bundle:true,platform:'node',format:'esm'});
  const { VOXY_SKINS, nextVoxySkin, isVoxySkin } = await import('data:text/javascript;base64,'+Buffer.from(output.outputFiles[0].contents).toString('base64'));
  assert.equal(VOXY_SKINS.length, 10);
  let selected = 'classic';
  for (const skin of VOXY_SKINS) {
    assert.equal(selected, skin);
    assert.ok(isVoxySkin(skin));
    for (const locale of ['zh-CN', 'en-US', 'ja-JP']) {
      const {personas} = JSON.parse(read('src/locales/'+locale+'.json','utf8'));
      assert.ok(personas[skin] && personas[skin+'Desc']);
    }
    for (const pose of ['idle', 'look', 'work', 'happy', 'warn']) {
      const src = read('public/branding/voxy/'+skin+'/'+pose+'.svg','utf8');
      assert.match(src, /viewBox="0 0 128 128"/);
      assert.doesNotMatch(src, /<script|<image|\bhref=/);
    }
    selected=nextVoxySkin(skin);
  }
  assert.equal(selected, 'classic');
  assert.equal(isVoxySkin('../oops'), false);
  assert.equal(isVoxySkin(null), false);
});

function fileSetHash(files) {
  const digest = createHash('sha256');
  for (const path of [...files].sort()) {
    const data = path.endsWith('.svg') ? read(path, 'utf8').replaceAll('\r\n', '\n') : read(path);
    digest.update(path + '\0').update(data).update('\0');
  }
  return digest.digest('hex');
}

test('all three personal assistants ship distinct transparent 256px expression sets', () => {
  const files = [];
  const images = new Set();
  for (const skin of ['classic', 'fold', 'chick']) {
    for (const suffix of ['', '-thinking', '-searching', '-executing', '-waiting', '-success', '-failed', '-speaking', '-blink']) {
      const path = `public/branding/portraits/${skin}${suffix}.webp`;
      const bytes = read(path);
      assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
      assert.equal(bytes.readUInt32LE(4) + 8, bytes.length);
      assert.equal(bytes.toString('ascii', 8, 16), 'WEBPVP8X');
      assert.ok(bytes[20] & 16, 'expected alpha in ' + path);
      for (const position of [24, 27]) assert.equal(bytes.readUIntLE(position, 3) + 1, 256);
      files.push(path);
      images.add(createHash('sha256').update(bytes).digest('hex'));
    }
  }
  assert.equal(images.size, 27);
  assert.equal(fileSetHash(files), '17bebea7e000195abe7c85daf2a2fcf3f12047bd28f8c3bdbb4d493e3ff842be');
});

test('desktop and companion artwork carry the DCC Buddy product name and original mirror content', () => {
  const files = [
    'dcc-buddy-app-icon', 'dcc-buddy-mark', 'dcc-buddy-lockup-dark', 'dcc-buddy-lockup-light',
    'dcc-buddy-lockup-mono', 'dcc-buddy-desktop-mono', 'dcc-mcp-desktop-lockup-dark',
    'dcc-mcp-desktop-lockup', 'dcc-mcp-desktop-mark-transparent', 'dcc-mcp-desktop-mark',
  ].map((name) => 'public/branding/' + name + '.svg');
  for (const path of files) assert.match(read(path, 'utf8'), /<title>DCC Buddy<\/title>/);
  assert.equal(fileSetHash(files), 'be9f6c9b2c2fdd4afd368355a4c600564a5f99a9f57a0add1b46140e99e79146');
  for (const page of ['index.html', 'tray.html', 'external.html', 'public/splash.html']) {
    assert.match(read(page, 'utf8'), /<title>DCC Buddy(?: · [^<]+)?<\/title>/);
  }
  assert.equal(JSON.parse(read('src-tauri/tauri.conf.json')).productName, 'DCC Buddy');
  assert.match(read('scripts/windows/Preview Readme.txt', 'utf8'), /Launch DCC Buddy\.vbs/);
});

test('Desktop web and platform assets use the same reviewed set', () => {
  assert.deepEqual(read('public/favicon.ico'),read('src-tauri/icons/icon.ico'));
  assert.deepEqual(read('public/favicon.svg'),read('src-tauri/icons/icon.svg'));
  assert.equal(JSON.parse(read('public/manifest.webmanifest','utf8')).icons[0].src,'/favicon.svg');
  const icns = read('src-tauri/icons/icon.icns');
  assert.equal(icns.toString('ascii',0,4),'icns');
  assert.equal(icns.readUInt32BE(4),icns.length);
  for (const size of [32,128,512]) {
    const pixels = read('src-tauri/icons/'+size+'x'+size+'.png');
    assert.equal(pixels.readUInt32BE(16),size);
    assert.equal(pixels.readUInt32BE(20),size);
    assert.ok(icns.includes(pixels));
  }
});
