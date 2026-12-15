import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isTauriRuntime, runEmbeddedBrowserAgentOp } from '../api/workbenchCommands';
import {
  executeEmbeddedBrowserAgentOp,
  getEmbeddedBrowserAgentApi,
  registerEmbeddedBrowserHost,
  toBrowserBuddyDispatch,
} from './embeddedBrowserAgent';

vi.mock('../api/workbenchCommands', () => ({
  isTauriRuntime: vi.fn(() => false),
  runEmbeddedBrowserAgentOp: vi.fn(),
}));

describe('embeddedBrowserAgent', () => {
  beforeEach(() => {
    getEmbeddedBrowserAgentApi().clearHistory();
  });

  it('executes fill, click, scroll, and extract against a mounted embedded browser iframe with real DOM readback', async () => {
    let inputVal = '';
    let clicked = 0;
    let scrolledY = 0;

    const fakeInput = {
      tagName: 'INPUT',
      value: '',
      focus: vi.fn(),
      scrollIntoView: vi.fn(),
      getBoundingClientRect: () => ({ left: 40, top: 80, width: 220, height: 34 }),
      dispatchEvent: vi.fn((ev: { type: string }) => {
        if (ev.type === 'input') inputVal = fakeInput.value;
      }),
    };

    const fakeButton = {
      tagName: 'BUTTON',
      textContent: 'Run Pipeline',
      focus: vi.fn(),
      scrollIntoView: vi.fn(),
      getBoundingClientRect: () => ({ left: 280, top: 80, width: 120, height: 34 }),
      click: vi.fn(() => {
        clicked += 1;
        fakeResult.textContent = `Executed: ${inputVal} (#${clicked})`;
      }),
    };

    const fakeResult = {
      tagName: 'DIV',
      textContent: 'Idle',
    };

    const fakeDoc = {
      readyState: 'complete',
      title: 'DCC Browser Test Harness',
      body: { textContent: 'DCC Browser Test Harness' },
      documentElement: {
        scrollHeight: 1600,
        appendChild: vi.fn(),
      },
      activeElement: null,
      createElement: () => ({
        setAttribute: vi.fn(),
        style: {},
        remove: vi.fn(),
      }),
      querySelector: (sel: string) => {
        if (sel === '#prompt-input') return fakeInput;
        if (sel === '#run-btn') return fakeButton;
        if (sel === '#result-box') return fakeResult;
        return null;
      },
      querySelectorAll: (sel: string) =>
        sel === 'h1,h2,h3' ? [{ textContent: 'DCC Embedded Browser Sandbox' }] : [fakeInput, fakeButton],
      defaultView: null as unknown,
    };

    const fakeWin = {
      innerWidth: 800,
      innerHeight: 600,
      location: { href: 'http://127.0.0.1:4173/test-browser-page' },
      scrollY: 0,
      scrollBy: ({ top }: { top: number }) => {
        scrolledY += top;
        fakeWin.scrollY = scrolledY;
      },
      HTMLElement: Object,
      HTMLInputElement: { prototype: {} },
      HTMLTextAreaElement: { prototype: {} },
      Event: class {
        type: string;
        constructor(type: string) {
          this.type = type;
        }
      },
      KeyboardEvent: class {
        type: string;
        constructor(type: string) {
          this.type = type;
        }
      },
    };
    fakeDoc.defaultView = fakeWin;

    const fakeIframe = {
      src: 'http://127.0.0.1:4173/test-browser-page',
      contentDocument: fakeDoc,
      contentWindow: fakeWin,
    } as unknown as HTMLIFrameElement;

    const navigatedUrls: string[] = [];
    // Mirror the real host: navigation swaps in a new iframe (React key change)
    // rather than mutating the same element in place.
    let mountedIframe: HTMLIFrameElement = fakeIframe;
    const unregister = registerEmbeddedBrowserHost({
      getIframe: () => mountedIframe,
      getCurrentUrl: () => fakeWin.location.href,
      navigate: (url) => {
        navigatedUrls.push(url);
        fakeWin.location.href = url;
        mountedIframe = { ...fakeIframe, src: url } as HTMLIFrameElement;
      },
    });

    try {
      const api = getEmbeddedBrowserAgentApi();

      const navRes = await api.navigate('http://127.0.0.1:4173/test-browser-page');
      expect(navRes.ok).toBe(true);
      expect(navigatedUrls).toEqual(['http://127.0.0.1:4173/test-browser-page']);

      const fillRes = await api.fill('#prompt-input', 'Voxy Maya Rig');
      expect(fillRes.ok).toBe(true);
      expect(fillRes.value).toBe('Voxy Maya Rig');

      const clickRes = await api.click('#run-btn');
      expect(clickRes.ok).toBe(true);
      expect(clicked).toBe(1);

      const scrollRes = await api.scroll(240);
      expect(scrollRes.ok).toBe(true);
      expect(scrollRes.scrollY).toBe(240);

      const extractRes = await api.extract('#result-box');
      expect(extractRes.ok).toBe(true);
      expect(extractRes.text).toBe('Executed: Voxy Maya Rig (#1)');

      const missingRes = await executeEmbeddedBrowserAgentOp({ action: 'click', selector: '#does-not-exist' });
      expect(missingRes.ok).toBe(false);
      expect(missingRes.error).toContain('#does-not-exist');

      expect(api.getHistory().length).toBe(6);

      const dispatch = toBrowserBuddyDispatch({
        running: true,
        action: 'click',
        label: '点击 #run-btn',
        focusX: 0.4,
        focusY: 0.3,
        updatedAt: Date.now(),
        lastResult: null,
      });
      expect(dispatch?.dccApp).toBe('browser');
      expect(dispatch?.toolKind).toBe('cua');
      expect(dispatch?.impression).toBe('click');
    } finally {
      unregister();
    }
  });

  it('does not report success when navigation never swaps the stale iframe', async () => {
    const staleDoc = {
      readyState: 'complete',
      title: 'Old Page',
      body: { textContent: 'old' },
    };
    const staleIframe = {
      src: 'http://127.0.0.1:4173/old-page',
      contentDocument: staleDoc,
      contentWindow: { location: { href: 'http://127.0.0.1:4173/old-page' } },
    } as unknown as HTMLIFrameElement;
    // Host never swaps the frame after navigate — the target page is not loaded.
    const unregister = registerEmbeddedBrowserHost({
      getIframe: () => staleIframe,
      getCurrentUrl: () => 'http://127.0.0.1:4173/old-page',
      navigate: () => undefined,
    });
    try {
      const result = await executeEmbeddedBrowserAgentOp({
        action: 'navigate',
        url: 'http://127.0.0.1:4173/new-page',
      });
      expect(result.ok).toBe(false);
      expect(result.error).toContain('did not load');
    } finally {
      unregister();
    }
  }, 6000);

  it('accepts a same-URL navigate without requiring an iframe swap', async () => {
    const target = 'http://127.0.0.1:4173/same-page';
    const doc = {
      readyState: 'complete',
      title: 'Same Page',
      body: { textContent: 'same' },
    };
    // Host preserves the iframe key for the same destination; only src is set
    // while the document is already committed at the target location.
    const iframe = {
      src: target,
      contentDocument: doc,
      contentWindow: { location: { href: target } },
    } as unknown as HTMLIFrameElement;
    const unregister = registerEmbeddedBrowserHost({
      getIframe: () => iframe,
      getCurrentUrl: () => target,
      navigate: () => undefined,
    });
    try {
      const result = await executeEmbeddedBrowserAgentOp({ action: 'navigate', url: target });
      expect(result.ok).toBe(true);
      expect(result.url).toBe(target);
      expect(result.title).toBe('Same Page');
    } finally {
      unregister();
    }
  }, 6000);

  it('rejects an about:blank frame whose src matches the target but is not committed', async () => {
    const target = 'http://127.0.0.1:4173/pending-page';
    const blankIframe = {
      src: target,
      contentDocument: { readyState: 'complete', title: '', body: { textContent: '' } },
      contentWindow: { location: { href: 'about:blank' } },
    } as unknown as HTMLIFrameElement;
    const unregister = registerEmbeddedBrowserHost({
      getIframe: () => blankIframe,
      getCurrentUrl: () => 'about:blank',
      navigate: () => undefined,
    });
    try {
      const result = await executeEmbeddedBrowserAgentOp({ action: 'navigate', url: target });
      expect(result.ok).toBe(false);
    } finally {
      unregister();
    }
  }, 6000);

  describe('native op readiness (Tauri)', () => {
    beforeEach(() => {
      vi.mocked(isTauriRuntime).mockReturnValue(true);
      vi.mocked(runEmbeddedBrowserAgentOp).mockReset();
    });

    it('retries while the native child reports it is not mounted', async () => {
      vi.mocked(runEmbeddedBrowserAgentOp)
        .mockResolvedValueOnce({ ok: false, action: 'status', error: 'embedded_standard_browser is not mounted' })
        .mockResolvedValueOnce({ ok: true, action: 'status' });
      const result = await executeEmbeddedBrowserAgentOp({ action: 'status' });
      expect(result.ok).toBe(true);
      expect(runEmbeddedBrowserAgentOp).toHaveBeenCalledTimes(2);
      vi.mocked(isTauriRuntime).mockReturnValue(false);
    });

    it('does not retry an unrelated failure', async () => {
      vi.mocked(runEmbeddedBrowserAgentOp)
        .mockResolvedValueOnce({ ok: false, action: 'status', error: 'some other error' });
      const result = await executeEmbeddedBrowserAgentOp({ action: 'status' });
      expect(result.ok).toBe(false);
      expect(runEmbeddedBrowserAgentOp).toHaveBeenCalledTimes(1);
      vi.mocked(isTauriRuntime).mockReturnValue(false);
    });
  });
});
