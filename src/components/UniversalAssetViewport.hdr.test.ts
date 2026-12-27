import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoadedWorkspaceFile } from '../types/workbench';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const textureDispose = vi.fn();
const rendererDispose = vi.fn();
const geomDispose = vi.fn();
const matDispose = vi.fn();
const canvasRemove = vi.fn();
const renderMock = vi.fn();
let throwOnRender = false;
let throwOnRendererInit = false;
let loadAsyncImpl: ((url: string) => Promise<{ image: { width: number; height: number }; dispose: () => void }>) | null = null;

vi.mock('three/examples/jsm/loaders/RGBELoader.js', () => ({
  RGBELoader: class {
    async loadAsync(url: string) {
      if (loadAsyncImpl) {
        return loadAsyncImpl(url);
      }
      return {
        image: { width: 512, height: 256 },
        dispose: textureDispose,
      };
    }
  },
}));

vi.mock('three', () => ({
  ACESFilmicToneMapping: 4,
  WebGLRenderer: class {
    toneMapping = 0;
    toneMappingExposure = 1;
    domElement = {
      style: {} as Record<string, string>,
      remove: canvasRemove,
      toDataURL: () => 'data:image/png;base64,hdr',
    };
    constructor() {
      if (throwOnRendererInit) {
        throw new Error('webgl context init failed');
      }
    }
    setSize() {}
    render() {
      renderMock();
      if (throwOnRender) {
        throw new Error('hdr render failed');
      }
    }
    dispose() {
      rendererDispose();
    }
  },
  Scene: class {
    add() {}
  },
  OrthographicCamera: class {},
  PlaneGeometry: class {
    dispose() {
      geomDispose();
    }
  },
  MeshBasicMaterial: class {
    dispose() {
      matDispose();
    }
  },
  Mesh: class {},
}));

import { UniversalAssetViewport } from './UniversalAssetViewport';

function makeHdrFile(overrides: Partial<LoadedWorkspaceFile> = {}): LoadedWorkspaceFile {
  return {
    name: 'studio.hdr',
    path: 'hdri/studio.hdr',
    ext: '.hdr',
    language: 'binary',
    updatedAt: '2026-12-27T00:00:00Z',
    mediaKind: 'hdr_image',
    exists: true,
    sizeBytes: 1024,
    content: '',
    mediaUrl: 'http://127.0.0.1:17475/api/workspace/raw?path=hdri/studio.hdr',
    ...overrides,
  };
}

function makeContainer() {
  return {
    innerHTML: '',
    appendChild: vi.fn(),
  };
}

async function waitForHdrSettled(check: () => void) {
  // Module loading can finish after the first few paints on a busy worker.
  // Synchronize on the observable render or disposal, never a fixed delay.
  await act(async () => {
    await vi.waitFor(check, { timeout: 4000, interval: 10 });
  });
}

