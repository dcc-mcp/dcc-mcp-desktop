/**
 * Unified Agent Controller for the Built-in Standard Browser (`StandardBrowserSurface`).
 *
 * Bridges AI agents, CueMesh tool dispatches, and automated verification scripts
 * (`window.__DCC_EMBEDDED_BROWSER__`) directly into:
 * 1. Tauri v2 Native Child WebView2 (`embedded_browser_agent_op` Rust command)
 * 2. Web / Dev / Headless CDP iframe preview (`iframeRef.contentDocument`)
 *
 * Every operation emits live Agent Buddy visual state (`activeBuddyDispatches`)
 * and structured telemetry spans (`window.__DCC_TELEMETRY__`) with real DOM readback.
 */

import { useSyncExternalStore } from 'react';
import {
  isTauriRuntime,
  runEmbeddedBrowserAgentOp,
  type EmbeddedBrowserAgentOp,
  type EmbeddedBrowserAgentResult,
} from '../api/workbenchCommands';
import type { ActiveBuddyDispatch } from './buddyDispatchBridge';
import { endSpan, logTelemetry, startSpan } from './telemetryLogger';

export interface EmbeddedBrowserHostAdapter {
  getIframe: () => HTMLIFrameElement | null;
  getCurrentUrl: () => string;
  navigate: (url: string) => void;
}

export interface EmbeddedBrowserAgentActivity {
  running: boolean;
  action: string;
  label: string;
  selector?: string;
  url?: string;
  focusX: number;
  focusY: number;
  updatedAt: number;
  lastResult: EmbeddedBrowserAgentResult | null;
}

export interface EmbeddedBrowserAgentLogEntry {
  seq: number;
  ts: string;
  op: EmbeddedBrowserAgentOp;
  result: EmbeddedBrowserAgentResult;
  durationMs: number;
}

let activeHost: EmbeddedBrowserHostAdapter | null = null;
let opCounter = 0;
let idleClearTimer: ReturnType<typeof setTimeout> | null = null;
const opHistory: EmbeddedBrowserAgentLogEntry[] = [];
const listeners = new Set<() => void>();

let agentActivity: EmbeddedBrowserAgentActivity = {
  running: false,
  action: '',
  label: '',
  focusX: 0.56,
  focusY: 0.42,
  updatedAt: 0,
  lastResult: null,
};

function notifyListeners() {
  for (const listener of listeners) {
    listener();
  }
}

function updateActivity(patch: Partial<EmbeddedBrowserAgentActivity>) {
  agentActivity = {
    ...agentActivity,
    ...patch,
    updatedAt: Date.now(),
  };
  notifyListeners();
}

export function registerEmbeddedBrowserHost(host: EmbeddedBrowserHostAdapter): () => void {
  activeHost = host;
  return () => {
    if (activeHost === host) {
      activeHost = null;
    }
  };
}

const EMBEDDED_BROWSER_NOT_MOUNTED = 'is not mounted';

/**
 * Dispatch a native op, retrying while the child WebView2 reports it is not
 * mounted. React host registration is not a readiness signal: the native child
 * is created asynchronously and can lag the component mount. The "not mounted"
 * branch is an early return with no side effects, so re-sending is safe; each
 * attempt's success is its own confirmation, not a correction of a past failure.
 */
async function runNativeOpWhenReady(
  op: EmbeddedBrowserAgentOp,
  timeoutMs = 3000,
): Promise<EmbeddedBrowserAgentResult> {
  const start = Date.now();
  let result = await runEmbeddedBrowserAgentOp(op);
  while (
    !result.ok &&
    result.error?.includes(EMBEDDED_BROWSER_NOT_MOUNTED) &&
    Date.now() - start < timeoutMs
  ) {
    await new Promise((resolve) => setTimeout(resolve, 80));
    result = await runEmbeddedBrowserAgentOp(op);
  }
  return result;
}

export function useEmbeddedBrowserAgentState(): EmbeddedBrowserAgentActivity {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => agentActivity,
    () => agentActivity,
  );
}

