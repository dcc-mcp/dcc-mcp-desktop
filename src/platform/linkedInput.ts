import { useSyncExternalStore } from 'react';
import { currentLinkedDcc, linkedDcc, type LinkedDcc } from './linkedDcc.js';

export const workbenchParentOrigins = Object.freeze([
  'https://auroraview.localhost', 'https://dcc-assistant-preview.localhost',
] as const);

type Language = 'zh-CN' | 'en-US';
type LinkInput =
  | { action: 'revealFile'; path: string }
  | { action: 'selectObject'; scene: string; object: string };
interface Capabilities {
  readonly folder: boolean;
  readonly languages: readonly Language[];
  readonly links?: readonly LinkInput['action'][];
}
type Input =
  | LinkInput
  | { action: 'pickFolder' }
  | { action: 'start'; recordingId: string; language: Language }
  | { action: 'read' | 'finish' | 'cancel'; recordingId: string };

interface Speech {
  language: Language;
  signal: AbortSignal;
  onPreview: (text: string, partial: string) => void;
  onFinal: (text: string) => void;
  onCancel: () => void;
  onError: (code: string) => void;
}

interface DraftInput {
  readonly capabilities: Capabilities;
  pickFolder(): Promise<string | null>;
  startDictation(speech: Speech): { stop(): Promise<void> };
}

interface LinkControls {
  revealFile(path: string): Promise<void>;
  selectObject(scene: string, object: string): Promise<void>;
}

// Legacy draft providers have no links. A connected panel always supplies both
// methods and rejects any action absent from the bound native offer.
export type LinkedInput = DraftInput & (LinkControls | {
  readonly capabilities: { readonly links?: never };
  revealFile?: never;
  selectObject?: never;
});
type ConnectedInput = DraftInput & LinkControls;

const unavailable = () => new Error('Workbench input unavailable');
const listeners = new Set<() => void>();
let active: { input: ConnectedInput; current: () => boolean } | null = null;
let release: (() => void) | undefined;

