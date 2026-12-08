import { createRoot } from 'react-dom/client';
import '../../src/styles/tokens.css';
import { useWorkbenchStore } from '../../src/stores/useWorkbenchStore';
import type { ChatTurn, WorkbenchThread } from '../../src/types/workbench';
import MainWorkbench from '../../src/windows/main/MainWorkbench';

// Only backend-sourced conversation inputs and transport actions are fixtures.
// Do NOT seed the new mode preference: the real store must choose and persist it.
const id = 'personal-fixture';
const origin = location.origin;
const params = new URLSearchParams(location.search);
const running = !params.has('idle') && !params.has('error');
const complete: ChatTurn = {
  id: 'turn-fixture-final', runId: 'run-fixture-final', agentId: 'voxy-lead', source: 'desktop',
  userText: 'Show the fixture deliverables.',
  replyMarkdown: `Fixture answer: the sample deliverables are ready.\n\n![Fixture image](${origin}/fixtures/sample.svg)\n\n[Fixture video](${origin}/fixtures/sample.webm)\n\n[Fixture artifact report](${origin}/fixtures/report.html)`,
  fileRefs: [], imageRefs: [], dccRefs: [], skillChips: [], steeredNotes: [],
  thoughtText: 'PRIVATE_REASONING_FIXTURE_NEVER_RENDER', thoughtDurationSec: '2.1',
  steps: [{ id: 'legacy', status: 'done', text: 'PRIVATE_LEGACY_STEP_FIXTURE_NEVER_RENDER' }],
  publicActivity: [
    { key: 'tool-fixture', kind: 'command', program: 'git', exitCode: 0, status: 'done' },
    { key: 'file-fixture', kind: 'diff', added: 3, removed: 1, status: 'done' },
    { key: 'summary-fixture', kind: 'provider', provider: 'codex', status: 'done' },
  ],
  streaming: false, timestamp: '12:00 · Fixture',
};
if (params.has('error')) complete.errorText = 'PRIVATE_PROVIDER_ERROR_FIXTURE';
if (params.has('compact')) {
  complete.userText = '请检查示例项目，并列出下一步。';
  complete.replyMarkdown = '示例检查已完成。清单与预期一致；接下来可以复查导出结果。';
  complete.timestamp = '12:00 · 测试样例';
}
const pending: ChatTurn = {
  ...complete, id: 'turn-fixture-current', runId: 'run-fixture-current',
  userText: params.has('compact') ? '好的，再复查一次导出结果。' : 'Check the sample output again.',
  replyMarkdown: '', publicActivity: [{ key: 'pending-fixture', kind: 'command', status: 'running' }],
  streaming: true, timestamp: params.has('compact') ? '12:01 · 测试样例' : '12:01 · Fixture',
};
const thread: WorkbenchThread = {
  id, cuemeshSessionId: id, agentId: 'voxy-lead', title: 'Synthetic conversation fixture',
  running, activeRunId: running ? pending.runId : undefined, eventCursor: 3,
  updatedAt: '2025-01-01T12:01:00Z', turns: running ? [complete, pending] : [complete],
};
const noTransport = async () => {};
useWorkbenchStore.setState({
  activeThreadId: id, threads: [thread], bootstrapEcosystem: noTransport,
  syncPersonalTimeline: noTransport, permissionMode: 'approval',
  cuemeshOnline: false, refreshPersonalMemory: noTransport, refreshTraceLogs: noTransport,
  // Keep the real cancelActiveRun selection logic; replace only its lane transport action.
  cancelLaneRun: async (runId) => { document.dispatchEvent(new CustomEvent('fixture:cancel', { detail: runId })); },
  sidebarCollapsed: true, rightPaneCollapsed: true,
  // Seed a local data tab so the real right pane can be exercised without an iframe/feed.
  activeRightTabId: 'tab-diff',
});
createRoot(document.getElementById('root')!).render(<MainWorkbench />);
