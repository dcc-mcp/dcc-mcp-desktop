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

it('drops truncated IPv6 LAN candidates while keeping a valid relay link', async () => {
  const request = vi.mocked(loopbackAwareFetch);
  const relay = 'https://relay.example.invalid/r/demo/api/v1/web-auth/pair/redeem?ticket=qa-only';
  const badLan = 'http://[:7474/api/v1/web-auth/pair/redeem?ticket=qa-only';
  const expiresAt = Math.floor(Date.now() / 1000) + 60;

  request.mockResolvedValueOnce(Response.json({
    ticket: 'qa-only',
    expires_at: expiresAt,
    lan_hosts: ['['],
    primary_redeem_url: badLan,
    relay_redeem_url: relay,
    redeem_urls: [badLan, relay],
  }));

  await expect(createMobilePairingTicket('Desktop')).resolves.toEqual({
    ticket: 'qa-only',
    expires_at: expiresAt,
    lan_hosts: [],
    primary_redeem_url: relay,
    relay_redeem_url: relay,
    redeem_urls: [relay],
  });
});

it('drops unbracketed IPv6 bind candidates while keeping valid LAN and relay links', async () => {
  const request = vi.mocked(loopbackAwareFetch);
  const relay = 'https://relay.example.invalid/r/demo/api/v1/web-auth/pair/redeem?ticket=qa-only';
  const validLan = 'http://192.0.2.1:7474/api/v1/web-auth/pair/redeem?ticket=qa-only';
  const badHost = 'http://[:7474/api/v1/web-auth/pair/redeem?ticket=qa-only';
  const badIpv6 = 'http://2001:db8::1:7474/api/v1/web-auth/pair/redeem?ticket=qa-only';
  const expiresAt = Math.floor(Date.now() / 1000) + 60;

  request.mockResolvedValueOnce(Response.json({
    ticket: 'qa-only',
    expires_at: expiresAt,
    lan_hosts: ['192.0.2.1', '[', '2001:db8::1'],
    primary_redeem_url: badIpv6,
    relay_redeem_url: relay,
    redeem_urls: [validLan, badHost, badIpv6, relay],
  }));

  await expect(createMobilePairingTicket('Desktop')).resolves.toEqual({
    ticket: 'qa-only',
    expires_at: expiresAt,
    lan_hosts: ['192.0.2.1'],
    primary_redeem_url: relay,
    relay_redeem_url: relay,
    redeem_urls: [validLan, relay],
  });

  request.mockResolvedValueOnce(Response.json({
    ticket: 'qa-only',
    expires_at: expiresAt,
    lan_hosts: ['2001:db8::1'],
    primary_redeem_url: badIpv6,
    relay_redeem_url: badIpv6,
    redeem_urls: [badIpv6],
  }));
  await expect(createMobilePairingTicket('Desktop')).rejects.toThrow('Invalid pairing link');
});

it('rejects a pairing response when no usable redeem destination remains', async () => {
  const request = vi.mocked(loopbackAwareFetch);
  const expiresAt = Math.floor(Date.now() / 1000) + 60;

  request.mockResolvedValueOnce(Response.json({
    ticket: 'qa-only',
    expires_at: expiresAt,
    lan_hosts: [],
    primary_redeem_url: null,
    relay_redeem_url: null,
    redeem_urls: [],
  }));
  await expect(createMobilePairingTicket('Desktop')).rejects.toThrow('Invalid pairing link');

  const badLan = 'http://[:7474/api/v1/web-auth/pair/redeem?ticket=qa-only';
  request.mockResolvedValueOnce(Response.json({
    ticket: 'qa-only',
    expires_at: expiresAt,
    lan_hosts: ['['],
    primary_redeem_url: badLan,
    relay_redeem_url: null,
    redeem_urls: [badLan],
  }));
  await expect(createMobilePairingTicket('Desktop')).rejects.toThrow('Invalid pairing link');
});
