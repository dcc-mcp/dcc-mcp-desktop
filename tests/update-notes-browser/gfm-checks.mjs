import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { languages } from './generated-manifests.mjs';

const plain = text => text.replace(/`|\*\*/g,'').trim();
const lineCells = line => line.split('|').slice(1,-1).map(plain);
const localViewportMeasurements = el => {
  const rect=el.getBoundingClientRect(); const style=getComputedStyle(el);
  return {left:rect.left,right:rect.right,width:rect.width,viewport:innerWidth,scrollWidth:el.scrollWidth,clientWidth:el.clientWidth,overflowX:style.overflowX,tabIndex:el.tabIndex};
};

export async function verifyGeneratedEdition({edition, page, ui, item, payload, receipt, evidence, language, toggle, checkResult, notesMatch}) {
  const p=page, width=item.viewport.width, data=JSON.parse(payload.manifestText);
  await ui.open.click(); await checkResult(ui,data.version);
  item.consumedSha256=await p.evaluate(()=>window.__consumedManifestHash);
  assert.equal(item.consumedSha256,receipt.manifestSha256,'Browser consumed the exact verified manifest bytes');
  await toggle(ui.banner,true);item.locales=[];
  for(const code of languages){
    await language(p,ui,code);
    const lines=data.notes_i18n[code].split('\n').filter(Boolean);
    const heading=lines.find(l=>/^#{1,6} /.test(l)).replace(/^#{1,6} /,'');
    const first=plain(lines.find(l=>!/^#/.test(l)));
    const matrix=lines.filter(l=>l.startsWith('|')&&!/^\|[ -:|]+$/.test(l)).map(lineCells);
    const localeResult={code,heading,expectedTable:matrix,surfaces:{}};
    for(const [key,surface] of [['banner',ui.banner],['settings',ui.card]]){
      const body=await notesMatch(surface,first,code);const doc=body.locator('.release-notes-markdown');await doc.waitFor();
      assert.equal(await surface.getByTestId('release-notes-fallback').count(),0);
      assert.equal(await doc.getByRole('heading',{name:heading,exact:true}).count(),1);
      const table=doc.getByRole('table'); await table.waitFor();
      const rows=await table.getByRole('row').evaluateAll(rs=>rs.map(r=>[...r.cells].map(c=>c.innerText.trim())));
      assert.deepEqual(rows,matrix);
      const wrapper=doc.locator('.release-notes-table-wrap');const metrics=await wrapper.evaluate(localViewportMeasurements);
      assert.ok(metrics.left >= -1 && metrics.right <= width+1,`Table escaped ${width}px viewport: ${JSON.stringify(metrics)}`);
      assert.ok(metrics.clientWidth>80);assert.ok(['auto','scroll'].includes(metrics.overflowX));assert.equal(metrics.tabIndex,0);
      assert.equal(await doc.locator('thead th').count(),matrix[0].length);assert.equal(await doc.locator('tbody tr').count(),matrix.length-1);
      const layout=await p.evaluate(()=>({width:innerWidth,pageWidth:document.documentElement.scrollWidth}));
      assert.ok(layout.pageWidth<=layout.width+1,`Unexpected page-level horizontal overflow: ${JSON.stringify(layout)}`);
      const facts={table:metrics,layout};
      if(edition==='gfm'){
        assert.equal(await doc.locator('ol > li ul > li').count(),2,'Nested unordered list inside ordered steps');
        assert.equal((await doc.locator('blockquote').innerText()).trim(),lines.find(l=>l.startsWith('> ')).slice(2));
        assert.equal((await doc.locator('pre code').textContent()).trim(),'release = "preview"\nmode = "read-only"');
        assert.equal(await doc.locator('del').count(),1);
        const markers=await doc.locator('li [role="img"]').evaluateAll(els=>els.map(el=>({label:el.getAttribute('aria-label'),tabIndex:el.tabIndex})));
        assert.equal(markers.length,2,'Two static GFM task indicators');assert.notEqual(markers[0].label,markers[1].label);
        assert.ok(markers.every(x=>x.label&&x.tabIndex<0),'Indicators named but not interactive');facts.taskMarkers=markers;
        const labelList=[...lines.at(-1).matchAll(/!?\[([^\]]+)\]\(https:[^)]+\)/g)].map(m=>m[1]);assert.equal(labelList.length,2);
        const display=await doc.innerText();for(const label of labelList)assert.ok(display.includes(label));
        assert.doesNotMatch(display,/notes-example\.invalid/);facts.inertLabels=labelList;
      }else{assert.ok((await doc.innerText()).includes('dcc-cua'));assert.equal(await doc.locator('strong').filter({hasText:'CueMesh'}).count(),1);}
      await wrapper.focus();assert.equal(await wrapper.evaluate(el=>el===document.activeElement),true);
      if(metrics.scrollWidth>metrics.clientWidth+4){await wrapper.press('ArrowRight'); await p.waitForFunction(el=>el.scrollLeft>0,await wrapper.elementHandle());facts.horizontalKeyboardScroll=true;}
      else facts.horizontalKeyboardScroll='not needed';
      await wrapper.evaluate(el=>el.scrollTo(0,0));
      await body.evaluate(el=>el.scrollTo(0,0)); // Leave table origins visible after testing keyboard scroll.
      localeResult.surfaces[key]=facts;
    }
    const count=(await ui.commands()).length;assert.equal(count,1);localeResult.manualCheckCount=count;
    if(evidence){
      await ui.language.focus();
      const name=`${edition}-${data.version}-${code}-${width}.png`;await p.screenshot({path:resolve(evidence,name),fullPage:true,animations:'disabled'});localeResult.screenshot=name;
      // Keep real max-height behavior: capture a second scroll position rather than expanding the actual UI via CSS.
      if(edition==='gfm' && code==='en-US'){
        for(const box of [ui.banner,ui.card]) await box.getByTestId('release-notes-body').evaluate(el=>el.scrollTo(0,el.scrollHeight));
        const detail=`${edition}-${data.version}-${code}-${width}-details.png`;await p.screenshot({path:resolve(evidence,detail),fullPage:true,animations:'disabled'});localeResult.detailsScreenshot=detail;
      }
    }
    item.locales.push(localeResult);
  }
  item.checks.push('prepare stable → generate manifest → independently verify → exact browser SHA-256 → DTO → both real UI surfaces; no native or network transport.');
}
