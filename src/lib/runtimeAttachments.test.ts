import {describe, expect, it} from 'vitest';
import {imageReferenceAttributes, runtimeAttachmentCount, runtimeAttachmentRoom} from './runtimeAttachments';
import {sessionImageIds} from './conversationMedia';
import type {AgentRuntime} from '../windows/main/cuemesh/client';

const ids=['4'.repeat(32),'9'.repeat(32),'a'.repeat(32)];
const runtime = (max?: number):AgentRuntime => ({
  agent_id:'local',
  entrypoints:{acp:{transport:'command', protocol:'claude-cli', configured:true, available:true}},
  capabilities:{reference_images:true, max_reference_images:max},
});

describe('runtime image admission', () => {
  it('keeps batch order through the model request and restored gallery', () => {
    const attrs=imageReferenceAttributes(ids, runtime(3));
    expect(attrs).toEqual({reference_image_ids:ids,desktop_image_ids:ids});
    expect(sessionImageIds(attrs)).toEqual(ids);
    expect(sessionImageIds({reference_image_ids:ids})).toEqual(ids);
  });
  it('never advertises a batch when the model or transport does not support it', () => {
    expect(imageReferenceAttributes(ids,runtime(0))).toEqual({desktop_image_ids:ids});
    expect(imageReferenceAttributes(ids,runtime())).toEqual({desktop_image_ids:ids,reference_image_id:ids[0]});
    expect(imageReferenceAttributes(ids.slice(0,1),runtime(12))).toHaveProperty('reference_image_id',ids[0]);
  });
  it('rejects an over-quota batch before uploading and rejects duplicate receipts', () => {
    expect(()=>imageReferenceAttributes(ids,runtime(2))).toThrow('2');
    expect(()=>imageReferenceAttributes([ids[0],ids[0]],runtime(2))).toThrow('重复');
    expect(runtimeAttachmentCount({...runtime(),capabilities:{max_attachments:3}})).toBe(3);
    expect(runtimeAttachmentCount({...runtime(),capabilities:{max_attachments:0}})).toBe(0);
    const capped = {...runtime(), capabilities:{max_attachments:3}};
    expect(runtimeAttachmentRoom(1, capped)).toBe(2);
    expect(runtimeAttachmentRoom(3, capped)).toBe(0);
  });
});
