import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cueMeshRunOptions,
  describeRunPolicy,
  resolveRunCapabilities,
} from './runAdmission';
import { CueMeshClient } from './cuemeshClient';

const baseOptions = {
  model: 'sonnet',
  effort: 'medium',
  tier: 'standard',
  permission_mode: 'approval',
  skill_ids: ['inspect'],
  persistent: true,
  orchestration: { max_nesting_depth: 4 },
  mobile_emulator: { enabled: true, sdk_path: 'private' },
};
const client = new CueMeshClient('http://127.0.0.1:1');
const response = (body: unknown, status = 202) =>
  Response.json(body, { status });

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
    expect(cueMeshRunOptions(baseOptions)).toEqual({
      model: 'sonnet',
      effort: 'medium',
      tier: 'standard',
      permission_mode: 'approval',
      skill_ids: ['inspect'],
    });
  });

  it('forwards persistent only when a supported server declares it', () => {
    expect(cueMeshRunOptions({ ...baseOptions, persistent: false }, { persistent: true })).toEqual({
      model: 'sonnet',
      effort: 'medium',
      tier: 'standard',
      permission_mode: 'approval',
      skill_ids: ['inspect'],
    });
    expect(cueMeshRunOptions(baseOptions, { persistent: true })).toEqual({
      model: 'sonnet',
      effort: 'medium',
      tier: 'standard',
      permission_mode: 'approval',
      skill_ids: ['inspect'],
      persistent: true,
    });
  });

  it('rejects invalid persistent values without mutating permissions', () => {
    expect(() => cueMeshRunOptions({ persistent: 'yes' }, { persistent: true }))
      .toThrow('options.persistent');
  });
});

describe('CueMesh run dispatch policy', () => {
  const accepted = {
    model: 'sonnet',
    effort: 'medium',
    tier: 'standard',
    permission_mode: 'approval',
    skill_ids: ['inspect'],
    persistent: true,
  };
  const legacy = { ...accepted, persistent: undefined };
  const runReply = { id: 'run-1', session_id: 'ses-1', agent_id: 'lead', status: 'queued' };

  it('gates persistent consistently across personal, session, and steer routes', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return response(runReply);
    }));
    const supported = { persistent: true };
    await client.startPersonalRun({ content: 'work', options: baseOptions, capabilities: supported });
    await client.startSessionRun({ sessionId: 'ses-1', content: 'work', options: baseOptions, capabilities: supported });
    await client.steerPersonalRun({ runId: 'run-1', note: 'adjust', options: baseOptions, capabilities: supported });
    expect(bodies.map(body => body.options)).toEqual([accepted, accepted, accepted]);
    expect(JSON.stringify(bodies)).not.toContain('private');
  });

  it('drops persistent on all routes for strict schemas without cancelling the turn', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return response(runReply);
    }));
    await client.startPersonalRun({ content: 'work', options: baseOptions });
    await client.startSessionRun({ sessionId: 'ses-1', content: 'work', options: baseOptions });
    await client.steerPersonalRun({ runId: 'run-1', note: 'adjust', options: baseOptions });
    expect(bodies.map(body => body.options)).toEqual([legacy, legacy, legacy]);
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
    ['Failed to deserialize the JSON body into the target type: options.persistent: unknown field `persistent`', 'options.persistent'],
    ['Failed to deserialize the JSON body into the target type: options.model: invalid type: integer 7, expected a string', 'options.model'],
    [JSON.stringify({ detail: [{ loc: ['body', 'options', 'effort'], msg: 'private detail' }] }), 'options.effort'],
    [JSON.stringify({ error: { field: 'options.tier', message: 'private detail' } }), 'options.tier'],
  ])('keeps safe field names on HTTP 422 rejection (%#)', async (raw, field) => {
    const request = vi.fn(async () => new Response(raw + ' private', { status: 422 }));
    vi.stubGlobal('fetch', request);
    const error = await client.startPersonalRun({ content: 'work', options: baseOptions }).catch(value => value);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain('422');
    expect(error.message).toContain(field);
    expect(error.message).not.toContain('private');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does not automatically retry an ambiguous conflict or replay side effects', async () => {
    const request = vi.fn(async () => response({ error: 'unconfirmed prompt outcome' }, 409));
    vi.stubGlobal('fetch', request);
    await expect(client.startPersonalRun({ content: 'work', options: baseOptions })).rejects.toThrow('409');
    expect(request).toHaveBeenCalledOnce();
  });
});
