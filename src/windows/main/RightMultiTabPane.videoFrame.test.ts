import { createElement as h } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RightTab } from '../../types/workbench';

const { openVideoFrameDialogMock } = vi.hoisted(() => ({
  openVideoFrameDialogMock: vi.fn(),
}));

vi.mock('react-i18next', async () => {
  const actual = await vi.importActual<typeof import('react-i18next')>('react-i18next');
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) };
});

vi.mock('../../api/workbenchCommands', () => ({
  isTauriRuntime: () => false,
  LIVE_BRIDGE_HTTP: 'http://127.0.0.1:7474',
  openExternalUrl: vi.fn(),
  captureBrowserImageToChat: vi.fn(),
}));

vi.mock('../../api/cuemeshClient', async () => {
  const actual = await vi.importActual<typeof import('../../api/cuemeshClient')>('../../api/cuemeshClient');
  return { cuemeshClient: actual.cuemeshClient };
});

vi.mock('../../components/DccBrandLogo', () => ({
  DccBrandLogo: () => null,
}));

vi.mock('../../components/RichMarkdown', () => ({
  FloatingLinkContextMenu: () => null,
  resolvePreviewableImageUrl: () => undefined,
  RichMarkdown: () => null,
}));

vi.mock('../../components/ui/MediaPreviewStage', () => ({
  MediaPreviewStage: (props: {
    sourceFps?: number;
    onVideoFrameChange?: (report: { time: number; frame?: number; fps?: number }) => void;
    onZoomLightbox?: (url: string) => void;
    onCopiedPath?: () => void;
  }) => {
    openVideoFrameDialogMock(props);
    return h('div', { 'data-testid': 'media-preview-stage' });
  },
}));

import { RightMultiTabPane } from './RightMultiTabPane';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

type FrameReport = { time: number; frame?: number; fps?: number };

let ui: ReactTestRenderer | undefined;

function videoTab(overrides: Partial<RightTab> = {}): RightTab {
  return {
    id: 'video-a',
    fav: '▶',
    favBg: '#23252d',
    title: 'clip-a.mp4',
    kind: 'media',
    mediaKind: 'video',
    url: 'https://cdn.example.test/clip-a.mp4',
    ...overrides,
  };
}

function setActiveVideoTab(tab: RightTab) {
  useWorkbenchStore.setState({
    rightPaneCollapsed: false,
    rightTabs: [tab],
    activeRightTabId: tab.id,
  });
}

function getFrameBadge(): string {
  return ui!.root.findAllByType('span')
    .map((node) => node.children.filter((child): child is string => typeof child === 'string').join(''))
    .find((text) => /(?:^F \d{3} · |^\d+\.\d{2}s$)/.test(text)) ?? '';
}

function nodeText(node: { children: unknown[] }): string {
  return node.children.map((child) => {
    if (typeof child === 'string' || typeof child === 'number') return String(child);
    if (child && typeof child === 'object' && 'children' in child) {
      return nodeText(child as { children: unknown[] });
    }
    return '';
  }).join('');
}

function getStepButtons() {
  return ui!.root.findAllByType('button').filter((node) => {
    const text = nodeText(node as unknown as { children: unknown[] });
    return text === '-1f' || text === '+1f';
  });
}

function stageProps() {
  return openVideoFrameDialogMock.mock.lastCall?.[0] as {
    sourceFps?: number;
    onVideoFrameChange?: (report: FrameReport) => void;
  };
}

