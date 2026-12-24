import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { root } from './sandbox.mjs';

export const languages = ['en-US', 'zh-CN', 'ja-JP'];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// Release preparation identifies its committed inputs. Only this disposable source fixture
// receives a test commit: never commit, modify, tag, stage or upload the real checkout.
export async function generateManifests(evidence) {
  const base = await mkdtemp(join(evidence || tmpdir(), 'notes-author-fixture-'));
  const payloads = {}, receipts = {};
  try {
    for (const [edition, version, source] of [
      ['maintained', '0.1.3', root], ['gfm', '0.1.4', resolve(root,'tests/update-notes-browser/author-fixture')],
    ]) {
      const cwd = join(base, edition), noteDir = join(cwd,'release-notes',version);
      await mkdir(noteDir,{recursive:true});
      await writeFile(join(cwd,'package.json'), JSON.stringify({name:'desktop-notes-test',version})+'\n');
      await writeFile(join(cwd,'CHANGELOG.md'),`# Changelog\n\n## [${version}]\n\n- Synthetic technical detail.\n`);
      const authored={};
      for(const lang of languages){
        const path=`release-notes/${version}/${lang}.md`, file=resolve(source,path);
        await copyFile(file,join(noteDir,`${lang}.md`)); const text=await readFile(file,'utf8');
        authored[lang]={path:edition==='gfm'?`tests/update-notes-browser/author-fixture/${path}`:path,rawSha256:sha(text),normalized:text.replace(/\r\n/g,'\n').trim()};
      }
      const exec=(cmd,args)=>execFileSync(cmd,args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
      exec('git',['init','--quiet']);
      exec('git',['-c','core.autocrlf=false','add','--','package.json','CHANGELOG.md','release-notes']);
      exec('git',['-c','user.name=Updater Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','--quiet','-m','Fixture release notes']);
      const fixtureRevision=exec('git',['rev-parse','HEAD']);
      const assets=join(base,edition+'-assets');await mkdir(assets);
      // Inert text placeholders satisfying the publication CLI's filename contract. Never executable or served.
      const name='Fixture-x86_64.AppImage';await writeFile(join(assets,name),'Not an installer.\n');await writeFile(join(assets,name+'.sig'),'not-a-cryptographic-signature\n');
      const tool=n=>resolve(root,'scripts/ci',n+'.mjs');const tag='v'+version, prepared=join(assets,'prepared.json'), manifest=join(assets,'latest.json');
      exec(process.execPath,[tool('prepared-release-notes'),'prepare','stable',tag,prepared]);
      exec(process.execPath,[tool('create-updater-manifest'),assets,tag,'example/fixture','--allow-partial','--prepared',prepared]);
      exec(process.execPath,[tool('prepared-release-notes'),'verify','stable',tag,prepared,manifest,'example/fixture']);
      const bytes=await readFile(manifest), manifestText=bytes.toString('utf8'), parsed=JSON.parse(manifestText);
      assert.equal(parsed.version,version);assert.deepEqual(parsed.notes_i18n,Object.fromEntries(languages.map(k=>[k,authored[k].normalized])));assert.equal(parsed.notes,authored['en-US'].normalized);
      // This transport payload is derived ONLY from output JSON bytes, not parallel imports of the notes.
      payloads[edition]={manifestText,sha256:sha(bytes)};
      receipts[edition]={version,fixtureRevision,manifestSha256:sha(bytes),preparedSha256:sha(await readFile(prepared)),
        stages:['prepare stable','create-updater-manifest --prepared --allow-partial','verify stable'],
        sources:Object.fromEntries(languages.map(k=>[k,{path:authored[k].path,rawSha256:authored[k].rawSha256,normalizedSha256:sha(authored[k].normalized)}]))};
      if(evidence){await copyFile(manifest,join(evidence,`${edition}-latest.json`));await copyFile(prepared,join(evidence,`${edition}-prepared.json`));}
    }
    return {payloads,receipts};
  } finally { await rm(base,{recursive:true,force:true}); }
}
