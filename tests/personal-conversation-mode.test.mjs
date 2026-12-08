import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

// Bundle only the production projection module. No Desktop bootstrap, provider or credentials.
const { outputFiles } = await build({ entryPoints:['src/components/chat/conversationMode.ts'], bundle:true,
  write:false, platform:'node', format:'esm', jsx:'automatic', treeShaking:true });
const { loadConversationMode, saveConversationMode, CONVERSATION_MODE_KEY, applyPublicEvents, projectReply, publicRows, publicFailure } =
  await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
function storage(value=null) {
  const data=new Map(value===null ? [] : [[CONVERSATION_MODE_KEY,value]]);
  return {data,getItem:k => data.get(k) ?? null,setItem:(k,v) => data.set(k,v)};
}
const persisted = (lang,record) => ['```'+lang,JSON.stringify(record),'```'].join('\n');
const event=(event_type,seq,data) => ({event_type,seq,data});

test('new origins are simple without materializing a default; only explicitly stored legacy preferences migrate',()=>{
  for(const absent of [undefined,null,'other']){const s=storage();assert.equal(loadConversationMode(absent,s),'simple');assert.equal(s.data.size,0);}
  for(const [old,mode] of [['minimal','simple'],['expanded','coding'],['steps_only','coding']]) {
    const s=storage();assert.equal(loadConversationMode(old,s),mode);assert.equal(s.data.get(CONVERSATION_MODE_KEY),mode);
    saveConversationMode('simple',s);assert.equal(loadConversationMode('expanded',s),'simple');assert.equal(s.data.size,1);
  }
  const broken={getItem(){throw Error('denied');},setItem(){throw Error('denied');}};
  assert.doesNotThrow(()=>saveConversationMode('coding',broken)); assert.equal(loadConversationMode(undefined,broken),'simple');
  assert.equal(loadConversationMode('expanded',storage('__proto__')),'simple');
});

test('only recognized public events with positive run correlation become displayable rows',()=>{
  const events=[event('prompt.options.accepted',0,{run_id:'r',provider:'codex',summary:'private'}),
    event('prompt.tool.started',1,{run_id:'r',kind:'execute',tool_id:'a',title:'private'}),
    event('prompt.tool.completed',2,{run_id:'r',tool_id:'a',status:'failed',detail:'private'}),
    event('prompt.thought.delta',3,{run_id:'r',delta:'private'}),event('personal.context.assembled',4,{run_id:'r',summary:'private'}),
    event('prompt.tool.started',5,{run_id:'another',tool_id:'b'}),event('prompt.tool.started',6,{tool_id:'c'}),
    event('prompt.tool.started',7,{run_id:'r',kind:'edit',tool_id:'d',result:'private'}),
    event('unknown',8,{run_id:'r',title:'private'})];
  const rows=applyPublicEvents([],events,'r');
  assert.deepEqual(rows.map(({kind,status})=>[kind,status]),[['provider','done'],['command','failed'],['diff','running']]);
  assert.doesNotMatch(JSON.stringify(rows),/private/); assert.deepEqual(applyPublicEvents([],events,undefined),[]);
  assert.deepEqual(publicRows([{key:'x',kind:'__proto__',status:'done'}]),[]);
  assert.equal(publicRows([{key:'x',kind:'provider',status:'done',provider:'private',detail:'private'}])[0].provider,undefined);
});

test('only public-safe aggregate data leaves persisted tool, diff and command envelopes',()=>{
  const content=['Reply here', persisted('auroraview-tool',{kind:'tool',status:'running',name:'private',output:'secret'}),
    persisted('auroraview-command',{kind:'command',status:'failed',command:'git private',exitCode:1,output:'secret',cwd:'private'}),
    persisted('auroraview-diff',{kind:'diff',status:'done',path:'private',patch:'--- old\n+++ new\n@@ -1 +1 @@\n-private\n+secret'})].join('\n');
  const projected=projectReply(content.replace('"status":"done"','"status":"completed"'));
  assert.equal(projected.text.trim(),'Reply here');assert.equal(projected.activity.length,3);
  assert.equal(projected.activity[1].program,'git');assert.equal(projected.activity[1].exitCode,1);
  assert.equal(projected.activity[2].added,1);assert.equal(projected.activity[2].removed,1);
  assert.doesNotMatch(JSON.stringify(projected),/secret|private/);
});

test('streaming, malformed, oversized and wrong-kind reserved envelopes never fall back to visible JSON',()=>{
  for(const value of ['```auroraview-command\nprivate', '```AURORAVIEW-ACTIVITY\nNOT JSON private\n```',
    persisted('auroraview-tool',{schema:'wrong',kind:'command',status:'failed',command:'private'}),
    persisted('auroraview-command',{kind:'command',status:'completed',command:'secret'.repeat(185000)})]) {
    assert.deepEqual(projectReply('answer\n'+value),{text:'answer',activity:[]});
  }
});

test('private legacy tagged channels are not visible or available to copy or report, even mid-stream',()=>{
  for(const field of ['think','thinking','analysis','reasoning','tool_call','tool_calls:example']) {
    assert.equal(projectReply(`a<${field}>private</${field}>b`).text,'ab');
    assert.equal(projectReply(`a\n<${field}>private\nunclosed`).text,'a');
  }
});

test('localized error classification never returns raw diagnostic strings',()=>{
  for(const [input,key] of [['401: private','errorAuth'],['fetch: network failure with private detail','errorNetwork'],['timed out','errorTimeout'],['Cancelled','errorCancelled'],['arbitrary provider JSON or secret','errorRun']]) assert.equal(publicFailure(input),key);
});

test('literal code, unrelated Markdown, approval choices, user-visible media and error explanations are not filtered',()=>{
  for(const text of ['Literal `<think>example</think>` markup.', '```xml\n<think>example</think>\n```',
    '````md\n```auroraview-command\nexample\n```\n````', '```auroraview-guide\nexample\n```',
    '```ag-ui\n{"type":"choices","options":["Approve","Deny"]}\n```',
    '## Final answer\n\n![frame](https://example.invalid/frame.png) [video](https://example.invalid/sample.mp4)']) {
    assert.deepEqual(projectReply(text),{text,activity:[]});
  }
});