function publish(connection: typeof active) {
  active = connection;
  for (const notify of listeners) notify();
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

/** Missing or invalid linkage must never fall through to web microphone capture. */
export function requiresLinkedInput() {
  return linkedDcc() !== undefined || (typeof window !== 'undefined' && !!window.parent && window.parent !== window);
}

export function currentLinkedInput(): LinkedInput | null {
  return active?.current() ? active.input : null;
}

export function useLinkedInput() {
  return useSyncExternalStore<LinkedInput | null>(subscribe, currentLinkedInput, () => null);
}

function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function subset<T extends string>(value: unknown, allowed: readonly T[]): readonly T[] | null {
  if (!Array.isArray(value) || value.length > allowed.length) return null;
  const items: T[] = [];
  for (const item of value) {
    if (!allowed.includes(item) || items.includes(item)) return null;
    items.push(item);
  }
  return Object.freeze(items);
}

function capabilities(value: unknown, app: string): Capabilities | null {
  if ((!exact(value, ['folder', 'languages']) && !exact(value, ['folder', 'languages', 'links'])) ||
      typeof value.folder !== 'boolean') return null;
  const languages = subset(value.languages, ['zh-CN', 'en-US']);
  if (!languages) return null;
  if (!Object.hasOwn(value, 'links')) return Object.freeze({ folder: value.folder, languages });
  const offered = subset(value.links, ['revealFile', 'selectObject']);
  if (!offered) return null;
  const links = app === 'maya' ? offered : Object.freeze(offered.filter(action => action !== 'selectObject'));
  return Object.freeze({ folder: value.folder, languages, links });
}

/** Check the literal path before any normalization, decoding or native access. */
function localFile(path: unknown): path is string {
  if (typeof path !== 'string' || path.length > 1024 || !/^[A-Za-z]:[\\/]/.test(path) ||
      (path.includes('/') && path.includes('\\')) ||
      /[:<>"'|?*\p{C}]|[^\S ]|%[\da-f]{2}|…/iu.test(path.slice(2)) ||
      new TextEncoder().encode(path).length > 1024) return false;
  return path.slice(3).split(/[\\/]/).every(part => !!part && !/^\s|[.\s]$/u.test(part) &&
    !/^(?:aux|nul|prn|con|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(part));
}

function savedScene(scene: unknown): scene is string {
  return localFile(scene) && /[^\\/]\.m[ab]$/i.test(scene);
}

function exactNode(object: unknown): object is string {
  // Only ASCII segments are valid, so the length is also the UTF-8 byte count.
  if (typeof object !== 'string' || object.length > 256) return false;
  const nodes = object.startsWith('|') ? object.slice(1).split('|') : [object];
  return nodes.every(node => node.split(':').every(part => /^[A-Za-z_][A-Za-z0-9_]*$/.test(part)));
}

/** Validate the original spelling before any Desktop path normalization. */
function folderChoice(value: unknown) {
  if (!exact(value, ['directory'])) throw unavailable();
  const path = value.directory;
  if (path === null) return null;
  if (typeof path !== 'string' || path.length > 4096 || !/^[A-Za-z]:[\\/]/.test(path) ||
      /[:<>"|?*\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(path.slice(2))) throw unavailable();
  for (const part of path.slice(3).split(/[\\/]/)) {
    if (!part || /[. ]$/.test(part) ||
        /^(?:aux|nul|prn|con|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part)) throw unavailable();
  }
  return path;
}

function speechResult(value: unknown, id: string) {
  const fields = ['recordingId', 'state', 'text', 'partial'];
  if ((!exact(value, fields) && !exact(value, [...fields, 'error'])) || value.recordingId !== id ||
      typeof value.state !== 'string' || !['starting', 'listening', 'finishing', 'ended', 'cancelled', 'error'].includes(value.state) ||
      typeof value.text !== 'string' || typeof value.partial !== 'string' ||
      value.text.length > 8192 || value.partial.length > 8192 ||
      ('error' in value && (typeof value.error !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(value.error)))) throw unavailable();
  return { state: value.state, text: value.text, partial: value.partial,
    error: typeof value.error === 'string' ? value.error : 'unavailable' };
}

function focused() {
  return document.visibilityState === 'visible' && document.hasFocus();
}

function activated() {
  return focused() && navigator.userActivation?.isActive === true;
}

/** One outstanding action. A finish drains the last result, a cancellation discards it. */
function dictate(speech: Speech, recordingId: string, lifetime: AbortSignal,
  request: (input: Input) => Promise<unknown>, releaseRecording: () => void) {
  let cancelled = false;
  let terminal = false;
  let finishing = false;
  let resume: (() => void) | undefined;
  const events = new AbortController();
  const options = { signal: events.signal };
  function cancel() {
    if (cancelled || terminal) return;
    cancelled = true;
    resume?.();
    speech.onCancel();
  }
  speech.signal.addEventListener('abort', cancel, options);
  lifetime.addEventListener('abort', cancel, options);
  window.addEventListener('blur', cancel, options);
  document.addEventListener('visibilitychange', () => { if (!focused()) cancel(); }, options);

  async function run() {
    let input: Input = { action: 'start', recordingId, language: speech.language };
    let finishSent = false;
    try {
      while (!cancelled) {
        const result = speechResult(await request(input), recordingId);
        if (cancelled || !focused()) return cancel();
        if (result.state === 'ended' || result.state === 'cancelled' || result.state === 'error') {
          terminal = true;
          if (result.state === 'ended') speech.onFinal(result.text);
          else if (result.state === 'cancelled') speech.onCancel();
          else speech.onError(result.error);
          return;
        }
        speech.onPreview(result.text, result.partial);
        if (cancelled) return;
        if (!finishing || finishSent) {
          await new Promise<void>(resolve => {
            const timer = setTimeout(resolve, 140);
            resume = () => { clearTimeout(timer); resolve(); };
          });
          resume = undefined;
        }
        if (finishing && !finishSent) {
          input = { action: 'finish', recordingId };
          finishSent = true;
        } else {
          input = { action: 'read', recordingId };
        }
      }
    } catch {
      // The error callback can synchronously abort its own draft.
      events.abort();
      if (!cancelled) speech.onError('unavailable');
    } finally {
      events.abort();
      if (!terminal && !lifetime.aborted) {
        try { await request({ action: 'cancel', recordingId }); } catch { /* Already revoked. */ }
      }
      releaseRecording();
    }
  }
  const done = run();
  return { stop: () => {
    if (!finishing) {
      finishing = true;
      resume?.();
    }
    return done;
  } };
}

/** The parent owns the native binding. No browser caller gets a generic request method. */
export function connectLinkedInput(panel: LinkedDcc) {
  const child = window;
  const parent = child.parent;
  const current = () => child === globalThis.window && child.parent === parent && child.top === parent &&
    currentLinkedDcc(panel, panel.origin);
  if (!parent || parent === child || !current() || typeof globalThis.crypto?.randomUUID !== 'function') return;
  release?.();
  const frameId = crypto.randomUUID();
  const identity = { version: 1, instanceId: panel.id, hostPid: panel.pid, frameId };
  let port: MessagePort | undefined;
  let disposed = false;
  let recording: string | undefined;
  let click: MouseEvent | undefined;
  let pending: {
    id: string;
    timer: ReturnType<typeof setTimeout>;
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
  } | undefined;
  const lifetime = new AbortController();
  const timeout = setTimeout(dispose, 15_000);

  // Keyboard activation of a native control also dispatches a trusted primary click.
  function captureClick(event: MouseEvent) {
    click = event.isTrusted && event.view === child && event.button === 0 && event.detail <= 1 &&
      !event.defaultPrevented && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey
      ? event : undefined;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimeout(timeout);
    child.removeEventListener('message', connected);
    child.removeEventListener('pagehide', dispose);
    child.removeEventListener('popstate', check);
    child.removeEventListener('click', captureClick, true);
    click = undefined;
    if (port && recording && !pending) {
      try {
        port.postMessage({ id: crypto.randomUUID(), input: { action: 'cancel', recordingId: recording } });
      } catch { /* The peer may already have closed the port. */ }
    }
    lifetime.abort();
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(unavailable());
      pending = undefined;
    }
    if (port) {
      port.onmessage = null;
      port.onmessageerror = null;
      port.removeEventListener('close', dispose);
      port.close();
      publish(null);
    }
    if (release === dispose) release = undefined;
  }

  function check() {
    if (!current()) dispose();
    return !disposed;
  }

  async function request(input: Input) {
    if (!check() || !port || pending) throw unavailable();
    const channel = port;
    const result = await new Promise<unknown>((resolve, reject) => {
      const id = crypto.randomUUID();
      const timer = setTimeout(dispose, input.action === 'pickFolder' ? 300_000 : 12_000);
      pending = { id, timer, resolve, reject };
      try { channel.postMessage({ id, input }); } catch { dispose(); }
    });
    if (!check()) throw unavailable();
    return result;
  }

  function reply(event: MessageEvent) {
    if (!check() || !event.isTrusted || !pending || event.data?.id !== pending.id) return;
    const wait = pending;
    pending = undefined;
    clearTimeout(wait.timer);
    const data: unknown = event.data;
    if (!event.ports.length && exact(data, ['id', 'ok', 'value']) && data.ok === true) wait.resolve(data.value);
    else wait.reject(unavailable());
  }

  function connected(event: MessageEvent) {
    if (!check() || port || !event.isTrusted || event.source !== parent ||
        !workbenchParentOrigins.some(origin => event.origin === origin)) return;
    const data: unknown = event.data;
    if (!exact(data, ['type', 'version', 'instanceId', 'hostPid', 'frameId', 'capabilities']) ||
        data.type !== 'dcc-buddy:workbench-connected' || data.version !== 1 ||
        data.instanceId !== panel.id || data.hostPid !== panel.pid || data.frameId !== frameId ||
        event.ports.length !== 1) return;
    const features = capabilities(data.capabilities, panel.app);
    if (!features) return;
    child.removeEventListener('message', connected);
    clearTimeout(timeout);
    port = event.ports[0];
    port.onmessage = reply;
    port.onmessageerror = dispose;
    port.addEventListener('close', dispose);
    if (features.links?.length) child.addEventListener('click', captureClick, true);
    const requireClick = (action: LinkInput['action']) => {
      // Transient user activation can outlive the dispatch. Spend the event once,
      // synchronously, before passing anything across the asynchronous port.
      const event = click;
      click = undefined;
      if (!event?.currentTarget || !features.links?.includes(action) || recording || pending ||
          !check() || !activated()) throw unavailable();
    };
    const input: ConnectedInput = Object.freeze({
      capabilities: features,
      async revealFile(path: string) {
        requireClick('revealFile');
        if (!localFile(path)) throw unavailable();
        const value = await request({ action: 'revealFile', path });
        if (!exact(value, ['action', 'revealed']) || value.action !== 'revealFile' ||
            value.revealed !== true) throw unavailable();
      },
      async selectObject(scene: string, object: string) {
        requireClick('selectObject');
        if (!savedScene(scene) || !exactNode(object)) throw unavailable();
        const value = await request({ action: 'selectObject', scene, object });
        if (!exact(value, ['action', 'selected']) || value.action !== 'selectObject' ||
            value.selected !== object) throw unavailable();
      },
      async pickFolder() {
        if (!features.folder || recording || !activated()) throw unavailable();
        return folderChoice(await request({ action: 'pickFolder' }));
      },
      startDictation(speech: Speech) {
        if (!check() || recording || pending || !features.languages.includes(speech.language) ||
            speech.signal.aborted || !activated()) throw unavailable();
        recording = crypto.randomUUID();
        return dictate(speech, recording, lifetime.signal, request, () => { recording = undefined; });
      },
    });
    publish({ input, current });
  }

  release = dispose;
  child.addEventListener('message', connected);
  child.addEventListener('pagehide', dispose);
  child.addEventListener('popstate', check);
  try {
    for (const origin of workbenchParentOrigins) {
      parent.postMessage({ type: 'dcc-buddy:workbench-connect', ...identity }, origin);
    }
  } catch {
    dispose();
  }
  return dispose;
}