async function emitFrame(report: FrameReport) {
  await act(async () => {
    stageProps().onVideoFrameChange?.(report);
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  openVideoFrameDialogMock.mockClear();
  setActiveVideoTab(videoTab({ sourceFps: 60 }));
});

afterEach(async () => {
  if (ui) {
    await act(async () => {
      ui?.unmount();
    });
    ui = undefined;
  }
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('RightMultiTabPane video frame reporting', () => {
  it('disables frame stepping for unknown FPS and shows time only', async () => {
    setActiveVideoTab(videoTab());
    await act(async () => {
      ui = create(h(RightMultiTabPane, {}));
    });
    const buttons = getStepButtons();
    expect(buttons).toHaveLength(2);
    expect(buttons.every((button) => button.props.disabled === true)).toBe(true);
    expect(buttons.every((button) => String(button.props.className).includes('disabled:opacity-40'))).toBe(true);

    await emitFrame({ time: 0.5 });
    expect(getFrameBadge()).toBe('0.50s');
  });

  it('resets frame state when switching tabs, URLs, or declared FPS', async () => {
    await act(async () => {
      ui = create(h(RightMultiTabPane, {}));
    });
    expect(getStepButtons().every((button) => button.props.disabled === false)).toBe(true);
    await emitFrame({ time: 0.5, fps: 60, frame: 31 });
    expect(getFrameBadge()).toBe('F 031 · 0.50s');

    await act(async () => {
      setActiveVideoTab(videoTab());
    });
    expect(getFrameBadge()).toBe('0.00s');
    expect(getStepButtons().every((button) => button.props.disabled === true)).toBe(true);

    await act(async () => {
      setActiveVideoTab(videoTab({ sourceFps: 60, url: 'https://cdn.example.test/clip-a-v2.mp4' }));
    });
    await emitFrame({ time: 0.5, fps: 60, frame: 31 });
    expect(getFrameBadge()).toBe('F 031 · 0.50s');

    await act(async () => {
      setActiveVideoTab(videoTab({ sourceFps: 24 }));
    });
    expect(getFrameBadge()).toBe('F 001 · 0.00s');
  });

  it('ignores stale frame reports from a previous FPS', async () => {
    await act(async () => {
      ui = create(h(RightMultiTabPane, {}));
    });
    await emitFrame({ time: 0.5, fps: 60, frame: 31 });
    expect(getFrameBadge()).toBe('F 031 · 0.50s');

    // A report carrying a different fps must be ignored even when time/frame match.
    await emitFrame({ time: 0.5, fps: 24, frame: 31 });
    expect(getFrameBadge()).toBe('F 031 · 0.50s');

    await emitFrame({ time: 0.5, fps: 60, frame: 31, });
    expect(getFrameBadge()).toBe('F 031 · 0.50s');
  });

  it('wires onReload for failed media tabs even without an HTTP status code', async () => {
    const openFileSpy = vi.fn().mockResolvedValue(undefined);
    const originalOpen = useWorkbenchStore.getState().openFileInRightPane;
    useWorkbenchStore.setState({ openFileInRightPane: openFileSpy });
    try {
      await act(async () => {
        setActiveVideoTab(
          videoTab({
            url: undefined,
            filePath: 'P:/ws/restricted.mp4',
            mediaError: true,
            mediaErrorStatus: undefined,
          }),
        );
        ui = create(h(RightMultiTabPane, {}));
      });
      const props = openVideoFrameDialogMock.mock.lastCall?.[0] as {
        initialError?: boolean;
        initialErrorStatus?: number;
        onReload?: () => boolean;
      };
      expect(props.initialError).toBe(true);
      expect(props.initialErrorStatus).toBeUndefined();
      expect(props.onReload?.()).toBe(true);
      expect(openFileSpy).toHaveBeenCalledWith('P:/ws/restricted.mp4', 'clip-a.mp4', {
        isDecodedPath: true,
      });

      // Also cover the status-only branch (mediaError undefined, mediaErrorStatus 403).
      await act(async () => {
        setActiveVideoTab(
          videoTab({
            url: undefined,
            filePath: 'P:/ws/restricted.mp4',
            mediaError: undefined,
            mediaErrorStatus: 403,
          }),
        );
      });
      const statusProps = openVideoFrameDialogMock.mock.lastCall?.[0] as {
        initialErrorStatus?: number;
        onReload?: () => boolean;
      };
      expect(statusProps.initialErrorStatus).toBe(403);
      expect(statusProps.onReload?.()).toBe(true);
      expect(openFileSpy).toHaveBeenCalledTimes(2);
    } finally {
      useWorkbenchStore.setState({ openFileInRightPane: originalOpen });
    }
  });
});