export function toBrowserBuddyDispatch(
  activity: EmbeddedBrowserAgentActivity,
): ActiveBuddyDispatch | null {
  if (!activity.running && !activity.label) return null;
  const age = Date.now() - activity.updatedAt;
  if (!activity.running && age > 2200) return null;
  const impression =
    activity.action === 'fill' || activity.action === 'press'
      ? 'type'
      : activity.action === 'scroll'
        ? 'scroll'
        : activity.action === 'extract' || activity.action === 'status'
          ? 'extract'
          : activity.action === 'navigate'
            ? 'web'
            : 'click';
  return {
    sessionId: 'embedded-browser-agent',
    toolId: 'embedded-browser-agent',
    toolName: `browser_${activity.action || 'control'}`,
    toolKind: 'cua',
    role: 'lead',
    dccApp: 'browser',
    skin: 'fold',
    gesture: activity.action === 'fill' ? 'type' : 'click',
    label: activity.label || `Browser · ${activity.action}`,
    status: activity.running
      ? 'running'
      : activity.lastResult?.ok === false
        ? 'failed'
        : 'done',
    focusX: activity.focusX,
    focusY: activity.focusY,
    impression,
    clickRay: activity.action === 'click' || activity.action === 'fill',
    startedAt: activity.updatedAt,
    updatedAt: activity.updatedAt,
  };
}

function describeOp(op: EmbeddedBrowserAgentOp): string {
  if (op.label) return op.label;
  switch (op.action) {
    case 'navigate':
      return `打开网页 ${(op.url || '').replace(/^https?:\/\//i, '').slice(0, 28)}`;
    case 'click':
      return `点击 ${op.selector || '目标元素'}`;
    case 'fill':
      return `填写 ${op.selector || '输入框'}`;
    case 'press':
      return `按键 ${op.key || 'Enter'}`;
    case 'scroll':
      return `滚动页面 ${op.deltaY ?? 320}px`;
    case 'highlight':
      return `聚焦标注 ${op.selector || '元素'}`;
    case 'extract':
      return `读取页面内容${op.selector ? ` (${op.selector})` : ''}`;
    default:
      return '检查内置浏览器状态';
  }
}

async function waitForIframeReady(
  getIframe: () => HTMLIFrameElement | null,
  expectedUrlPart?: string,
  timeoutMs = 5000,
  previousIframe?: HTMLIFrameElement | null,
): Promise<HTMLIFrameElement | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const iframe = getIframe();
    if (iframe) {
      try {
        const doc = iframe.contentDocument;
        // Only the committed document location marks a page as loaded. `iframe.src`
        // is set when navigation is requested, before the document commits, and
        // `about:blank` is the initial placeholder — neither counts as success.
        const href = iframe.contentWindow?.location?.href || '';
        const isBlank = !href || href === 'about:blank';
        const urlOk = !expectedUrlPart || (!isBlank && href.includes(expectedUrlPart));
        const loaded = Boolean(doc && doc.readyState !== 'loading' && doc.body);
        // Accept any loaded frame whose committed URL matches the destination,
        // whether the host swapped it or kept the same key (same-URL navigate).
        // A frame still showing the previous page fails urlOk and keeps waiting.
        if (loaded && urlOk) {
          return iframe;
        }
      } catch {
        // Cross-origin frame cannot be inspected. Only a freshly swapped frame
        // is trustworthy; an unchanged frame's target cannot be verified.
        if (iframe !== previousIframe) return iframe;
      }
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  // Timed out: do not fall back to a frame whose committed URL never matched.
  // Callers report an explicit failure instead of reading a stale document.
  return null;
}

