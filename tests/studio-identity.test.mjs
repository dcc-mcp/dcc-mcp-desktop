import assert from 'node:assert/strict';
import { readFileSync as read } from 'node:fs';
import { test } from 'node:test';
import { build } from 'esbuild';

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
