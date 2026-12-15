import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  executeEmbeddedBrowserAgentOp,
  getEmbeddedBrowserAgentApi,
  registerEmbeddedBrowserHost,
  toBrowserBuddyDispatch,
} from './embeddedBrowserAgent';

vi.mock('../api/workbenchCommands', () => ({
  isTauriRuntime: () => false,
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
});
