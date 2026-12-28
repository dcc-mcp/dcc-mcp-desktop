import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cueMeshRunOptions,
  describeRunPolicy,
  resolveRunCapabilities,
} from './runAdmission';
import { CueMeshClient } from './cuemeshClient';

const client = new CueMeshClient('http://127.0.0.1:1');
const context = { kind: 'dcc', app: 'blender', attrs: { desktop_image_ids: ['image-1'], dcc_lock: 'instance-1' } };
const options = {
  model: 'sonnet', effort: 'medium', tier: 'standard', permission_mode: 'auto', skill_ids: ['inspect'],
  persistent: true, orchestration: { max_nesting_depth: 4 }, mobile_emulator: { enabled: true, sdk_path: 'private' },
};
const allowed = { model: 'sonnet', effort: 'medium', tier: 'standard', permission_mode: 'auto', skill_ids: ['inspect'] };
const response = (body: unknown, status = 202) => Response.json(body, { status });

afterEach(() => vi.unstubAllGlobals());

describe('run capability resolution', () => {
  it('enables persistent only on explicit server support', () => {
    expect(resolveRunCapabilities(null)).toEqual({ persistent: false });
    expect(resolveRunCapabilities({ run_options: { persistent: 'true' } })).toEqual({ persistent: false });
    expect(resolveRunCapabilities({ capabilities: { persistent: false } })).toEqual({ persistent: false });
    expect(resolveRunCapabilities({ run_options: { persistent: true } })).toEqual({ persistent: true });
    expect(resolveRunCapabilities({ capabilities: { persistent: true } })).toEqual({ persistent: true });
    expect(resolveRunCapabilities({ features: { persistent: true } })).toEqual({ persistent: true });
  });

  it('describes effective policy without overstating support', () => {
    expect(describeRunPolicy(false, { persistent: true })).toBe('standard');
    expect(describeRunPolicy(true, { persistent: true })).toBe('active');
    expect(describeRunPolicy(true, { persistent: false })).toBe('unsupported');
  });
});

describe('cueMeshRunOptions', () => {
  it('omits persistent for legacy strict schemas and keeps scalar/skill rules', () => {
    expect(cueMeshRunOptions(options)).toEqual(allowed);
  });

  it('forwards persistent only when a supported server declares it', () => {
    expect(cueMeshRunOptions({ ...options, persistent: false }, { persistent: true })).toEqual(allowed);
    expect(cueMeshRunOptions(options, { persistent: true })).toEqual({ ...allowed, persistent: true });
  });

  it('rejects invalid persistent values without mutating permissions', () => {
    expect(() => cueMeshRunOptions({ persistent: 'yes' }, { persistent: true }))
      .toThrow('options.persistent');
  });
});

describe('engine selection wire options', () => {
  const execution = Object.freeze({
    engine_id: 'codex', agent_id: 'reviewer', session_id: 'ses_qa', revision: 'opaque',
    confirmed: true, context: 'none',
  } as const);
  const selected = Object.freeze({ model: 'model-one', execution });

  it('preserves an exact, detached engine selection snapshot', () => {
    const wire = cueMeshRunOptions(selected);
    expect(wire).toEqual(selected);
    if (!('execution' in wire)) throw new Error('Missing execution');
    expect(wire.execution).not.toBe(execution);
  });

  it.each(['effort', 'tier', 'skill_ids', 'permission_mode', 'persistent', 'orchestration', 'runtime_fallback', 'other'])(
    'refuses conflicting %s instead of dropping it or the engine', key => {
      const input = Object.freeze({ ...selected, [key]: 'extra' });
      expect(() => cueMeshRunOptions(input)).toThrow();
      expect(input.execution).toBe(execution);
    },
  );

  it.each([
    { confirmed: false }, { confirmed: 'true' }, { context: null }, { context: 'all' },
    { agent_id: '' }, { session_id: 'draft:reviewer:1' }, { revision: ' ' },
    { engine_id: 'other' }, { args: ['extra'] }, { model: 'untrusted' },
  ])('rejects invalid execution field case %#', invalid => {
    expect(() => cueMeshRunOptions({ ...selected, execution: { ...execution, ...invalid } })).toThrow();
  });

  it.each([null, undefined, false, 'codex', [], {}])('rejects incomplete execution case %#', value => {
    expect(() => cueMeshRunOptions({ model: selected.model, execution: value })).toThrow();
  });

  it.each([undefined, null, '', 'default', ' model-one', 'model-one '])('rejects inexact or missing model case %#', model => {
    expect(() => cueMeshRunOptions({ model, execution })).toThrow();
  });
});

describe('CueMesh run admission', () => {
  it('uses the same strict options for personal, session and steer requests', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return response({ id: 'run-1', session_id: 'personal_lead', agent_id: 'lead', status: 'queued' });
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

  it('gates persistent consistently across personal, session, and steer routes', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return response({ id: 'run-1', session_id: 'ses-1', agent_id: 'lead', status: 'queued' });
    }));
    const supported = { persistent: true };
    const accepted = { ...allowed, persistent: true };
    await client.startPersonalRun({ content: 'work', options, capabilities: supported });
    await client.startSessionRun({ sessionId: 'ses-1', content: 'work', options, capabilities: supported });
    await client.steerPersonalRun({ runId: 'run-1', note: 'adjust', options, capabilities: supported });
    expect(bodies.map(body => body.options)).toEqual([accepted, accepted, accepted]);
    expect(JSON.stringify(bodies)).not.toContain('private');
  });

  it('reads runtime capabilities conservatively', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({
      product: 'cuemesh',
      run_options: { persistent: true },
    }, 200)));
    await expect(client.getRunCapabilities()).resolves.toEqual({ persistent: true });

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    await expect(client.getRunCapabilities()).resolves.toEqual({ persistent: false });
  });

  it.each([
    ['Failed to deserialize the JSON body into the target type: options.orchestration: unknown field `orchestration`, expected `model`', 'options.orchestration'],
    ['Failed to deserialize the JSON body into the target type: options.persistent: unknown field `persistent`', 'options.persistent'],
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
