import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cuemeshClient as client } from './cuemeshClient';

const root = 'http://127.0.0.1:7132';
const original = client.getBaseUrl();
const request = vi.fn();
const profile = (model = 'sonnet', revision = '"0"') =>
  Response.json({ id: 'artist', model }, { headers: { ETag: revision } });

beforeEach(() => {
  request.mockReset();
  vi.stubGlobal('fetch', request);
  client.setEndpoint(root, '', root);
});

afterEach(() => {
  client.setEndpoint(original, '', original);
  vi.unstubAllGlobals();
});

it('sends the same bounded action correlation to Agent and automation mutations', async () => {
  const correlation = { actionId: 'act_42', clientId: 'dcc-buddy-test', action: 'update_agent' };
  request
    .mockResolvedValueOnce(profile('sonnet', '"0"'))
    .mockImplementationOnce(async (_url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get('x-cuemesh-action-id')).toBe('act_42');
      expect(new Headers(init.headers).get('x-cuemesh-client-id')).toBe('dcc-buddy-test');
      expect(new Headers(init.headers).get('x-cuemesh-action')).toBe('update_agent');
      return profile('opus', '"1"');
    })
    .mockImplementationOnce(async (_url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get('x-cuemesh-action-id')).toBe('act_42');
      expect(new Headers(init.headers).get('x-cuemesh-client-id')).toBe('dcc-buddy-test');
      expect(new Headers(init.headers).get('x-cuemesh-action')).toBe('save_automation');
      return Response.json({ schedules: [] });
    });

  await client.setAgentModel('artist', 'opus', correlation);
  await client.saveAutomation({
    name: 'Morning render',
    agentId: 'artist',
    scheduleExpr: '0 9 * * *',
    prompt: 'Render the latest scene',
    correlation: { ...correlation, action: 'save_automation' },
  });
  expect(request).toHaveBeenCalledTimes(3);
});

it('attaches correlation to profile updates without changing the existing payload', async () => {
  request
    .mockResolvedValueOnce(profile('sonnet', '"5"'))
    .mockImplementationOnce(async (_url: string, init: RequestInit) => {
      expect(JSON.parse(String(init.body))).toEqual({
        name: 'Artist', avatar: 'avatar', description: 'desc', instructions: 'do work',
      });
      const headers = new Headers(init.headers);
      expect(headers.get('If-Match')).toBe('"5"');
      expect(headers.get('x-cuemesh-action-id')).toBe('act_profile');
      return profile('sonnet', '"6"');
    });
  await client.updateAgentProfile('artist', {
    name: 'Artist', avatar: 'avatar', description: 'desc', instructions: 'do work',
  }, { actionId: 'act_profile', clientId: 'dcc-buddy-test', action: 'update_agent' });
  expect(request).toHaveBeenCalledTimes(2);
});

it('normalizes Studio Bridge plugin completion through CueMesh action events', async () => {
  request
    .mockResolvedValueOnce(Response.json({ plugins: [{ id: 'github', name: 'GitHub' }] }))
    .mockResolvedValueOnce(Response.json({ accepted: true, seq: 9 }));
  await client.installPlugin('github', {
    actionId: 'act-plugin',
    clientId: 'dcc-buddy-test',
    action: 'install_plugin',
  });
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0][0]).toBe(root + '/api/plugins/github/install');
  expect(request.mock.calls[1][0]).toBe(root + '/api/v1/client/action-events');
  expect(JSON.parse(request.mock.calls[1][1].body)).toMatchObject({
    action_id: 'act-plugin',
    client_id: 'dcc-buddy-test',
    action: 'install_plugin',
    status: 'succeeded',
    result: { plugin_id: 'github', installed: true, plugin_count: 1 },
  });
});
