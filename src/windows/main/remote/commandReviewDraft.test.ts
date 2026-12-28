import { act, createElement, type ReactNode } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AssistantRuntimeProvider, useAui, useExternalStoreRuntime } from '@assistant-ui/react';
import { invoke } from '@tauri-apps/api/core';
import { RECEIPT_SCHEMA } from '../../../lib/commandReceipts';
import { parseWorkspaceNodes, workspaceRuns, workspaceTask } from '../../../lib/remoteWorkspace';
import { reviewRequest, workspaceEvidence, type ReviewRequest } from '../../../lib/workspaceReceipts';
import CueMeshView from '../CueMeshView';
import Thread from '../cuemesh/Thread';
import WorkspaceSidebar from '../cuemesh/WorkspaceSidebar';
import type { CueMeshRequest } from '../cuemesh/chatRequests';
import type { Request } from '../cuemesh/client';
import type { WorkspaceLink } from './workspaceClient';

let input: ReturnType<typeof useAui>['composer'];
let submission: Promise<void> | undefined;

function CaptureComposer() {
  input = useAui().composer;
  return null;
}

// Exercise the real send, clear and restore sequence without a live desktop.
function ComposerFixture({ controls, onSend }: { controls: ReactNode; onSend: (text: string) => Promise<void> }) {
  const runtime = useExternalStoreRuntime({
    messages: [], convertMessage: message => message,
    onNew: message => {
      const content = message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n').trim();
      submission = onSend(content);
      return submission;
    },
  });
  return createElement(AssistantRuntimeProvider, { runtime }, createElement(CaptureComposer), controls);
}