describe('UniversalAssetViewport HDR cleanup safety', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    throwOnRender = false;
    throwOnRendererInit = false;
    loadAsyncImpl = null;
  });

  it('disposes the loaded texture and avoids stale capture when WebGLRenderer throws', async () => {
    throwOnRendererInit = true;
    const onCaptureToChat = vi.fn();
    let renderer!: ReactTestRenderer;

    act(() => {
      renderer = create(
        React.createElement(UniversalAssetViewport, {
          file: makeHdrFile(),
          studioOrigin: 'http://127.0.0.1:17475',
          onOpenFile: vi.fn(),
          onAskAgentToGenerate: vi.fn(),
          onCaptureToChat,
        }),
        { createNodeMock: () => makeContainer() },
      );
    });
    await waitForHdrSettled(() => expect(textureDispose).toHaveBeenCalledTimes(1));

    expect(textureDispose).toHaveBeenCalledTimes(1);
    expect(rendererDispose).not.toHaveBeenCalled();

    const captureBtn = renderer.root.findByType('button');
    act(() => {
      captureBtn.props.onClick();
    });
    expect(onCaptureToChat).not.toHaveBeenCalled();
    expect(JSON.stringify(renderer.toJSON())).toContain('webgl context init failed');

    act(() => {
      renderer.unmount();
    });
  });

  it('disposes geometry, material, texture, renderer, and clears refs when initial render throws', async () => {
    throwOnRender = true;
    const onCaptureToChat = vi.fn();
    let renderer!: ReactTestRenderer;

    act(() => {
      renderer = create(
        React.createElement(UniversalAssetViewport, {
          file: makeHdrFile(),
          studioOrigin: 'http://127.0.0.1:17475',
          onOpenFile: vi.fn(),
          onAskAgentToGenerate: vi.fn(),
          onCaptureToChat,
        }),
        { createNodeMock: () => makeContainer() },
      );
    });
    await waitForHdrSettled(() => expect(textureDispose).toHaveBeenCalledTimes(1));

    expect(geomDispose).toHaveBeenCalledTimes(1);
    expect(matDispose).toHaveBeenCalledTimes(1);
    expect(textureDispose).toHaveBeenCalledTimes(1);
    expect(rendererDispose).toHaveBeenCalledTimes(1);
    expect(canvasRemove).toHaveBeenCalledTimes(1);

    const captureBtn = renderer.root.findByType('button');
    act(() => {
      captureBtn.props.onClick();
    });
    expect(onCaptureToChat).not.toHaveBeenCalled();
    expect(JSON.stringify(renderer.toJSON())).toContain('hdr render failed');

    act(() => {
      renderer.unmount();
    });
    // Idempotent: unmount does not double-dispose
    expect(geomDispose).toHaveBeenCalledTimes(1);
    expect(matDispose).toHaveBeenCalledTimes(1);
    expect(textureDispose).toHaveBeenCalledTimes(1);
    expect(rendererDispose).toHaveBeenCalledTimes(1);
  });

  it('clears previous canvas ref when switching to an HDR file that fails to initialize', async () => {
    const onCaptureToChat = vi.fn();
    let renderer!: ReactTestRenderer;

    act(() => {
      renderer = create(
        React.createElement(UniversalAssetViewport, {
          file: makeHdrFile({ name: 'first.hdr', path: 'hdri/first.hdr' }),
          studioOrigin: 'http://127.0.0.1:17475',
          onOpenFile: vi.fn(),
          onAskAgentToGenerate: vi.fn(),
          onCaptureToChat,
        }),
        { createNodeMock: () => makeContainer() },
      );
    });
    await waitForHdrSettled(() => expect(renderMock).toHaveBeenCalledTimes(1));

    const captureBtn = renderer.root.findByType('button');
    act(() => {
      captureBtn.props.onClick();
    });
    expect(onCaptureToChat).toHaveBeenCalledTimes(1);
    expect(onCaptureToChat).toHaveBeenLastCalledWith('data:image/png;base64,hdr', 'first.hdr (EV 0)');

    throwOnRendererInit = true;
    act(() => {
      renderer.update(
        React.createElement(UniversalAssetViewport, {
          file: makeHdrFile({ name: 'second.hdr', path: 'hdri/second.hdr' }),
          studioOrigin: 'http://127.0.0.1:17475',
          onOpenFile: vi.fn(),
          onAskAgentToGenerate: vi.fn(),
          onCaptureToChat,
        }),
      );
    });
    await waitForHdrSettled(() => expect(textureDispose).toHaveBeenCalledTimes(2));

    act(() => {
      renderer.root.findByType('button').props.onClick();
    });
    expect(onCaptureToChat).toHaveBeenCalledTimes(1);
    expect(rendererDispose).toHaveBeenCalledTimes(1);
    expect(textureDispose).toHaveBeenCalledTimes(2);

    act(() => {
      renderer.unmount();
    });
  });

  it('disposes a late-resolving HDR texture after unmount', async () => {
    const staleDispose = vi.fn();
    let resolveLoad!: (tex: { image: { width: number; height: number }; dispose: () => void }) => void;
    let markStarted!: () => void;
    const loadStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    loadAsyncImpl = () => {
      markStarted();
      return new Promise((resolve) => {
        resolveLoad = resolve;
      });
    };

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        React.createElement(UniversalAssetViewport, {
          file: makeHdrFile({ name: 'slow.hdr', path: 'hdri/slow.hdr' }),
          studioOrigin: 'http://127.0.0.1:17475',
          onOpenFile: vi.fn(),
          onAskAgentToGenerate: vi.fn(),
          onCaptureToChat: vi.fn(),
        }),
        { createNodeMock: () => makeContainer() },
      );
    });

    await loadStarted;
    act(() => {
      renderer.unmount();
    });

    resolveLoad({
      image: { width: 512, height: 256 },
      dispose: staleDispose,
    });
    await waitForHdrSettled(() => expect(staleDispose).toHaveBeenCalledTimes(1));

    expect(staleDispose).toHaveBeenCalledTimes(1);
    expect(rendererDispose).not.toHaveBeenCalled();
  });

  it('disposes a stale HDR texture that resolves after switching to another file', async () => {
    const staleDispose = vi.fn();
    const activeDispose = vi.fn();
    const onCaptureToChat = vi.fn();
    let resolveFirst!: (tex: { image: { width: number; height: number }; dispose: () => void }) => void;
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });

    loadAsyncImpl = (url: string) => {
      if (url.includes('first.hdr')) {
        markFirstStarted();
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({
        image: { width: 512, height: 256 },
        dispose: activeDispose,
      });
    };

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        React.createElement(UniversalAssetViewport, {
          file: makeHdrFile({
            name: 'first.hdr',
            path: 'hdri/first.hdr',
            mediaUrl: 'http://127.0.0.1:17475/api/workspace/raw?path=hdri/first.hdr',
          }),
          studioOrigin: 'http://127.0.0.1:17475',
          onOpenFile: vi.fn(),
          onAskAgentToGenerate: vi.fn(),
          onCaptureToChat,
        }),
        { createNodeMock: () => makeContainer() },
      );
    });

    await firstStarted;

    act(() => {
      renderer.update(
        React.createElement(UniversalAssetViewport, {
          file: makeHdrFile({
            name: 'second.hdr',
            path: 'hdri/second.hdr',
            mediaUrl: 'http://127.0.0.1:17475/api/workspace/raw?path=hdri/second.hdr',
          }),
          studioOrigin: 'http://127.0.0.1:17475',
          onOpenFile: vi.fn(),
          onAskAgentToGenerate: vi.fn(),
          onCaptureToChat,
        }),
      );
    });
    await waitForHdrSettled(() => expect(renderMock).toHaveBeenCalledTimes(1));

    resolveFirst({
      image: { width: 512, height: 256 },
      dispose: staleDispose,
    });
    await waitForHdrSettled(() => expect(staleDispose).toHaveBeenCalledTimes(1));

    expect(staleDispose).toHaveBeenCalledTimes(1);
    expect(activeDispose).not.toHaveBeenCalled();

    act(() => {
      renderer.root.findByType('button').props.onClick();
    });
    expect(onCaptureToChat).toHaveBeenCalledTimes(1);
    expect(onCaptureToChat).toHaveBeenLastCalledWith('data:image/png;base64,hdr', 'second.hdr (EV 0)');

    act(() => {
      renderer.unmount();
    });
    expect(activeDispose).toHaveBeenCalledTimes(1);
  });
});
