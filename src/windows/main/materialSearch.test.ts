import { describe, expect, it } from 'vitest';
import { canSearchLocal, materialThreads, scopedOutputs, sentMaterials } from './materialSearch';
import type { WorkbenchThread } from '../../types/workbench';

const thread: WorkbenchThread = {
  id:'current', title:'Desk', agentId:'lead', cuemeshSessionId:'one', projectDir:'project',
  running:false, eventCursor:0, updatedAt:'2026-12-19',
  turns:[{
    id:'t1',userText:'Read https://example.org/help', replyMarkdown:'hidden reply',
    fileRefs:[{id:'f', name:'sample.blend', path:'private',relativePath:'hidden',ext:'blend',sizeBytes:9,language:'binary'}],
    imageRefs:[{id:'i',name:'photo',mimeType:'image/png',base64Data:'secret',dataUrl:'hidden',kind:'upload'}],
    agentId:'lead',dccRefs:[],skillChips:[],thoughtText:'hidden thoughts',thoughtDurationSec:'',steps:[],
    steeredNotes:[],streaming:false,timestamp:'10:00',
  }],
};

describe('sent materials', () => {
  it('indexes labels but never file contents, attachments, paths or reasoning', () => {
    const rows = sentMaterials([thread]);
    expect(rows.map((row) => row.kind)).toEqual(['text','file','image','link']);
    expect(JSON.stringify(rows)).not.toMatch(/secret|hidden|private/);
    expect(rows.every((row) => row.messageId === 't1')).toBe(true);
  });

  it('does not project drafts, unrelated agents or stale startup data', () => {
    expect(materialThreads([thread],'lead',false)).toEqual([]);
    expect(materialThreads([thread,{...thread,isDraft:true},{...thread,agentId:'another'}],'lead',true)).toEqual([thread]);
    expect(scopedOutputs([], [thread])).toEqual([]);
  });

  it('accepts only user messages from an exact session, project and agent, without duplicates', () => {
    const hit = {session_id:'one',agent_id:'lead',project_dir:'project',title:'Desk',updated_at:'',
      matched_snippets:[{role:'user',message_id:'t7',snippet:'older'}, {role:'assistant',message_id:'t9',snippet:'reject'}]};
    const result = sentMaterials([thread],[hit,hit,{...hit,agent_id:'external'},{...hit,project_dir:'elsewhere'},{...hit,session_id:'missing'}]);
    expect(result).toHaveLength(5);
    expect(result.at(-1)?.messageId).toBe('t7');
    expect(sentMaterials([thread],[{...hit,project_dir:'elsewhere'}])).toHaveLength(4);
  });

  it('does not forward search terms to remote, relay or mismatched origins', () => {
    const origin = 'http://127.0.0.1:7474';
    expect(canSearchLocal(origin, origin, true)).toBe(true);
    expect(canSearchLocal(origin, origin, false,'https://example.org')).toBe(false);
    expect(canSearchLocal(origin, 'http://localhost:7475', true)).toBe(false);
    for (const url of ['https://example.org', origin + '/relay', 'file:///x']) {
      expect(canSearchLocal(url,url,true)).toBe(false);
    }
  });
});
