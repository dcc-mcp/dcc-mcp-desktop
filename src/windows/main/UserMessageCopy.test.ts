import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DurableHandoffList } from '../../components/handoffs/DurableHandoffList';
import { stripLeadingMetadataBlocks, useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { ChatTurn, WorkbenchThread } from '../../types/workbench';
import { CenterChatPane } from './CenterChatPane';

vi.mock('./HybridComposer', () => ({ HybridComposer: () => null }));
vi.mock('../../components/subagents/SubagentSessionSplitSurface', () => ({ SubagentsHeaderControl: () => null }));
vi.mock('../../components/artifacts/ThreadOutputsAndIssueControls', () => ({
  ThreadIssueHeaderPill: () => null, ThreadOutputsHeaderControl: () => null,
}));
vi.mock('../../components/RichMarkdown', () => ({
  RichMarkdown: () => null,
  FloatingLinkContextMenu: () => null,
  resolvePreviewableImageUrl: () => null,
  resolvePreviewableMediaUrl: () => null,
}));
vi.mock('../../components/chat/InlineApprovalCard', () => ({ InlineApprovalCard: () => null }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const initial = useWorkbenchStore.getState();
const lead = 'voxy-lead';
const threadId = 'personal_voxy-lead';

function makeTurn(overrides: Partial<ChatTurn> = {}): ChatTurn {
  return {
    id: 'turn-1',
    runId: 'run-1',
    agentId: lead,
    streaming: false,
    timestamp: '10:42',
    userText: 'Check [Maya docs](https://example.com/maya)\nRun `maya.cmds.ls(sl=True)`',
    steps: [],
    thoughtText: '',
    thoughtDurationSec: '0',
    replyMarkdown: 'Done!',
    skillChips: [],
    fileRefs: [],
    dccRefs: [],
    imageRefs: [],
    steeredNotes: [],
    ...overrides,
  };
}

function makeThread(turns: ChatTurn[]): WorkbenchThread {
  return {
    id: threadId,
    cuemeshSessionId: threadId,
    agentId: lead,
    turns,
    title: 'Test',
    eventCursor: 0,
    updatedAt: '',
    running: turns.some((t) => t.streaming),
    activeRunId: turns.find((t) => t.streaming)?.runId,
  };
}

let view: ReturnType<typeof create> | null = null;
const showToast = vi.fn();
const setQuotedSelection = vi.fn();

function mount(
  turns: ChatTurn[],
  reasoningDisplayMode: 'hidden' | 'minimal' | 'steps_only' | 'expanded' = 'hidden',
  surface: 'mobile' | 'studio' = 'mobile',
) {
  useWorkbenchStore.setState({
    workspaceMode: surface === 'studio' ? 'studio' : 'muse',
    activeThreadId: threadId,
    activeAgentId: lead,
    leadAgentId: lead,
    reasoningDisplayMode,
    threads: [makeThread(turns)],
    sidebarCollapsed: true,
    rightPaneCollapsed: true,
    refreshSessionApprovals: vi.fn(),
    syncPersonalTimeline: vi.fn(),
    showToast,
    setQuotedSelection,
    runActivity: new Map(),
  });
  act(() => {
    view = create(h(CenterChatPane, { mobile: surface === 'mobile' }));
  });
  return view!;
}

beforeEach(() => {
  vi.useFakeTimers();
  showToast.mockReset();
  setQuotedSelection.mockReset();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      innerWidth: 380,
      setInterval: vi.fn(),
      clearInterval: vi.fn(),
    }),
  );
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => undefined) } });
});