const text = () => input.getState().text;
const edit = (value: string) => act(() => input.setText(value, { origin: 'user' }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ emitTo: async () => {}, listen: async () => () => {} }));
vi.mock('@auroraview/agent-ui', () => ({
  AgentWorkspace: ({ history, children }: { history: ReactNode; children: ReactNode }) =>
    createElement('section', null, history, children),
  AgentThread: ComposerFixture,
}));
vi.mock('../../../lib/useOverlayOcclusion', () => ({ useOverlayOcclusion: () => {} }));
vi.mock('../cuemesh/WorkspaceSidebar', () => ({ default: () => null }));
vi.mock('../cuemesh/Settings', () => ({ default: () => null }));
vi.mock('../cuemesh/AgentExtensions', () => ({ default: () => null }));
vi.mock('../cuemesh/AgentOverview', () => ({ default: () => null }));
vi.mock('../cuemesh/VoiceInput', () => ({ default: () => null }));
vi.mock('../cuemesh/StudioPanel', () => ({ default: () => null }));
vi.mock('../cuemesh/ReferenceImage', () => ({ ReferencePicker: () => null, ReferencePreview: () => null }));
vi.mock('../../../i18n', () => ({ default: { t: (key: string) => key } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const roster = { ok: true, tenant_id: 'qa', nodes: [{
  tenant_id: 'qa', node_id: 'studio', instance_id: 'boot', is_local: true,
  status: 'online', capabilities: ['execution_node:local'],
}] };
const run = { id: 'source', kind: 'prompt', session_id: 's', agent_id: 'agent', source: 'web', attempts: 1, status: 'failed' };
const [node] = parseWorkspaceNodes(roster);
const task = workspaceTask(run, node, workspaceRuns({ runs: [run] }, node)[0]);
let view: ReactTestRenderer;
let workspace: WorkspaceLink;
const onWorkspaceChange = (link: WorkspaceLink) => { workspace = link; };
const render = (chatRequest?: CueMeshRequest, visible = true) =>
  createElement(CueMeshView, { visible, chatRequest, onManageLocal() {}, onWorkspaceChange });
const thread = () => view.root.findByType(Thread).props;
const stage = (request: ReviewRequest) => act(async () => { view.update(render(request)); });
async function send() {
  submission = undefined;
  await act(async () => {
    input.send();
    await Promise.resolve();
    await submission;
  });
  expect(submission).toBeDefined();
}

beforeEach(() => {
  submission = undefined;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout: () => 1, clearTimeout() {} }));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} });
});
afterEach(async () => {
  if (view) await act(async () => view.unmount());
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function fixture() {
  const commands = ['a', 'b'].map(command_id => ({
    schema: RECEIPT_SCHEMA, command_id, run_id: run.id, attempt: 1, execution_node: 'local',
    runtime: run.agent_id, state: 'exited', exit_code: 7,
  }));
  const response = {
    run_id: run.id, session_id: 's', task_status: run.status, attempts: 1, event_cursor: 0, commands,
    capability: { status: 'supported', source: 'native', runtime: 'agent', supports_exit_code: true },
  };
  const sent: Extract<Request, { kind: 'create_run' }>[] = [];
  const monitor = vi.fn<() => typeof run | Promise<typeof run>>(() => ({ ...run, id: 'review', status: 'completed' }));
  const readCommands = vi.fn<() => typeof response | Promise<typeof response>>(() => response);
  function read(request: Request) {
    switch (request.kind) {
      case 'agents': return { agents: [{ id: 'agent', type: 'claude', name: 'Agent', capabilities: { acp: 'supported' } }] };
      case 'runtimes': return { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true } } }] };
      case 'sessions': return { sessions: [{ id: 's', agent_id: 'agent' }, { id: 'other', agent_id: 'agent' }] };
      case 'runs': return { runs: [run] };
      case 'dcc_instances': return { instances: [] };
      case 'options': return { models: [], efforts: [], tiers: [] };
      case 'messages': return { session_id: request.session_id, messages: [], event_cursor: -1 };
      case 'events': return { session_id: request.session_id, next_after: -1, events: [] };
      case 'session_policy': return {
        account: { account_id: 'default', subject_id: 'local-owner' },
        session: { id: request.session_id, agent_id: request.agent_id, status: 'open' },
        policy_status: 404,
        policy: null,
      };
      case 'workspace':
        if (request.op === 'nodes') return roster;
        if (request.op === 'task') return run;
        if (request.op === 'commands') return readCommands();
        break;
      case 'create_run':
        sent.push(request);
        return { ...run, id: 'review', status: 'queued' };
      case 'run': return monitor();
    }
    throw new Error('Unexpected request');
  }
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    if (command !== 'cuemesh_request') throw new Error('Unexpected command');
    return { data: await read((args as { request: Request }).request), revision: null };
  });
  await act(async () => { view = create(render()); });
  const [a, b] = workspaceEvidence(task, [], response).commands.map(row => reviewRequest(workspace.scope, task, row, 'retry'));
  return { a, b, commands, sent, monitor, readCommands, response };
}

it('rejects extra formatted identities without removing the original note or review', async () => {
  const { a, b, sent, readCommands } = await fixture();
  await stage(a);
  const original = 'Keep the original note.\n\n' + text() + '\nPlease check the result.';
  const extra = JSON.stringify(b.origin, null, 2).replaceAll('\n', '\r\n');
  for (const content of [original + '\n' + extra, extra + '\n' + original,
    original + '\n' + extra.replace('"command_id"', '"command\\u005fid"'),
    original + '\n' + JSON.stringify(a.origin, null, 2),
    original + '\n' + JSON.stringify({ other: { ...b.origin, action: 'diagnose' } }, null, 2)]) {
    edit(content);
    await act(async () => { await expect(thread().onSend(text())).rejects.toThrow(); });
    expect(text()).toBe(content);
    expect(sent).toHaveLength(0);
  }
  expect(readCommands).not.toHaveBeenCalled();
  edit(original);
  await send();
  expect(sent).toHaveLength(1);
  expect(sent[0].content).toBe(original);
  expect(sent[0].context.attrs.command_review).toEqual(a.origin);
});

