import { createElement as h } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScannedExternalSource } from '../../api/externalImportClient';

const {
  scanMock,
  executeMock,
  setImportModalOpenMock,
  refreshSessionsListMock,
  refreshPersonalMemoryMock,
  showToastMock,
  storeState,
} = vi.hoisted(() => ({
  scanMock: vi.fn(),
  executeMock: vi.fn(),
  setImportModalOpenMock: vi.fn(),
  refreshSessionsListMock: vi.fn(async () => undefined),
  refreshPersonalMemoryMock: vi.fn(async () => undefined),
  showToastMock: vi.fn(),
  storeState: {
    importModalOpen: false,
    activeAgentId: 'agent-1',
    leadAgentId: 'lead-1',
  },
}));

vi.mock('../../api/externalImportClient', () => ({
  scanExternalSources: scanMock,
  executeExternalImport: executeMock,
}));

vi.mock('../../stores/useWorkbenchStore', () => ({
  useWorkbenchStore: () => ({
    ...storeState,
    setImportModalOpen: setImportModalOpenMock,
    refreshSessionsList: refreshSessionsListMock,
    refreshPersonalMemory: refreshPersonalMemoryMock,
    showToast: showToastMock,
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback ?? _key,
  }),
}));

import { ExternalImportModal } from './ExternalImportModal';

function makeSources(): ScannedExternalSource[] {
  return [
    {
      source: 'codex',
      available: false,
      root_dir: '',
      sessions: [],
      memories: [],
    },
    {
      source: 'claude-code',
      available: true,
      root_dir: '/example/claude',
      sessions: [
        {
          external_id: 's1',
          title: 'Build lighting rig',
          project_dir: '/projects/maya-shot/',
          git_branch: 'feat/lights',
          message_count: 12,
          already_imported: false,
        },
        {
          external_id: 's2',
          title: 'Existing imported session',
          message_count: 0,
          already_imported: true,
        },
      ],
      memories: [
        {
          id: 'm1',
          label: 'Pipeline note',
          path: '/example/claude/note.md',
          preview: 'Keep rig transforms frozen.',
          bytes: 64,
        },
      ],
    },
    {
      source: 'antigravity',
      available: true,
      root_dir: '/example/antigravity',
      sessions: [],
      memories: [],
    },
  ];
}

function textOf(node: ReactTestInstance): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : textOf(child)))
    .join('');
}

function findButtonByText(renderer: ReactTestRenderer, label: string): ReactTestInstance {
  const match = renderer.root.findAllByType('button').find((btn) => textOf(btn).includes(label));
  if (!match) {
    throw new Error(`Button containing "${label}" not found`);
  }
  return match;
}

