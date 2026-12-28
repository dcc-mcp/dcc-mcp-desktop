import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { desktopPrimaryRun } from './desktopManagement';
import { consumeDirectText, submitDirectText } from '../stores/directText';

const host = vi.hoisted(() => ({
  base: 'http://127.0.0.1:47724',
  invoke: vi.fn(),
  status: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke }));
vi.mock('./cuemeshClient', () => ({ cuemeshClient: {} }));
vi.mock('./workbenchCommands', () => ({ getCueMeshHostStatus: host.status }));
vi.mock('../platform/platformAdapter', () => ({
  usesManagedCueMeshOrigin: () => true, resolveCueMeshOrigin: () => host.base,
  parseLoopbackOriginPort: (base: string) => new URL(base).port === '47724' ? 47724 : null,
}));
const client = { getBaseUrl: () => host.base, getConnectionRevision: () => 4, getAuthHeaders: () => ({}) };
const input = {
  agentId: 'voxy-lead', content: 'Make a review Bot', lane: 'auto', source: 'desktop',
  context: { kind: 'other', app: 'desktop', origin_source: 'desktop', attrs: {} },
};
const active = () => true;
const admission = { id: 'run', session_id: 'personal_voxy-lead', agent_id: 'voxy-lead' };
const info = { instanceId: 'host', leadAgentId: 'voxy-lead' };
beforeEach(() => {
  vi.resetAllMocks();
  host.status.mockResolvedValue({ online: true, management_available: true, loopback_url: host.base, port: 47724 });
  host.invoke.mockResolvedValueOnce({ status: 200, body: info }).mockResolvedValueOnce({ status: 202, body: admission });
});
afterEach(() => { vi.restoreAllMocks(); });

it('accepts a direct foreground marker once and expires even unconsumed markers', async () => {
  let holder: object | undefined;
  await submitDirectText(async (source, retry, options) => {
    expect(source).toBeUndefined();
    expect(retry).toBeUndefined();
    expect(consumeDirectText(options)).toBe(true);
    expect(consumeDirectText(options)).toBe(false);
  });
  await submitDirectText(async (_source, _retry, options) => { holder = options; });
  expect(consumeDirectText(holder)).toBe(false);
  expect(consumeDirectText({})).toBe(false);
});

it('uses the same assistant and only the serial host path on the one allowed text turn', async () => {
  const options = { model: 'local', permission_mode: 'approval' };
  expect(await desktopPrimaryRun(client, input, options, 'idempotence', active)).toEqual(admission);
  expect(host.invoke).toHaveBeenCalledTimes(2);
  expect(host.invoke).toHaveBeenLastCalledWith('desktop_management', {
    origin: host.base, instanceId: 'host',
    request: { op: 'personalRun', idempotencyKey: 'idempotence', body: {
      source: 'desktop', lane: 'serial', content: input.content, options,
      context: { ...input.context, attrs: { input_modality: 'text' } },
    } },
  });
});

it.each([{ agentId: 'other' }, { lane: 'parallel' }, { source: 'voice' }, { content: ' ' },
  { context: { ...input.context, kind: 'dcc' } }, { context: { ...input.context, attrs: { attachments: [] } } },
  { context: { ...input.context, delegation: true } },
])('cannot convert an unrelated request into a management call %j', async patch => {
  await expect(desktopPrimaryRun(client, { ...input, ...patch }, {}, 'key', active)).resolves.toBeNull();
  expect(host.invoke).not.toHaveBeenCalled();
});
it.each([{ execution: {} }, { permission_mode: 'auto' }, { permission_mode: 'danger-full-access' },
  { persistent: true }, { skill_ids: ['review'] }, { full_access: {} }])('never reinterprets %j', async options => {
  await expect(desktopPrimaryRun(client, input, options, 'key', active)).resolves.toBeNull();
  expect(host.invoke).not.toHaveBeenCalled();
});
it('does not retry a stale grant or an unavailable management route', async () => {
  host.invoke.mockReset().mockResolvedValueOnce({ status: 200, body: info })
    .mockRejectedValueOnce(new Error('uncertain'));
  await expect(desktopPrimaryRun(client, input, {}, 'key', active)).rejects.toMatchObject({ status: 503 });
  expect(host.invoke).toHaveBeenCalledTimes(2);
});
it('keeps older hosts on ordinary chat and checks the connection after asynchronous inspection', async () => {
  host.status.mockResolvedValueOnce({ online: true, loopback_url: host.base, port: 47724 });
  expect(await desktopPrimaryRun(client, input, {}, 'first', active)).toBeNull();
  let current = true;
  host.status.mockImplementationOnce(() => { current = false; return Promise.resolve(null); });
  await expect(desktopPrimaryRun(client, input, {}, 'second', () => current)).rejects.toMatchObject({ status: 409 });
  expect(host.invoke).not.toHaveBeenCalled();
});
