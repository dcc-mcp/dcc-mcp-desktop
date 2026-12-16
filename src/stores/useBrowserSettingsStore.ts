import { create } from 'zustand';

const STORAGE_KEY = 'dcc.browserSettings.v1';

export interface BrowserSettingsState {
  /** Show the exact URL (scheme included) in the address bar even when unfocused. */
  showFullUrl: boolean;
  setShowFullUrl: (next: boolean) => void;
}

function readShowFullUrl(): boolean {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return false;
    return (JSON.parse(raw) as { showFullUrl?: unknown }).showFullUrl === true;
  } catch {
    return false;
  }
}

function persist(showFullUrl: boolean): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify({ showFullUrl }));
  } catch {
    // Storage can be unavailable (private mode / quota); the setting then lasts for the session.
  }
}

export const useBrowserSettingsStore = create<BrowserSettingsState>((set) => ({
  showFullUrl: readShowFullUrl(),
  setShowFullUrl: (next) => {
    persist(next);
    set({ showFullUrl: next });
  },
}));
