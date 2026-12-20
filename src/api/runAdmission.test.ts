import { afterEach, describe, expect, it, vi } from 'vitest';
import { CueMeshClient } from './cuemeshClient';

const client = new CueMeshClient('http://127.0.0.1:1');
const context = { kind: 'dcc', app: 'blender', attrs: { desktop_image_ids: ['image-1'], dcc_lock: 'instance-1' } };
const options = {
  model: 'sonnet', effort: 'medium', tier: 'standard', permission_mode: 'auto', skill_ids: ['inspect'],
  persistent: true, orchestration: { max_nesting_depth: 4 }, mobile_emulator: { enabled: true, sdk_path: 'private' },
};
const allowed = { model: 'sonnet', effort: 'medium', tier: 'standard', permission_mode: 'auto', skill_ids: ['inspect'] };

afterEach(() => vi.unstubAllGlobals());

describe('CueMesh run admission', () => {
  it('uses the same strict options for personal, session and steer requests', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return Response.json({ id: 'run-1', session_id: 'personal_lead', agent_id: 'lead', status: 'queued' }, { status: 202 });
    }));
    await client.startPersonalRun({ agentId: 'lead', content: 'work', context, dccLock: 'instance-1', options });
    await client.startSessionRun({ sessionId: 'personal_lead', content: 'work', context, options });
    await client.steerPersonalRun({ runId: 'run-1', note: 'adjust', options }, 'lead');
    expect(bodies.map(body => body.options)).toEqual([allowed, allowed, allowed]);
    expect(bodies[0]).toMatchObject({ content: 'work', lane: 'auto', context, dcc_lock: 'instance-1' });
    expect(bodies[1].context).toEqual(context);
    expect(bodies[2]).toMatchObject({ note: 'adjust', mode: 'steer' });
    expect(JSON.stringify(bodies)).not.toContain('private');
  });

  it.each([
    ['Failed to deserialize the JSON body into the target type: options.orchestration: unknown field `orchestration`, expected `model`', 'options.orchestration'],
    ['Failed to deserialize the JSON body into the target type: options.model: invalid type: integer 7, expected a string', 'options.model'],
    [JSON.stringify({ detail: [{ loc: ['body', 'options', 'effort'], msg: 'private detail' }] }), 'options.effort'],
    [JSON.stringify({ error: { field: 'options.tier', message: 'private detail' } }), 'options.tier'],
    ['invalid value: private 409 unconfirmed prompt outcome', '422'],
  ])('keeps safe field names and never resubmits rejected text (%#)', async (raw, field) => {
    const request = vi.fn(async () => new Response(raw + (raw.startsWith('{') ? '' : ' private'), { status: 422 }));
    vi.stubGlobal('fetch', request);
    const error = await client.startPersonalRun({ content: 'work', options }).catch(value => value);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain('422');
    expect(error.message).toContain(field);
    expect(error.message).not.toContain('private');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does not automatically retry an ambiguous conflict', async () => {
    const request = vi.fn(async () => Response.json({ error: 'unconfirmed prompt outcome' }, { status: 409 }));
    vi.stubGlobal('fetch', request);
    await expect(client.startPersonalRun({ content: 'work' })).rejects.toThrow('409');
    expect(request).toHaveBeenCalledOnce();
  });
});
