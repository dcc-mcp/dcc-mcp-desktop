import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cuemeshClient as client } from './cuemeshClient';

const root = 'http://127.0.0.1:7131';
const original = client.getBaseUrl();
const request = vi.fn();
const profile = (id = 'artist', model = 'sonnet', revision = '"0"') =>
  Response.json({ id, model }, { headers: { ETag: revision } });

beforeEach(() => {
  request.mockReset();
  vi.stubGlobal('fetch', request);
  client.setEndpoint(root, '', root);
});

afterEach(() => {
  client.setEndpoint(original, '', original);
  vi.unstubAllGlobals();
});

it.each(['"0"', '"1"', '"152"'])('keeps the exact CueMesh revision %s for the current agent', async etag => {
  request.mockResolvedValueOnce(profile('artist', 'sonnet', etag)).mockImplementationOnce(async (url, init) => {
    expect(url).toBe(root + '/api/v1/agents/artist');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ model: 'opus' });
    if (new Headers(init.headers).get('If-Match') !== etag) return new Response(null, { status: 428 });
    return profile('artist', 'opus', '"153"');
  });
  await client.setAgentModel('artist', 'opus');
  expect(request).toHaveBeenCalledTimes(2);
});

it.each(['W/"1"', '"0x1"', '0', '"-1"', '"1x"', '"9007199254740993"'])(
  'rejects an ambiguous profile version %s without attempting a write', async etag => {
    request.mockResolvedValueOnce(profile('artist', 'sonnet', etag));
    await expect(client.setAgentModel('artist', 'opus')).rejects.toThrow();
    expect(request).toHaveBeenCalledOnce();
  },
);

it('does not write or acknowledge a different agent, a different model or the wrong version', async () => {
  request.mockResolvedValueOnce(profile('other'));
  await expect(client.setAgentModel('artist', 'opus')).rejects.toThrow();
  expect(request).toHaveBeenCalledOnce();
  for (const response of [profile('other', 'opus', '"1"'), profile('artist', 'sonnet', '"1"'), profile('artist', 'opus')]) {
    request.mockResolvedValueOnce(profile()).mockResolvedValueOnce(response);
    await expect(client.setAgentModel('artist', 'opus')).rejects.toThrow();
  }
  expect(request).toHaveBeenCalledTimes(7);
});

it('preserves server conflict decisions without automatic replay', async () => {
  request.mockResolvedValueOnce(profile()).mockResolvedValueOnce(new Response(null, { status: 409 }));
  await expect(client.setAgentModel('artist', 'opus')).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(2);
});
