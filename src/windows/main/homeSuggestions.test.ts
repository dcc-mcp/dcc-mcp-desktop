import { describe, expect, it } from 'vitest';
import { applyPromptCardIntent } from '../../lib/promptCardIntent';
import { homeSuggestions, inSnowSeason, withSuggestion } from './homeSuggestions';
import { approvalKey } from '../../lib/approvalDecision';
import type { WorkbenchThread } from '../../types/workbench';

const now = Date.parse('2026-12-19T12:00:00Z');
const thread = (id: string, patch: Partial<WorkbenchThread> = {}): WorkbenchThread => ({
  id, cuemeshSessionId: id, agentId: 'lead', title: id, turns: [], running: false,
  updatedAt: new Date(now - 86400000).toISOString(), eventCursor: 0, projectDir: 'demo', ...patch,
});
const current = thread('personal_lead');
const input = {
  now, current, threads: [current], online: true, firstLaunch: true, lead: 'lead',
  detected: [], connected: [], approvals: {}, resolving: {},
};

describe('local home questions', () => {
  it('uses neutral suggestions without detection and only asks setup for supported, unconnected apps', () => {
    expect(homeSuggestions(input).actions.map(a => a.kind)).toEqual(['plan', 'review']);
    const detected = [{id: 'demo', app_name:'Demo', bridge_supported:true, installed:true, bridge_installed:false,
      executable_path:null, version:'1',protocol:'local',detected_from:[],software_install_supported:false,
      software_uninstall_supported:false,installer:null}];
    expect(homeSuggestions({...input, detected}).actions[0].kind).toBe('setup');
    expect(homeSuggestions({...input, detected, connected:['demo']}).actions[0].kind).toBe('inspect');
    expect(homeSuggestions({...input, detected, current: thread('next', {isDraft:true})}).first).toBe(false);
  });

  it('limits suggestions to distinct recent topics from live local sessions in scope', () => {
    const threads = [current,thread('recent'),thread('duplicate',{title:'RECENT'}),thread('expired',{updatedAt:'2025-12-19'}),
      thread('other',{agentId:'someone-else'}),thread('outside',{projectDir:'other'}),
      thread('draft',{isDraft:true}),thread('external',{importSource:'external'})];
    expect(homeSuggestions({...input,threads})).toEqual({first:false,actions:[{kind:'continue',threadId:'recent',title:'recent'}]});
    expect(homeSuggestions({...input,threads,online:false}).actions.every(a => a.kind !== 'continue')).toBe(true);
  });

  it('only calls an outstanding matching request an approval', () => {
    const approval = {session_id:'a', approval_id:'A', run_id:'r', title:'Check', detail:'', options:[]};
    const active = {...input,threads:[current,thread('a')],approvals:{a:[approval]}};
    expect(homeSuggestions(active).actions[0].kind).toBe('approval');
    for (const delta of [{session_id:'b'}, {expires_at:'2026-01-01'}, {expires_at:'unknown'}]) {
      expect(homeSuggestions({...active,approvals:{a:[{...approval,...delta}]}}).actions[0].kind).toBe('continue');
    }
    expect(homeSuggestions({...active,resolving:{A:true}}).actions[0].kind).toBe('continue');
    expect(homeSuggestions({ ...active, resolving: { [approvalKey(approval)]: true } }).actions[0].kind).toBe('continue');
    const different = approvalKey({ ...approval, run_id: 'other' });
    expect(homeSuggestions({ ...active, resolving: { [different]: true } }).actions[0].kind).toBe('approval');
  });

  it('distinguishes exact prompt replacement from additive skill suggestions', () => {
    expect(applyPromptCardIntent('  memo ', { edit: 'replace', text: 'Review' })).toBe('Review');
    const draft = withSuggestion('  memo ', 'Review');
    expect(draft).toBe('  memo \nReview');
    expect(withSuggestion(draft,'Review')).toBe(draft);
  });

  it('limits snow to the end-of-year holiday period', () => {
    expect([new Date(2026,11,14),new Date(2026,11,15),new Date(2027,0,2),new Date(2027,0,3)]
      .map(inSnowSeason)).toEqual([false,true,true,false]);
  });
});
