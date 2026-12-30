import { act, createElement, useRef } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { attachmentBatch, hasAttachmentFiles, type AttachmentBatch } from '../vendor/conversation/attachment-files.js';
import { useAttachmentDropZone } from '../vendor/conversation/AttachmentDropZone.js';

vi.mock('../vendor/conversation/attachment-files.js', () => ({
  attachmentBatch: vi.fn(),
  attachmentFiles: vi.fn(() => []),
  hasAttachmentFiles: vi.fn(() => true),
}));

const mockBatch = vi.mocked(attachmentBatch);
const mockHasFiles = vi.mocked(hasAttachmentFiles);

function makeZone() {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const doc = {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    defaultView: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
  };
  const zone = {
    ownerDocument: doc,
    contains: () => false,
    addEventListener: (type: string, fn: (event: unknown) => void, options?: { signal?: AbortSignal }) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
      options?.signal?.addEventListener('abort', () => set!.delete(fn), { once: true });
    },
  };
  const emitDrop = () => {
    const event = {
      type: 'drop',
      target: { closest: () => null },
      dataTransfer: { dropEffect: '' },
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    for (const fn of [...(listeners.get('drop') ?? [])]) fn(event);
  };
  return { zone, emitDrop };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

let tree: ReturnType<typeof create> | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mockHasFiles.mockReturnValue(true);
});

afterEach(() => {
  act(() => { tree?.unmount(); });
  tree = undefined;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function Harness(props: {
  zone: unknown;
  enabled: boolean;
  owner: string;
  onFiles: (files: File[]) => void;
  onUnavailable: () => void;
}) {
  const ref = useRef<HTMLElement | null>(props.zone as HTMLElement);
  useAttachmentDropZone(ref, props);
  return null;
}

function renderHook(zone: unknown, props: {
  enabled: boolean;
  owner: string;
  onFiles: (files: File[]) => void;
  onUnavailable: () => void;
}) {
  act(() => {
    const el = createElement(Harness, { zone, ...props });
    if (tree) tree.update(el);
    else tree = create(el);
  });
}

it('keeps an accepted async drop alive across a temporary enabled toggle for the same draft', async () => {
  const { zone, emitDrop } = makeZone();
  const pending = deferred<AttachmentBatch>();
  mockBatch.mockReturnValueOnce(pending.promise);
  const onFiles = vi.fn();
  const onUnavailable = vi.fn();
  const file = new File(['hello'], 'drop-a.txt', { type: 'text/plain' });

  renderHook(zone, { enabled: true, owner: 'draft-1', onFiles, onUnavailable });
  act(() => { emitDrop(); });

  // Simulate another attachment starting to read (temporarily disables drop zone).
  renderHook(zone, { enabled: false, owner: 'draft-1', onFiles, onUnavailable });
  renderHook(zone, { enabled: true, owner: 'draft-1', onFiles, onUnavailable });

  await act(async () => {
    pending.resolve({ files: [file], unavailable: 0 });
    await pending.promise;
  });

  expect(onFiles).toHaveBeenCalledExactlyOnceWith([file]);
  expect(onUnavailable).not.toHaveBeenCalled();
});

it('reports unavailable when delivery is no longer permitted for the unchanged draft', async () => {
  const { zone, emitDrop } = makeZone();
  const pending = deferred<AttachmentBatch>();
  mockBatch.mockReturnValueOnce(pending.promise);
  const onFiles = vi.fn();
  const onUnavailable = vi.fn();
  const file = new File(['hello'], 'drop-a.txt', { type: 'text/plain' });

  renderHook(zone, { enabled: true, owner: 'draft-1', onFiles, onUnavailable });
  act(() => { emitDrop(); });

  renderHook(zone, { enabled: false, owner: 'draft-1', onFiles, onUnavailable });

  await act(async () => {
    pending.resolve({ files: [file], unavailable: 0 });
    await pending.promise;
  });

  expect(onFiles).not.toHaveBeenCalled();
  expect(onUnavailable).toHaveBeenCalledTimes(1);
});

it('cancels a pending async drop on owner change or unmount', async () => {
  const { zone, emitDrop } = makeZone();
  const pendingOwner = deferred<AttachmentBatch>();
  mockBatch.mockReturnValueOnce(pendingOwner.promise);
  const onFiles = vi.fn();
  const onUnavailable = vi.fn();
  const file = new File(['hello'], 'drop-a.txt', { type: 'text/plain' });

  renderHook(zone, { enabled: true, owner: 'draft-1', onFiles, onUnavailable });
  act(() => { emitDrop(); });
  renderHook(zone, { enabled: true, owner: 'draft-2', onFiles, onUnavailable });

  await act(async () => {
    pendingOwner.resolve({ files: [file], unavailable: 0 });
    await pendingOwner.promise;
  });

  expect(onFiles).not.toHaveBeenCalled();
  expect(onUnavailable).not.toHaveBeenCalled();

  const pendingUnmount = deferred<AttachmentBatch>();
  mockBatch.mockReturnValueOnce(pendingUnmount.promise);
  act(() => { emitDrop(); });
  act(() => { tree?.unmount(); tree = undefined; });

  await act(async () => {
    pendingUnmount.resolve({ files: [file], unavailable: 0 });
    await pendingUnmount.promise;
  });

  expect(onFiles).not.toHaveBeenCalled();
  expect(onUnavailable).not.toHaveBeenCalled();
});