it('does not bind a reformatted or changed origin and accepts unrelated JSON in notes', async () => {
  const { a, b, sent } = await fixture();
  await stage(a);
  for (const content of [JSON.stringify(a.origin, null, 2), JSON.stringify(b.origin, null, 2)]) {
    await act(async () => { await expect(thread().onSend(content)).rejects.toThrow(); });
  }
  expect(sent).toHaveLength(0);
  const note = 'Keep {"action":"retry"} and {"command_id":"sample","session_id":"s","run_id":"r"} separate.';
  edit(note + '\n' + a.prompt);
  await send();
  expect(sent[0].context.attrs.command_review).toEqual(a.origin);
  expect(sent[0].content).toBe(note + '\n' + a.prompt);
});

it.each(['', ' \n \t'])('releases only a deliberately emptied draft (%j) before staging another review', async blank => {
  const { a, b, sent } = await fixture();
  await stage(a);
  edit(blank);
  await stage(b);
  expect(text()).toBe(b.prompt);
  await send();
  expect(sent).toHaveLength(1);
  expect(sent[0].context.attrs.command_review).toEqual(b.origin);
});

it('retains ordinary edits until explicitly cleared and appends a fresh review to the next note', async () => {
  const { a, b, sent } = await fixture();
  await stage(a);
  edit('Nonempty replacement');
  await stage(b);
  expect(text()).toBe('Nonempty replacement');
  edit('');
  edit('Original note for B.');
  await stage({ ...b });
  expect(text()).toBe('Original note for B.\n\n' + b.prompt);
  await send();
  expect(sent[0].content).toBe('Original note for B.\n\n' + b.prompt);
  expect(sent[0].context.attrs.command_review).toEqual(b.origin);
});

it('ignores an old composer clear after a replacement review is staged', async () => {
  const { a, b, sent } = await fixture();
  await stage(a);
  const clearA = thread().onDraftCleared;
  edit('');
  await stage(b);
  await act(async () => { clearA(); });
  await send();
  expect(sent).toHaveLength(1);
  expect(sent[0].context.attrs.command_review).toEqual(b.origin);
});

it('restores a failed send with its note and keeps the exact review until the user discards it', async () => {
  const { a, b, commands, sent } = await fixture();
  await stage(a);
  const original = text() + '\nOriginal note';
  edit(original);
  commands[0].exit_code = 0;
  await act(async () => { input.send(); });
  expect(text()).toBe(original);
  expect(sent).toHaveLength(0);
  await stage(b);
  expect(text()).toBe(original);
  commands[0].exit_code = 7;
  await send();
  expect(sent[0].context.attrs.command_review).toEqual(a.origin);
  expect(sent[0].content).toBe(original);
});

it('blocks a retained submit handler during validation and monitoring and restores the uncertain note once', async () => {
  const { a, sent, readCommands, response, monitor } = await fixture();
  await stage(a);
  const note = text() + '\nRestore this note intact.';
  edit(note);
  let resume!: () => void;
  readCommands.mockImplementationOnce(() => new Promise(resolve => { resume = () => resolve(response); }));
  let loseMonitor!: () => void;
  monitor.mockImplementationOnce(() => new Promise<never>((_, reject) => {
    loseMonitor = () => reject(new Error('Synthetic monitor failure'));
  }));
  const submit = thread().onSend;
  let first!: Promise<void>;
  await act(async () => { first = submit(note); });
  await act(async () => { await expect(submit(note)).rejects.toThrow(); });
  expect(readCommands).toHaveBeenCalledOnce();
  await act(async () => { resume(); });
  expect(sent).toHaveLength(1);
  await act(async () => { await expect(submit(note)).rejects.toThrow(); });
  expect(sent).toHaveLength(1);
  await act(async () => { loseMonitor(); await first; });
  edit('');
  await act(async () => { view.update(render(a, false)); });
  await act(async () => { view.update(render(a)); });
  const restore = view.root.findByProps({ 'aria-label': '未确认的消息' }).findByType('button');
  await act(async () => { restore.props.onClick(); });
  expect(text()).toBe(note);
  await send();
  expect(sent).toHaveLength(2);
  expect(sent[1].context.attrs.command_review).toEqual(a.origin);
  expect(sent[1].content).toBe(note);
});

