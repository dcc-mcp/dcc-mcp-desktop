import { afterEach, describe, expect, it, vi } from 'vitest';
import { BuddyClient } from './buddyClient';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('DCC Buddy daemon snapshots', () => {
  it('encodes the session filter and keeps valid sessions and ordered events from a mixed snapshot', async () => {
    const session = 'scene/one & two';
    const target = { app: 'Blender', pid: 42, hwnd: 80 };
    const events = [31, 32].map((seq) => ({
      seq,
      timestamp_ms: 1000 + seq,
      event: { type: 'status', session, status: 'busy' },
    }));
    const request = vi.fn().mockResolvedValue(Response.json({
      seq: 32,
      timestamp_ms: 1032,
      sessions: [
        { session, role: 'rig', status: 'busy', target, progress: 0, orav_phase: 'verify', orav_ok: false },
        null,
        { session: '' },
        { session: 'other', role: 'unknown', status: 'unknown' },
      ],
      recent_events: [events[0], { event: {} }, events[1]],
    }));
    vi.stubGlobal('fetch', request);

    const snapshot = await new BuddyClient('  ws://localhost:8080/  ').getSnapshot(session);
    expect(request).toHaveBeenCalledWith(
      'http://localhost:8080/v1/snapshot?session=scene%2Fone%20%26%20two',
      expect.objectContaining({ headers: { Accept: 'application/json' } }),
    );
    expect(snapshot.seq).toBe(32);
    expect(snapshot.sessions).toMatchObject([
      { session, label: session, role: 'rig', status: 'busy', target, progress: 0, orav_ok: false, orav_phase: 'verify' },
      { session: 'other', label: 'other', role: 'lead', status: 'idle' },
    ]);
    expect(snapshot.recent_events).toEqual(events);
  });

  it('distinguishes transport failure from an invalid snapshot', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json(null)));
    const client = new BuddyClient('localhost:8080');
    await expect(client.getSnapshot()).rejects.toThrow('Buddy snapshot HTTP 503');
    await expect(client.getSnapshot()).rejects.toThrow('Invalid agent-buddy snapshot payload');
  });
});