function highlightElementInDoc(doc: Document, el: Element, label: string): { nx: number; ny: number } {
  let nx = 0.54;
  let ny = 0.44;
  try {
    if ('scrollIntoView' in el) {
      (el as HTMLElement).scrollIntoView({ behavior: 'instant', block: 'center' });
    }
    const r = el.getBoundingClientRect();
    const vw = doc.defaultView?.innerWidth || 800;
    const vh = doc.defaultView?.innerHeight || 600;
    if (vw > 0 && vh > 0) {
      nx = Math.max(0.08, Math.min(0.92, (r.left + r.width / 2) / vw));
      ny = Math.max(0.1, Math.min(0.9, (r.top + r.height / 2) / vh));
    }
    const ring = doc.createElement('div');
    ring.setAttribute('data-dcc-agent-cue', 'true');
    ring.style.cssText =
      'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #16B9E6;background:rgba(22,185,230,0.14);border-radius:6px;transition:opacity 300ms ease;';
    ring.style.left = `${Math.max(0, r.left - 3)}px`;
    ring.style.top = `${Math.max(0, r.top - 3)}px`;
    ring.style.width = `${Math.max(12, r.width + 6)}px`;
    ring.style.height = `${Math.max(12, r.height + 6)}px`;
    doc.documentElement.appendChild(ring);
    setTimeout(() => {
      ring.style.opacity = '0';
    }, 800);
    setTimeout(() => {
      ring.remove();
    }, 1150);
    void label;
  } catch {
    // Non-fatal cue error
  }
  return { nx, ny };
}

