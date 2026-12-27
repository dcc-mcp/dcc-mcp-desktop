import { afterEach, expect, it, vi } from 'vitest';
import { createMobilePairingTicket } from './artifactsClient';
import { loopbackAwareFetch } from './tauriLoopbackFetch';

vi.mock('./cuemeshClient', () => ({
  cuemeshClient: { getBaseUrl: () => 'http://127.0.0.1:7474', getAuthHeaders: () => ({}) },
}));
vi.mock('./tauriLoopbackFetch', () => ({ loopbackAwareFetch: vi.fn() }));
vi.mock('./workbenchCommands', () => ({ getCueMeshHostStatus: vi.fn() }));
afterEach(() => { vi.resetAllMocks(); });

it('does not publish a partial or expired QR ticket while the user is switching views', async () => {
  const request = vi.mocked(loopbackAwareFetch);
  const valid = {
    ticket: 'qa-only', expires_at: Math.floor(Date.now() / 1000) + 60, label: 'Desktop',
    lan_hosts: [], redeem_urls: ['http://127.0.0.1:7474/pair'],
  };
  for (const patch of [
    { redeem_urls: undefined }, { ticket: '' }, { expires_at: 0 }, { lan_hosts: [false] },
    { redeem_urls: ['file:///sample'] }, { primary_redeem_url: 'https://%' },
    { relay_redeem_url: 'javascript:void(0)' },
  ]) {
    request.mockResolvedValueOnce(Response.json({ ...valid, ...patch }));
    await expect(createMobilePairingTicket()).rejects.toThrow(/^Invalid pairing (response|link)$/);
  }
  request.mockResolvedValueOnce(Response.json(valid));
  await expect(createMobilePairingTicket('Desktop')).resolves.toEqual(valid);
});
