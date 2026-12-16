import {describe, expect, it, vi} from 'vitest';
import {preferencePublisher} from './publishConversationPreferences';
import type {ConversationPreferences} from '../../vendor/conversation/preferences';

const initial = {
  chatFont:'codex-sans', theme:'dark', reasoningDisplayMode:'minimal', locale:'zh-CN',
} as const;

describe('publishing Assistant display defaults', () => {
  it('serializes writes, keeps the most recent change and skips identical values', async () => {
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const sent: ConversationPreferences[] = [];
    const send = preferencePublisher(async prefs => {
      sent.push(prefs);
      if (sent.length === 1) await blocked;
    }, () => {throw Error('unexpected failure');});
    const workbench = {...initial, openAiApiKey:'sensitive', projectDir:'private', permissionMode:'auto'};
    void send(workbench);
    await Promise.resolve();
    void send({...initial, theme:'light'});
    const latest = send({...initial, locale:'en-US', chatFont:'crisp-medium'});
    expect(sent).toEqual([{version:1, chatFont:'codex-sans', theme:'dark',
      reasoningDisplayMode:'minimal', dictationLocale:'zh-CN'}]);
    release();
    await latest;
    await send({...initial, locale:'en-US', chatFont:'crisp-medium'});
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({dictationLocale:'en-US',chatFont:'crisp-medium'});
  });

  it('does not lose a later update when a previous write was rejected', async () => {
    const report = vi.fn();
    const write = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    const send = preferencePublisher(write, report);
    await send(initial);
    await send(initial);
    expect(report).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledTimes(2);
  });
});
