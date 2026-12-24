import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { useEffect, useLayoutEffect } from 'react';
import type { CodexSettingsTabId } from './CodexSettingsWorkspace';

const pages = ['general', 'appearance', 'language', 'window', 'automations', 'computer'] as const satisfies readonly CodexSettingsTabId[];
type Page = typeof pages[number];
type Snapshot = { active: Page | 'outside'; revision: string };
type Action = { tab: Page | null; revision: string | null };
export type NavigationReply = { accepted: boolean; snapshot: Snapshot };
type Reply = (reply: NavigationReply) => void;

function isPage(value: string): value is Page {
  return pages.some((page) => page === value);
}

export class SettingsNavigation {
  private rail = '';
  private tab?: CodexSettingsTabId;
  private select?: (tab: Page) => void;
  private loaded?: Page;
  private revision = '';
  private pending?: { target: Page; reply: Reply; timer: ReturnType<typeof setTimeout> };

  get initialTab() { return this.pending?.target; }

  commitRail(rail: string) {
    if (rail !== this.rail) this.revision = '';
    this.rail = rail;
    this.settle();
  }

  commitTab(tab: CodexSettingsTabId, select: (tab: Page) => void) {
    if (tab !== this.tab) this.revision = '';
    this.tab = tab;
    this.select = select;
    this.settle();
    return () => {
      this.select = undefined;
      this.tab = undefined;
      this.revision = '';
    };
  }

  commitContent(page: Page) {
    this.loaded = page;
    this.settle();
    return () => { this.loaded = undefined; };
  }

  private snapshot(): Snapshot {
    const active = this.rail === 'settings' && this.tab && isPage(this.tab) ? this.tab : 'outside';
    this.revision ||= crypto.randomUUID();
    return { active, revision: this.revision };
  }

  private settle() {
    const request = this.pending;
    if (!request || this.rail !== 'settings' || this.tab !== request.target) return;
    if ((this.tab === 'computer' || this.tab === 'automations') && this.loaded !== this.tab) return;
    clearTimeout(request.timer);
    this.pending = undefined;
    request.reply({ accepted: true, snapshot: this.snapshot() });
  }

  handle(action: Action, open: () => void, reply: Reply) {
    const current = this.snapshot();
    const target = action.tab;
    if (!target || !isPage(target) || action.revision !== current.revision || this.pending) {
      reply({ accepted: false, snapshot: current });
      return;
    }
    this.pending = { target, reply, timer: setTimeout(() => { this.pending = undefined; }, 2800) };
    if (this.rail !== 'settings') open();
    else if (this.tab !== target) this.select?.(target);
    this.settle();
  }
}

export const cuaNavigation = new SettingsNavigation();

// Inside Suspense so loading placeholders cannot acknowledge a navigation.
export function CuaContentReady({ page }: { page: 'automations' | 'computer' }) {
  useLayoutEffect(() => cuaNavigation.commitContent(page), [page]);
  return null;
}

export function useCuaNavigation(rail: string, setRail: (rail: 'settings') => void) {
  useLayoutEffect(() => cuaNavigation.commitRail(rail), [rail]);
  useEffect(() => {
    if (!isTauri()) return;
    const view = getCurrentWebview();
    if (view.label !== 'main') return;
    let disposed = false;
    const listener = view.listen<{ nonce: string; issuedAt: number }>('dcc-buddy-cua-request', ({ payload }) => {
      const nonce = payload?.nonce;
      if (
        disposed ||
        typeof nonce !== 'string' ||
        nonce.length !== 36 ||
        typeof payload?.issuedAt !== 'number' ||
        Date.now() - payload.issuedAt > 3000
      ) return;
      void invoke<Action>('cua_navigation_claim', { nonce }).then((action) => {
        if (disposed) return;
        cuaNavigation.handle(action, () => setRail('settings'), (reply) => {
          void invoke('cua_navigation_reply', { nonce, ...reply }).catch(() => undefined);
        });
      }).catch(() => undefined);
    }).catch(() => undefined);
    return () => {
      disposed = true;
      void listener.then((off) => off?.());
    };
  }, [setRail]);
}
