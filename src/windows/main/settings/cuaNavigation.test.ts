import { describe, expect, it, vi } from 'vitest';
import { SettingsNavigation } from './cuaNavigation';

function state(nav: SettingsNavigation) {
  const reply = vi.fn();
  nav.handle({ tab: null, revision: null }, vi.fn(), reply);
  return reply.mock.calls[0][0].snapshot;
}

describe('DCC Buddy semantic navigation', () => {
  it.each(['general', 'appearance', 'language', 'window', 'automations', 'computer'] as const)(
    'opens %s from outside and waits for layout', (tab) => {
      const nav = new SettingsNavigation();
      nav.commitRail('home');
      const before = state(nav);
      expect(before.active).toBe('outside');
      const open = vi.fn();
      const reply = vi.fn();
      nav.handle({ tab, revision: before.revision }, open, reply);
      expect(open).toHaveBeenCalledOnce();
      expect(nav.initialTab).toBe(tab);
      nav.commitTab(tab, vi.fn());
      expect(reply).not.toHaveBeenCalled();
      nav.commitRail('settings');
      if (tab === 'computer' || tab === 'automations') {
        expect(reply).not.toHaveBeenCalled();
        nav.commitContent(tab);
      }
      expect(reply).toHaveBeenCalledExactlyOnceWith({ accepted: true, snapshot: state(nav) });
      expect(state(nav).active).toBe(tab);
      expect(state(nav).revision).not.toBe(before.revision);
      expect(nav.initialTab).toBeUndefined();
    },
  );

  it.each(['computer', 'automations'] as const)(
    'acknowledges selected %s only after its content commits, including after suspension',
    (tab) => {
      const nav = new SettingsNavigation();
      const select = vi.fn();
      const open = vi.fn();
      nav.commitRail('settings');
      nav.commitTab(tab, select);
      const before = state(nav);
      expect(before.active).toBe(tab);
      const action = { tab, revision: before.revision };

      for (let attempt = 0; attempt < 2; attempt++) {
        const reply = vi.fn();
        nav.handle(action, open, reply);
        expect(reply).not.toHaveBeenCalled();
        const unload = nav.commitContent(tab);
        expect(reply).toHaveBeenCalledExactlyOnceWith({ accepted: true, snapshot: before });

        const ready = vi.fn();
        nav.handle(action, open, ready);
        expect(ready).toHaveBeenCalledExactlyOnceWith({ accepted: true, snapshot: before });
        unload();
      }
      expect(open).not.toHaveBeenCalled();
      expect(select).not.toHaveBeenCalled();
    },
  );

  it('uses mounted selection and rejects stale revisions after manual round trips', () => {
    const nav = new SettingsNavigation();
    const select = vi.fn();
    const open = vi.fn();
    const reply = vi.fn();
    nav.commitRail('settings');
    nav.commitTab('general', select);
    const { revision } = state(nav);
    nav.handle({ tab: 'window', revision }, open, reply);
    expect(select).toHaveBeenCalledWith('window');
    expect(reply).not.toHaveBeenCalled();
    nav.commitTab('window', select);
    expect(reply).toHaveBeenCalledExactlyOnceWith({ accepted: true, snapshot: state(nav) });
    nav.commitTab('general', select);
    nav.handle({ tab: 'language', revision }, open, reply);
    expect(select).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
    expect(state(nav).revision).not.toBe(revision);
  });

  it('redacts unrelated settings and rejects unsupported targets', () => {
    const nav = new SettingsNavigation();
    const select = vi.fn();
    nav.commitRail('settings');
    nav.commitTab('debug', select);
    const before = state(nav);
    expect(before.active).toBe('outside');
    nav.handle({ tab: 'debug' as never, revision: before.revision }, vi.fn(), vi.fn());
    expect(select).not.toHaveBeenCalled();
    expect(state(nav)).toEqual(before);
  });

  it('returns an explicit rejection for stale actions even when the current tab matches', () => {
    const nav = new SettingsNavigation();
    nav.commitRail('settings');
    nav.commitTab('computer', vi.fn());
    const before = state(nav);
    const rejected = vi.fn();
    nav.handle({ tab: 'computer', revision: 'stale-revision' }, vi.fn(), rejected);
    expect(rejected).toHaveBeenCalledExactlyOnceWith({ accepted: false, snapshot: before });
  });
});