it('preserves existing notes and review A when review B targets the same composer', async () => {
  const { a, b, sent } = await fixture();
  await stage(a);
  edit(text() + '\nKeep this note.');
  const draft = text();
  await stage(b);
  expect(text()).toBe(draft);
  expect(sent).toHaveLength(0);
  await send();
  expect(sent[0].context.attrs.command_review).toEqual(a.origin);
  await stage({ ...b });
  expect(text()).toBe(b.prompt);
  await send();
  expect(sent[1].context.attrs.command_review).toEqual(b.origin);
});

it('does not leave the review lock on a discarded composer', async () => {
  const { a, b } = await fixture();
  await stage(a);
  await act(async () => { view.update(render({ kind: 'extensions' })); });
  expect(view.root.findAllByType(Thread)).toHaveLength(0);
  await stage(b);
  expect(text()).toBe(b.prompt);
});

it('rejects combined review text even when a second identity was pasted manually', async () => {
  const { a, b, sent } = await fixture();
  await stage(a);
  await act(async () => { await expect(thread().onSend(a.prompt + '\n\n' + b.prompt)).rejects.toThrow(); });
  expect(sent).toHaveLength(0);
  edit('Ordinary follow-up');
  await send();
  expect(sent[0].context.attrs?.command_review).toBeUndefined();
});

it('restores the original review when a session change interrupts validation before dispatch', async () => {
  const { a, sent, response, readCommands } = await fixture();
  await stage(a);
  const original = 'Preserve my note.\n' + text();
  edit(original);
  const open = (id: string) => act(async () => { view.root.findByType(WorkspaceSidebar).props.onSession(id); });
  let resume: () => void;
  readCommands.mockImplementationOnce(() => new Promise(resolve => { resume = () => resolve(response); }));
  let pending: Promise<void>;
  await act(async () => { pending = thread().onSend(text()); });
  expect(readCommands).toHaveBeenCalledOnce();
  edit('');
  await open('other');
  await act(async () => {
    resume();
    await expect(pending).rejects.toThrow();
  });
  expect(text()).toBe('');
  expect(sent).toHaveLength(0);
  await open('s');
  expect(text()).toBe(original);
  await send();
  expect(sent[0].content).toBe(original);
  expect(sent[0].context.attrs.command_review).toEqual(a.origin);
  expect(readCommands).toHaveBeenCalledTimes(2);
});

it('keeps uncertain review A available while review B occupies the composer', async () => {
  const { a, b, monitor, sent } = await fixture();
  monitor.mockImplementationOnce(() => { throw new Error('Lost run observation'); });
  await stage(a);
  await send();
  await act(async () => { view.update(render(a, false)); });
  await act(async () => { view.update(render(a)); });
  await stage(b);
  const restore = () => view.root.findByProps({ 'aria-label': '未确认的消息' }).findByType('button');
  await act(async () => { restore().props.onClick(); });
  expect(text()).toBe(b.prompt);
  await send();
  expect(sent[1].context.attrs.command_review).toEqual(b.origin);
  await act(async () => { restore().props.onClick(); });
  expect(text()).toBe(a.prompt);
  await send();
  expect(sent[2].context.attrs.command_review).toEqual(a.origin);
});

it('revalidates an accepted review after uncertain monitoring and refuses a corrected result', async () => {
  const { a, commands, sent, monitor, readCommands } = await fixture();
  monitor.mockImplementationOnce(() => { throw new Error('Lost run observation'); });
  await stage(a);
  await send();
  expect(sent[0].context.attrs.command_review).toEqual(a.origin);
  await act(async () => { view.update(render(a, false)); });
  await act(async () => { view.update(render(a)); });
  const restore = view.root.findByProps({ 'aria-label': '未确认的消息' }).findByType('button');
  expect(restore.props.disabled).toBe(false);
  await act(async () => { restore.props.onClick(); });
  expect(text()).toBe(a.prompt);
  commands[0].exit_code = 0;
  await act(async () => { await expect(thread().onSend(text())).rejects.toThrow(); });
  expect(readCommands).toHaveBeenCalledTimes(2);
  expect(sent).toHaveLength(1);
  commands[0].exit_code = 7;
  await send();
  expect(sent[1].context.attrs.command_review).toEqual(a.origin);
});