async function executeInIframe(
  op: EmbeddedBrowserAgentOp,
): Promise<{ result: EmbeddedBrowserAgentResult; focus?: { nx: number; ny: number } }> {
  if (op.action === 'navigate') {
    const targetUrl = (op.url || '').trim();
    if (!targetUrl) {
      return { result: { ok: false, action: 'navigate', error: 'url is required' } };
    }
    // Capture the outgoing frame before requesting navigation so the readiness
    // wait can require the host to swap in a new frame for the target page.
    const previousIframe = activeHost?.getIframe() ?? null;
    if (activeHost) {
      activeHost.navigate(targetUrl);
    } else {
      const { useWorkbenchStore } = await import('../stores/useWorkbenchStore');
      useWorkbenchStore.getState().openBrowserTab(targetUrl, targetUrl.replace(/^https?:\/\//i, '').slice(0, 28));
    }
    const urlPathHint = (() => {
      try {
        return new URL(targetUrl).pathname;
      } catch {
        return targetUrl;
      }
    })();
    const iframe = await waitForIframeReady(
      () => activeHost?.getIframe() ?? null,
      urlPathHint,
      5000,
      previousIframe,
    );
    if (!iframe) {
      return {
        result: { ok: false, action: 'navigate', error: `browser did not load ${targetUrl}` },
      };
    }
    let title = '';
    let resolvedUrl = targetUrl;
    try {
      title = iframe.contentDocument?.title || '';
      resolvedUrl = iframe.contentWindow?.location?.href || targetUrl;
    } catch {
      // Cross-origin frame
    }
    return { result: { ok: true, action: 'navigate', url: resolvedUrl, title } };
  }

  const iframe = await waitForIframeReady(() => activeHost?.getIframe() ?? null, undefined, 3000);
  if (!iframe) {
    return {
      result: {
        ok: false,
        action: op.action,
        error: 'Embedded browser iframe is not mounted. Call navigate(url) first.',
      },
    };
  }

  let doc: Document | null = null;
  let win: Window | null = null;
  try {
    doc = iframe.contentDocument;
    win = iframe.contentWindow;
  } catch {
    return {
      result: {
        ok: false,
        action: op.action,
        url: activeHost?.getCurrentUrl(),
        error: 'Cross-origin iframe DOM access blocked in web preview (use Tauri Desktop WebView2).',
      },
    };
  }
  if (!doc || !win) {
    return { result: { ok: false, action: op.action, error: 'Iframe document unavailable' } };
  }

  const sel = op.selector || '';
  const el = sel ? doc.querySelector(sel) : null;
  if ((op.action === 'click' || op.action === 'fill' || op.action === 'highlight') && !el) {
    return {
      result: {
        ok: false,
        action: op.action,
        selector: sel,
        url: win.location.href,
        title: doc.title,
        error: `Element not found: ${sel}`,
      },
    };
  }

  const winWithCtors = win as Window & {
    HTMLElement?: typeof HTMLElement;
    HTMLInputElement?: typeof HTMLInputElement;
    HTMLTextAreaElement?: typeof HTMLTextAreaElement;
    Event?: typeof Event;
    KeyboardEvent?: typeof KeyboardEvent;
  };
  const EventCtor = winWithCtors.Event || Event;
  const KeyboardEventCtor = winWithCtors.KeyboardEvent || KeyboardEvent;

  if (op.action === 'click' && el) {
    const focus = highlightElementInDoc(doc, el, describeOp(op));
    if (typeof (el as HTMLElement).click === 'function') {
      (el as HTMLElement).focus?.();
      (el as HTMLElement).click();
    }
    return {
      focus,
      result: {
        ok: true,
        action: 'click',
        selector: sel,
        tag: el.tagName,
        text: (el.textContent || '').trim().slice(0, 240),
        url: win.location.href,
        title: doc.title,
      },
    };
  }

  if (op.action === 'fill' && el) {
    const focus = highlightElementInDoc(doc, el, describeOp(op));
    const val = op.text ?? '';
    const inputEl = el as HTMLInputElement | HTMLTextAreaElement;
    inputEl.focus?.();
    const proto =
      el.tagName === 'TEXTAREA'
        ? winWithCtors.HTMLTextAreaElement?.prototype
        : winWithCtors.HTMLInputElement?.prototype;
    const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : undefined;
    if (setter) setter.call(inputEl, val);
    else inputEl.value = val;
    inputEl.dispatchEvent(new EventCtor('input', { bubbles: true }));
    inputEl.dispatchEvent(new EventCtor('change', { bubbles: true }));
    return {
      focus,
      result: {
        ok: true,
        action: 'fill',
        selector: sel,
        value: inputEl.value,
        url: win.location.href,
        title: doc.title,
      },
    };
  }

  if (op.action === 'press') {
    const target = el || doc.activeElement || doc.body;
    const key = op.key || 'Enter';
    target.dispatchEvent(new KeyboardEventCtor('keydown', { key, bubbles: true }));
    target.dispatchEvent(new KeyboardEventCtor('keyup', { key, bubbles: true }));
    return {
      result: {
        ok: true,
        action: 'press',
        url: win.location.href,
        title: doc.title,
      },
    };
  }

  if (op.action === 'scroll') {
    const dy = typeof op.deltaY === 'number' ? op.deltaY : 320;
    win.scrollBy({ top: dy, behavior: 'instant' });
    return {
      result: {
        ok: true,
        action: 'scroll',
        scrollY: Math.round(win.scrollY),
        scrollHeight: doc.documentElement.scrollHeight,
        url: win.location.href,
        title: doc.title,
      },
    };
  }

  if (op.action === 'highlight' && el) {
    const focus = highlightElementInDoc(doc, el, describeOp(op));
    return {
      focus,
      result: {
        ok: true,
        action: 'highlight',
        selector: sel,
        url: win.location.href,
        title: doc.title,
      },
    };
  }

  const node = el || doc.body;
  const text = ((node && (node.textContent || '')) || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
  const headings = Array.from(doc.querySelectorAll('h1,h2,h3'))
    .slice(0, 8)
    .map((h) => (h.textContent || '').trim())
    .filter(Boolean);
  const interactiveCount = doc.querySelectorAll('a,button,input,textarea,select,[role="button"]').length;
  return {
    result: {
      ok: true,
      action: op.action,
      selector: sel || null,
      url: win.location.href,
      title: doc.title,
      text,
      headings,
      interactiveCount,
      scrollY: Math.round(win.scrollY),
    },
  };
}

export async function executeEmbeddedBrowserAgentOp(
  op: EmbeddedBrowserAgentOp,
): Promise<EmbeddedBrowserAgentResult> {
  if (idleClearTimer) {
    clearTimeout(idleClearTimer);
    idleClearTimer = null;
  }

  const label = describeOp(op);
  const span = startSpan({
    category: 'ui',
    name: `embedded_browser.${op.action}`,
    meta: {
      selector: op.selector,
      url: op.url,
    },
  });

  // Ensure a browser tab is open when navigating (lazy-import store to keep main.tsx cold-start light)
  if (op.action === 'navigate' && op.url && !activeHost) {
    const { useWorkbenchStore } = await import('../stores/useWorkbenchStore');
    useWorkbenchStore
      .getState()
      .openBrowserTab(op.url, op.url.replace(/^https?:\/\//i, '').slice(0, 28));
  }

  updateActivity({
    running: true,
    action: op.action,
    label,
    selector: op.selector,
    url: op.url || activeHost?.getCurrentUrl(),
  });

  const startedAt = performance.now();
  let result: EmbeddedBrowserAgentResult;
  let focus: { nx: number; ny: number } | undefined;

  try {
    if (isTauriRuntime()) {
      // Sync the omnibox URL when a host is registered, then dispatch to the
      // native child. runNativeOpWhenReady retries while the child reports it
      // is not mounted, which is the real cold-start readiness signal.
      if (op.action === 'navigate' && op.url && activeHost) {
        activeHost.navigate(op.url);
      }
      result = await runNativeOpWhenReady(op);
    } else {
      const outcome = await executeInIframe(op);
      result = outcome.result;
      focus = outcome.focus;
    }
  } catch (err) {
    result = {
      ok: false,
      action: op.action,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const durationMs = Math.round((performance.now() - startedAt) * 10) / 10;
  endSpan(span.spanId, {
    status: result.ok ? 'ok' : 'error',
    meta: { url: result.url, error: result.error },
  });
  logTelemetry({
    category: 'ui',
    level: result.ok ? 'info' : 'warn',
    action: `embedded_browser.${op.action}`,
    durationMs,
    ok: result.ok,
    meta: { selector: op.selector, url: result.url, error: result.error },
  });

  opCounter += 1;
  opHistory.push({
    seq: opCounter,
    ts: new Date().toISOString(),
    op,
    result,
    durationMs,
  });
  if (opHistory.length > 100) opHistory.shift();

  updateActivity({
    running: false,
    action: op.action,
    label,
    url: result.url || op.url || activeHost?.getCurrentUrl(),
    focusX: focus?.nx ?? agentActivity.focusX,
    focusY: focus?.ny ?? agentActivity.focusY,
    lastResult: result,
  });

  idleClearTimer = setTimeout(() => {
    updateActivity({ running: false, label: '', action: '' });
  }, 2400);

  return result;
}

export function getEmbeddedBrowserAgentApi() {
  return {
    execute: (op: EmbeddedBrowserAgentOp) => executeEmbeddedBrowserAgentOp(op),
    navigate: (url: string, label?: string) =>
      executeEmbeddedBrowserAgentOp({ action: 'navigate', url, label }),
    click: (selector: string, label?: string) =>
      executeEmbeddedBrowserAgentOp({ action: 'click', selector, label }),
    fill: (selector: string, text: string, label?: string) =>
      executeEmbeddedBrowserAgentOp({ action: 'fill', selector, text, label }),
    press: (key: string, selector?: string) =>
      executeEmbeddedBrowserAgentOp({ action: 'press', key, selector }),
    scroll: (deltaY = 320) => executeEmbeddedBrowserAgentOp({ action: 'scroll', deltaY }),
    highlight: (selector: string, label?: string) =>
      executeEmbeddedBrowserAgentOp({ action: 'highlight', selector, label }),
    extract: (selector?: string) => executeEmbeddedBrowserAgentOp({ action: 'extract', selector }),
    status: () => executeEmbeddedBrowserAgentOp({ action: 'status' }),
    getState: () => ({ ...agentActivity, hostMounted: Boolean(activeHost) }),
    getHistory: () => [...opHistory],
    clearHistory: () => {
      opHistory.length = 0;
    },
  };
}

export function installEmbeddedBrowserAgentGlobal(): void {
  if (typeof window === 'undefined') return;
  (window as unknown as Record<string, unknown>).__DCC_EMBEDDED_BROWSER__ =
    getEmbeddedBrowserAgentApi();
}