describe('ExternalImportModal', () => {
  let renderer: ReactTestRenderer | undefined;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    storeState.importModalOpen = false;
    storeState.activeAgentId = 'agent-1';
    storeState.leadAgentId = 'lead-1';
    scanMock.mockReset();
    executeMock.mockReset();
    setImportModalOpenMock.mockReset();
    refreshSessionsListMock.mockClear();
    refreshPersonalMemoryMock.mockClear();
    showToastMock.mockReset();
  });

  afterEach(() => {
    if (renderer) {
      act(() => renderer?.unmount());
      renderer = undefined;
    }
    vi.unstubAllGlobals();
  });

  it('renders nothing and skips scanning while closed', () => {
    act(() => {
      renderer = create(h(ExternalImportModal));
    });
    expect(renderer!.toJSON()).toBeNull();
    expect(scanMock).not.toHaveBeenCalled();
  });

  it('scans sources, selects items, imports them, and handles tab switches', async () => {
    storeState.importModalOpen = true;
    scanMock.mockResolvedValue(makeSources());
    executeMock.mockResolvedValue({
      source: 'claude-code',
      imported_sessions: [{ session_id: 'new-1', external_id: 's1', title: 'Build lighting rig', messages: 12 }],
      skipped_sessions: [],
      imported_memories: 1,
      errors: [],
    });

    await act(async () => {
      renderer = create(h(ExternalImportModal));
    });

    expect(scanMock).toHaveBeenCalledTimes(1);
    const renderedText = textOf(renderer!.root);
    expect(renderedText).toContain('Build lighting rig');
    expect(renderedText).toContain('maya-shot');
    expect(renderedText).toContain('feat/lights');
    expect(renderedText).toContain('Pipeline note');
    expect(renderedText).toContain('Imported');

    // Select recent unimported session, toggle off/on, and toggle memory.
    act(() => {
      findButtonByText(renderer!, 'Select latest 10').props.onClick();
    });
    expect(textOf(findButtonByText(renderer!, 'Import Selected'))).toContain('(1)');

    const sessionBtn = findButtonByText(renderer!, 'Build lighting rig');
    act(() => {
      sessionBtn.props.onClick();
    });
    expect(textOf(findButtonByText(renderer!, 'Import Selected'))).toContain('(0)');

    act(() => {
      sessionBtn.props.onClick();
      findButtonByText(renderer!, 'Pipeline note').props.onClick();
    });
    expect(textOf(findButtonByText(renderer!, 'Import Selected'))).toContain('(2)');

    // Execute import and verify store refreshes + toast.
    await act(async () => {
      findButtonByText(renderer!, 'Import Selected').props.onClick();
    });
    expect(executeMock).toHaveBeenCalledWith({
      agentId: 'agent-1',
      source: 'claude-code',
      sessionIds: ['s1'],
      memoryIds: ['m1'],
    });
    expect(refreshSessionsListMock).toHaveBeenCalledTimes(1);
    expect(refreshPersonalMemoryMock).toHaveBeenCalledTimes(1);
    expect(showToastMock).toHaveBeenCalledTimes(1);
    expect(scanMock).toHaveBeenCalledTimes(2);

    // Switch to empty available source tab and back to unavailable tab.
    act(() => {
      findButtonByText(renderer!, 'Antigravity').props.onClick();
    });
    expect(textOf(renderer!.root)).toContain('No conversations found.');
    expect(textOf(renderer!.root)).toContain('No memory files found.');

    act(() => {
      findButtonByText(renderer!, 'Codex').props.onClick();
    });
    expect(textOf(renderer!.root)).toContain('No local data directory found for this source.');

    // Inner dialog click stops propagation; backdrop click and close button dismiss modal.
    const divs = renderer!.root.findAllByType('div');
    const stopPropagation = vi.fn();
    act(() => {
      divs[1].props.onClick({ stopPropagation });
    });
    expect(stopPropagation).toHaveBeenCalledTimes(1);

    act(() => {
      divs[0].props.onClick();
    });
    expect(setImportModalOpenMock).toHaveBeenCalledWith(false);

    const closeBtn = renderer!.root
      .findAllByType('button')
      .find((btn) => textOf(btn).trim() === '');
    expect(closeBtn).toBeDefined();
    act(() => {
      closeBtn!.props.onClick();
    });
    expect(setImportModalOpenMock).toHaveBeenCalledTimes(2);
  });

  it('shows errors when scanning or importing fails and falls back to leadAgentId', async () => {
    storeState.importModalOpen = true;
    storeState.activeAgentId = '';
    scanMock.mockRejectedValueOnce(new Error('scan boom'));

    await act(async () => {
      renderer = create(h(ExternalImportModal));
    });
    expect(textOf(renderer!.root)).toContain('scan boom');

    scanMock.mockResolvedValueOnce(makeSources());
    await act(async () => {
      findButtonByText(renderer!, 'Rescan').props.onClick();
    });

    act(() => {
      findButtonByText(renderer!, 'Build lighting rig').props.onClick();
    });
    executeMock.mockRejectedValueOnce('import string boom');
    await act(async () => {
      findButtonByText(renderer!, 'Import Selected').props.onClick();
    });
    expect(textOf(renderer!.root)).toContain('import string boom');
    expect(executeMock).toHaveBeenCalledWith({
      agentId: 'lead-1',
      source: 'claude-code',
      sessionIds: ['s1'],
      memoryIds: [],
    });

    refreshPersonalMemoryMock.mockRejectedValueOnce(new Error('mem refresh ignored'));
    scanMock.mockResolvedValueOnce(makeSources());
    executeMock.mockResolvedValueOnce({
      source: 'claude-code',
      imported_sessions: [],
      skipped_sessions: ['s1'],
      imported_memories: 0,
      errors: [],
    });
    await act(async () => {
      findButtonByText(renderer!, 'Import Selected').props.onClick();
    });
    expect(showToastMock).toHaveBeenCalledTimes(1);
  });
});