afterEach(() => {
  act(() => {
    view?.unmount();
  });
  view = null;
  useWorkbenchStore.setState(initial, true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('conversation copy feedback', () => {
  const digest = 'ab'.repeat(32);
  const turn = makeTurn({
    userText: '[Enabled Plugins: dcc-mcp]\n\n    中文问题 🐢',
    replyMarkdown: '    第一行\n第二行\n',
    agentRequestId: 'request-1',
  });

  function transcriptAction(turns = [turn]) {
    const { root } = mount(turns, 'hidden', 'studio');
    act(() => { root.findByProps({ 'aria-label': '更多线程操作' }).props.onClick(); });
    const menu = root.findByProps({ 'data-testid': 'chat-header-more-menu' });
    return menu.findByProps({ children: '复制完整对话 Markdown' }).parent!.props.onClick;
  }

  function digestAction() {
    const list = mount([turn]).root.findByType(DurableHandoffList);
    return () => list.props.onCopySnapshotDigest(digest);
  }

  function receiptAction() {
    const { root } = mount([turn]);
    act(() => { root.findByProps({ 'aria-label': 'replyActions.more' }).props.onClick(); });
    return root.findByProps({ 'data-testid': 'turn-copy-request-id' }).props.onClick;
  }

  it('leaves the clipboard alone for a conversation with no text', async () => {
    const copy = transcriptAction([makeTurn({ userText: '', replyMarkdown: '' })]);
    await act(async () => { copy(); });
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledExactlyOnceWith('当前会话暂无可复制内容');
  });

  it('preserves user-authored text resembling a metadata prefix in raw turns while stripping legacy metadata', async () => {
    const literal = '> Quoted context: literal user quotation\n\nExplain this quotation.';
    const copy = transcriptAction([
      makeTurn({ userText: literal, rawUserText: true, replyMarkdown: 'Explained.' }),
      makeTurn({ id: 'legacy-1', userText: '[Enabled Plugins: dcc-mcp]\n\n    中文问题 🐢', replyMarkdown: 'Answer.' }),
    ]);
    await act(async () => { await copy(); });
    expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1);
    const exported = vi.mocked(navigator.clipboard.writeText).mock.calls[0][0];
    expect(exported).toContain(literal);
    expect(exported).not.toContain('[Enabled Plugins: dcc-mcp]');
    expect(exported).toContain('    中文问题 🐢');
  });

  it('keeps draft focus on mouse down and copies only the selected message on click', async () => {
    const draft = '未发送的草稿';
    useWorkbenchStore.setState({ composerText: draft });
    const { root } = mount([turn]);
    const user = root.findByProps({ 'data-testid': 'user-message-copy' });
    const reply = root.findByProps({ 'aria-label': 'chat.copyReply' });
    for (const button of [user, reply]) {
      const preventDefault = vi.fn();
      button.props.onMouseDown({ button: 0, preventDefault });
      expect(preventDefault).toHaveBeenCalledOnce();
    }
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    await act(async () => { await user.props.onClick(); });
    await act(async () => { await reply.props.onClick(); });
    expect(vi.mocked(navigator.clipboard.writeText).mock.calls).toEqual([
      ['    中文问题 🐢'], [turn.replyMarkdown],
    ]);
    expect(user.props['aria-label']).toBe('chat.copyMessage');
    expect(reply.props['aria-label']).toBe('chat.copied');
    expect(useWorkbenchStore.getState().composerText).toBe(draft);
    expect(setQuotedSelection).not.toHaveBeenCalled();
  });

  describe.each([
    ['transcript', transcriptAction, 'toast.copied', 'toast.copyFailed'],
    ['snapshot digest', digestAction, 'handoffs.digestCopied', 'toast.copyFailed'],
    ['request details', receiptAction, 'chat.receiptCopied', 'chat.receiptFailed'],
  ] as const)('%s', (name, getAction, success, failure) => {
    it('waits for the exact text to be written before confirming', async () => {
      let resolve!: () => void;
      const writeText = vi.fn((_text: string) => new Promise<void>(done => { resolve = done; }));
      vi.stubGlobal('navigator', { clipboard: { writeText } });
      const copy = getAction();
      await act(async () => { copy(); });
      expect(showToast).not.toHaveBeenCalled();
      expect(writeText).toHaveBeenCalledOnce();
      const text = writeText.mock.calls[0][0];
      if (name === 'transcript') {
        expect(text).toBe('## User\n\n    中文问题 🐢\n\n## DCC Buddy\n\n    第一行\n第二行\n');
      } else if (name === 'snapshot digest') {
        expect(text).toBe(digest);
      } else {
        expect(JSON.parse(text)).toMatchObject({ agent_request_id: 'request-1', session_id: threadId });
      }
      await act(async () => { resolve(); });
      expect(showToast).toHaveBeenCalledExactlyOnceWith(success);
    });

    it.each(['rejected', 'missing'])('reports failure when clipboard access is %s', async (mode) => {
      if (mode === 'missing') vi.stubGlobal('navigator', {});
      else vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new Error('denied'));
      const copy = getAction();
      await act(async () => { copy(); });
      expect(showToast).toHaveBeenCalledExactlyOnceWith(failure);
    });
  });
});

describe('sent user message copy button', () => {
  it('keeps a single accessible Copy button immediately left of the read receipt without hover-only hiding', () => {
    const tree = mount([makeTurn()]);
    const root = tree.root;

    const actionBars = root.findAllByProps({ 'data-testid': 'user-message-actions' });
    expect(actionBars).toHaveLength(1);

    const classes = String(actionBars[0].props.className || '').split(/\s+/);
    for (const forbidden of ['hidden', 'sm:flex', 'opacity-0', 'group-hover/user:opacity-100']) {
      expect(classes).not.toContain(forbidden);
    }

    const copyButtons = root.findAllByProps({ 'data-testid': 'user-message-copy' });
    const quoteButtons = root.findAllByProps({ 'data-testid': 'user-message-quote' });
    expect(copyButtons).toHaveLength(1);
    expect(quoteButtons).toHaveLength(1);

    expect(copyButtons[0].props.type).toBe('button');
    expect(copyButtons[0].props['aria-label']).toBe('chat.copyMessage');
    expect(copyButtons[0].props.title).toBe('chat.copyMessage');

    const children = actionBars[0].children;
    const copyIdx = children.findIndex(
      (child) => typeof child !== 'string' && child.props['data-testid'] === 'user-message-copy',
    );
    const receiptIdx = children.findIndex(
      (child) => typeof child !== 'string' && child.props.role === 'status',
    );
    expect(copyIdx).toBeGreaterThanOrEqual(0);
    expect(receiptIdx).toBe(copyIdx + 1);
    expect(root.findAllByProps({ 'data-testid': 'chat-read-receipt' })).toHaveLength(1);

    // Assistant copy action remains available below the assistant reply.
    const assistantCopy = root.findAll(
      (node) => node.type === 'button' && node.props.title === 'chat.copyReply',
    );
    expect(assistantCopy).toHaveLength(1);
  });

  it('keeps Copy and Quote available while waiting for a reply and when receipts are hidden', () => {
    const waitingTree = mount([makeTurn({ streaming: true, replyMarkdown: '' })], 'hidden');
    expect(waitingTree.root.findAllByProps({ 'data-testid': 'user-message-copy' })).toHaveLength(1);
    expect(waitingTree.root.findAllByProps({ 'data-testid': 'user-message-quote' })).toHaveLength(1);
    expect(waitingTree.root.findAllByProps({ 'data-testid': 'chat-read-receipt' })).toHaveLength(0);
    act(() => waitingTree.unmount());

    const expandedTree = mount([makeTurn({ streaming: false, replyMarkdown: 'OK' })], 'expanded');
    expect(expandedTree.root.findAllByProps({ 'data-testid': 'user-message-copy' })).toHaveLength(1);
    expect(expandedTree.root.findAllByProps({ 'data-testid': 'user-message-quote' })).toHaveLength(1);
    expect(expandedTree.root.findAllByProps({ 'data-testid': 'chat-read-receipt' })).toHaveLength(0);
    act(() => expandedTree.unmount());

    // Image-only turns without user text render the receipt without a spurious text copy button.
    const imageOnlyTree = mount(
      [
        makeTurn({
          userText: '',
          imageRefs: [
            {
              id: 'img-1',
              name: 'ref.png',
              mimeType: 'image/png',
              dataUrl: 'data:image/png;base64,AAAA',
              base64Data: 'AAAA',
              kind: 'upload',
            },
          ],
          replyMarkdown: 'Loaded',
        }),
      ],
      'hidden',
    );
    expect(imageOnlyTree.root.findAllByProps({ 'data-testid': 'user-message-copy' })).toHaveLength(0);
    expect(imageOnlyTree.root.findAllByProps({ 'data-testid': 'chat-read-receipt' })).toHaveLength(1);
  });

  it('copies clean user-facing multiline Markdown without internal metadata, attachments, timestamp, or receipt', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const expectedText =
      'Line 1 with [Maya Docs](https://example.com/maya)\nLine 2 with `maya.cmds.ls()`\n\n- item A\n- item B';
    const rawHistoryText = [
      '[Enabled Plugins: dcc-mcp]',
      '[Target Live DCC Instances: maya]',
      '> Quoted context: previous reply',
      '',
      expectedText,
    ].join('\n');

    const tree = mount([
      makeTurn({
        userText: rawHistoryText,
        quotedText: 'previous quote',
        dccRefs: ['maya'],
        skillChips: ['rigging'],
        fileRefs: [
          {
            id: 'f1',
            name: 'hero.ma',
            path: 'scenes/hero.ma',
            relativePath: 'scenes/hero.ma',
            ext: '.ma',
            sizeBytes: 1024,
            language: 'text',
          },
        ],
        timestamp: '09:15',
      }),
    ]);

    await act(async () => {
      await tree.root.findByProps({ 'data-testid': 'user-message-copy' }).props.onClick();
    });

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(expectedText);

    act(() => {
      tree.root.findByProps({ 'data-testid': 'user-message-quote' }).props.onClick();
    });
    expect(setQuotedSelection).toHaveBeenCalledWith(expectedText.slice(0, 140));
  });

  it('shows confirmation only after clipboard write resolves and resets after 1400ms', async () => {
    let resolveCopy!: () => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveCopy = resolve;
        }),
    );
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const tree = mount([makeTurn()]);
    let pending!: Promise<void>;
    await act(async () => {
      pending = tree.root.findByProps({ 'data-testid': 'user-message-copy' }).props.onClick();
    });

    expect(showToast).not.toHaveBeenCalled();
    expect(tree.root.findByProps({ 'data-testid': 'user-message-copy' }).props['aria-label']).toBe(
      'chat.copyMessage',
    );

    await act(async () => {
      resolveCopy();
      await pending;
    });

    expect(showToast).toHaveBeenCalledWith('toast.copied');
    expect(tree.root.findByProps({ 'data-testid': 'user-message-copy' }).props['aria-label']).toBe(
      'chat.copied',
    );

    act(() => {
      vi.advanceTimersByTime(1400);
    });
    expect(tree.root.findByProps({ 'data-testid': 'user-message-copy' }).props['aria-label']).toBe(
      'chat.copyMessage',
    );
  });

  it('reports failure without success confirmation when clipboard access rejects or is missing', async () => {
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new Error('Permission denied');
        }),
      },
    });

    const tree = mount([makeTurn()]);
    await act(async () => {
      await tree.root.findByProps({ 'data-testid': 'user-message-copy' }).props.onClick();
    });

    expect(showToast).toHaveBeenCalledWith('toast.copyFailed');
    expect(showToast).not.toHaveBeenCalledWith('toast.copied');
    expect(tree.root.findByProps({ 'data-testid': 'user-message-copy' }).props['aria-label']).toBe(
      'chat.copyMessage',
    );

    // Assistant copy shares copyText and also surfaces failure feedback.
    const assistantCopy = tree.root.find(
      (node) => node.type === 'button' && node.props.title === 'chat.copyReply',
    );
    await act(async () => {
      await assistantCopy.props.onClick();
    });
    expect(showToast).toHaveBeenLastCalledWith('toast.copyFailed');
    act(() => tree.unmount());

    // Missing Clipboard API path.
    showToast.mockReset();
    vi.stubGlobal('navigator', {});
    const missingTree = mount([makeTurn()]);
    await act(async () => {
      await missingTree.root.findByProps({ 'data-testid': 'user-message-copy' }).props.onClick();
    });
    expect(showToast).toHaveBeenCalledWith('toast.copyFailed');
    expect(showToast).not.toHaveBeenCalledWith('toast.copied');
    expect(missingTree.root.findByProps({ 'data-testid': 'user-message-copy' }).props['aria-label']).toBe(
      'chat.copyMessage',
    );
  });

  it('keeps the previous confirmation timer active while a subsequent clipboard write is pending', async () => {
    let callCount = 0;
    let resolveSecond!: () => void;
    const writeText = vi.fn(() => {
      callCount += 1;
      if (callCount === 1) return Promise.resolve();
      return new Promise<void>((resolve) => {
        resolveSecond = resolve;
      });
    });
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const tree = mount([makeTurn()]);
    const copyButton = () => tree.root.findByProps({ 'data-testid': 'user-message-copy' });

    await act(async () => {
      await copyButton().props.onClick();
    });
    expect(copyButton().props['aria-label']).toBe('chat.copied');

    let pendingSecond!: Promise<void>;
    await act(async () => {
      pendingSecond = copyButton().props.onClick();
    });
    // Still showing confirmation from the first write before its timer fires.
    expect(copyButton().props['aria-label']).toBe('chat.copied');

    // First confirmation must expire even while the second write is still pending.
    act(() => {
      vi.advanceTimersByTime(1400);
    });
    expect(copyButton().props['aria-label']).toBe('chat.copyMessage');

    await act(async () => {
      resolveSecond();
      await pendingSecond;
    });
    expect(copyButton().props['aria-label']).toBe('chat.copied');

    act(() => {
      vi.advanceTimersByTime(1400);
    });
    expect(copyButton().props['aria-label']).toBe('chat.copyMessage');
  });

  it('preserves leading indentation and trailing newlines when copying and strips metadata with leading whitespace', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const indentedCode = '    const x = 1;\n    const y = 2;\n\n';
    const rawWithLeadingWsMetadata = [
      '  [Enabled Plugins: dcc-mcp]',
      '',
      '  > Quoted context: prior',
      '',
      indentedCode,
    ].join('\n');

    expect(stripLeadingMetadataBlocks(indentedCode)).toBe(indentedCode);
    expect(stripLeadingMetadataBlocks(rawWithLeadingWsMetadata)).toBe(indentedCode);
    expect(stripLeadingMetadataBlocks('   \n  ')).toBe('');

    const tree = mount([makeTurn({ userText: rawWithLeadingWsMetadata })]);
    await act(async () => {
      await tree.root.findByProps({ 'data-testid': 'user-message-copy' }).props.onClick();
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(indentedCode);

    // RichMarkdown applies its own .trim() at normalization time, so verify the bubble
    // renders the preserved text cleanly without leaking stripped metadata blocks.
    const { RichMarkdown: RealRichMarkdown } = await vi.importActual<
      typeof import('../../components/RichMarkdown')
    >('../../components/RichMarkdown');
    const html = renderToStaticMarkup(
      h(RealRichMarkdown, {
        content: stripLeadingMetadataBlocks(rawWithLeadingWsMetadata),
        variant: 'user',
      }),
    );
    expect(html).toContain('dcc-prose-user');
    expect(html).toContain('const x = 1;');
    expect(html).toContain('const y = 2;');
    expect(html).not.toContain('Enabled Plugins');
    expect(html).not.toContain('Quoted context');
  });

  it('defines chat.copyMessage and toast.copyFailed in every locale catalog', () => {
    for (const locale of ['en-US', 'zh-CN', 'ja-JP']) {
      const catalog = JSON.parse(
        readFileSync(path.resolve(import.meta.dirname, `../../locales/${locale}.json`), 'utf8'),
      );
      expect(typeof catalog.chat?.copyMessage).toBe('string');
      expect(catalog.chat.copyMessage.trim().length).toBeGreaterThan(0);
      expect(typeof catalog.toast?.copyFailed).toBe('string');
      expect(catalog.toast.copyFailed.trim().length).toBeGreaterThan(0);
    }
  });
});
