import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TemporaryChat, temporaryAgentEnrolled, temporaryFault, temporaryMaxTurns } from './temporaryConversation';

const { native, revision, credentials, managed } = vi.hoisted(() => ({
  native: vi.fn(), revision: vi.fn(), credentials: vi.fn(), managed: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native }));
vi.mock('../platform/platformAdapter', () => ({ usesManagedCueMeshOrigin: managed }));
vi.mock('./cuemeshClient', () => ({ cuemeshClient: {
  getBaseUrl: () => 'http://127.0.0.1:8081', getConnectionRevision: revision, getAuthHeaders: credentials,
} }));

const target = { origin: 'http://127.0.0.1:8081', connection: 4, label: 'Display', agent: 'codex', model: 'flash' };
const confirmed = { action: 'open', agent: 'codex', model: 'flash', history: false, memory: false, tools: false };
const actions = () => native.mock.calls.map(call => call[1].request.action);
beforeEach(() => {
  managed.mockReturnValue(true);
  credentials.mockReturnValue({});
  revision.mockReturnValue(4);
  native.mockImplementation(async (_, { request }) => request.action === 'open' ? confirmed :
    { action: request.action, sequence: request.sequence, text: 'reply' });
});
afterEach(() => { vi.resetAllMocks(); });

describe('temporary chat transport contract', () => {
  it('only advertises the current native enrollment and never opens a chat while browsing', async () => {
    const proof = { action: 'available', agent: target.agent, enrolled: true };
    native.mockResolvedValueOnce(proof);
    await expect(temporaryAgentEnrolled(target)).resolves.toBe(true);
    expect(native).toHaveBeenCalledExactlyOnceWith('temporary_chat', {
      origin: target.origin, request: { action: 'available', agent: target.agent },
    });
    native.mockResolvedValueOnce(proof);
    const late = temporaryAgentEnrolled(target);
    revision.mockReturnValue(7);
    await expect(late).resolves.toBe(false);
    await expect(temporaryAgentEnrolled(target)).resolves.toBe(false);
    expect(actions()).toEqual(['available', 'available']);
  });

  it('refuses remote endpoints, missing bridges and mismatched enrollment receipts', async () => {
    managed.mockReturnValueOnce(false);
    await expect(temporaryAgentEnrolled(target)).resolves.toBe(false);
    credentials.mockReturnValueOnce({ Authorization: 'non-local' });
    await expect(temporaryAgentEnrolled(target)).resolves.toBe(false);
    expect(native).not.toHaveBeenCalled();
    const proof = { action: 'available', agent: target.agent, enrolled: true };
    for (const patch of [{ enrolled: false }, { agent: 'other' }, { action: 'open' }, { enrolled: 1 }]) {
      native.mockResolvedValueOnce({ ...proof, ...patch });
      await expect(temporaryAgentEnrolled(target)).resolves.toBe(false);
    }
    native.mockRejectedValueOnce(new Error('not installed'));
    await expect(temporaryAgentEnrolled(target)).resolves.toBe(false);
    expect(actions()).toEqual(Array(5).fill('available'));
  });

  it('does not create an ordinary session or serialize any workbench state', async () => {
    const session = new TemporaryChat(target);
    await session.open();
    expect(native).toHaveBeenCalledExactlyOnceWith('temporary_chat', { origin: target.origin,
      request: { action: 'open', key: expect.any(String), agent: target.agent, model: target.model } });
    await expect(session.open()).rejects.toThrow('unavailable');
    await expect(session.send('hello')).resolves.toBe('reply');
    await expect(session.send('another')).resolves.toBe('reply');
    expect(native.mock.calls[1][1].request).toEqual({
      action: 'send', key: native.mock.calls[0][1].request.key, sequence: 1, text: 'hello',
    });
    expect(native.mock.calls[2][1].request).toMatchObject({ sequence: 2, text: 'another' });
    session.close();
    session.close();
    await expect(session.send('late')).rejects.toThrow('expired');
    expect(actions()).toEqual(['open', 'send', 'send', 'close']);
  });

  it.each([{ history: true }, { memory: undefined }, { tools: true }, { agent: 'another' },
    { model: 'fallback' }, { action: 'other' }])('rejects an unsafe or mismatched handshake %j', async patch => {
    const session = new TemporaryChat(target);
    native.mockResolvedValueOnce({ ...confirmed, ...patch });
    await expect(session.open()).rejects.toThrow('isolation');
    await expect(session.send('blocked')).rejects.toThrow('expired');
    expect(actions()).toEqual(['open', 'close']);
  });

  it('refuses alternate connections, remote credentials or unowned services', async () => {
    const session = new TemporaryChat(target);
    await expect(new TemporaryChat({ ...target, origin: 'https://example.org' }).open()).rejects.toThrow('unavailable');
    credentials.mockReturnValueOnce({ Authorization: 'not-local' });
    await expect(session.open()).rejects.toThrow('unavailable');
    managed.mockReturnValueOnce(false);
    await expect(session.open()).rejects.toThrow('unavailable');
    session.close();
    expect(native).not.toHaveBeenCalled();
  });

  it('discards an open receipt after a connection change', async () => {
    const session = new TemporaryChat(target);
    const opening = session.open();
    revision.mockReturnValue(7);
    await expect(opening).rejects.toThrow('expired');
    expect(actions()).toEqual(['open', 'close']);
  });

  it('does not send twice and discards a late reply on dismissal', async () => {
    const session = new TemporaryChat(target);
    await session.open();
    let complete!: () => void;
    native.mockImplementationOnce(() => new Promise(resolve => {
      complete = () => resolve({ action: 'send', sequence: 1, text: 'late' });
    }));
    const first = session.send('first');
    await expect(session.send('second')).rejects.toThrow('busy');
    session.close();
    complete();
    await expect(first).rejects.toThrow('expired');
    expect(actions()).toEqual(['open', 'send', 'close']);
  });

  it('drops uncertain deliveries without replay or displaying raw provider output', async () => {
    const session = new TemporaryChat(target);
    await session.open();
    native.mockResolvedValueOnce({ action: 'send', sequence: 2, text: 'foreign' });
    await expect(session.send('test')).rejects.toThrow('delivery');
    await expect(session.send('test')).rejects.toThrow('expired');
    const other = new TemporaryChat(target);
    await other.open();
    native.mockRejectedValueOnce(new Error('private data'));
    await expect(other.send('test')).rejects.toThrow(/^delivery$/);
    expect(actions()).toEqual(['open', 'send', 'close', 'open', 'send', 'close']);
    expect(temporaryFault('timeout')).toEqual('delivery');
  });

  it('bounds input by bytes and closes once the turn budget is spent', async () => {
    const session = new TemporaryChat(target);
    await session.open();
    await expect(session.send(' ')).rejects.toThrow('invalid');
    await expect(session.send('圖'.repeat(12000))).rejects.toThrow('invalid');
    for (let i = 0; i < temporaryMaxTurns; i++) await session.send('short');
    await expect(session.send('extra')).rejects.toThrow('expired');
    expect(actions().filter(name => name === 'send')).toHaveLength(temporaryMaxTurns);
  });
});
