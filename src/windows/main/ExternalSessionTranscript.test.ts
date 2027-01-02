import { act, createElement as h } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import i18n from '../../i18n';
import { useExternalSessionsStore } from '../../stores/useExternalSessionsStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { ExternalSessionLiveView } from './ExternalSessionLiveView';
import { cuemeshClient } from '../../api/cuemeshClient';
import type { LiveExternalMessage, LiveExternalSessionSummary } from '../../types/externalSessions';

const initial = useWorkbenchStore.getState();
const external = useExternalSessionsStore.getState();
const language = i18n.language;
const session: LiveExternalSessionSummary = {
  id: 'ext:codex:fixture', source: 'codex', external_id: 'fixture', title: 'Foreign transcript fixture',
  preview: '', project_dir: '/fixture/external-project', space_name: 'fixture', git_branch: null,
  updated_at: '2027-01-02T00:00:00Z', updated_epoch: 1, message_count: 1,
  file_path: '/fixture/turn.jsonl', resume_command: null,
};
const long = 'segment'.repeat(80);
const messages: LiveExternalMessage[] = [{
  id: 'reply', role: 'assistant', timestamp: null, model: long,
  text: ['Long ' + long, '', 'Inline `' + long + '` and [Same name](report.log).',
    '', '[Missing](missing.rs) [Remote](file://foreign-host/project/remote.log)',
    '', '![Image](file:///C:/fixture/picture.png)',
    '', '~~~sh', long, '~~~', '', '| Column | Next |', '| --- | --- |', '| ' + long + ' | B |'].join('\n'),
  images: [{ src: 'file:///C:/fixture/foreign.png', alt: 'Foreign image' }],
}];
const openFile = vi.fn();
const openMedia = vi.fn();
const openBrowser = vi.fn();
const send = vi.fn();
const readWorkspaceFile = vi.fn();
let view: ReactTestRenderer;
let scroll: { scrollHeight: number; scrollTop: number; clientHeight: number };
const displayed = () => JSON.stringify(view.toJSON());
const panel = () => view.root.findAllByProps({ 'data-testid': 'external-file-reference-preview' });
const clickFile = async (label: string) => {
  const renderedLabel = { 'report.log': 'Same name', 'missing.rs': 'Missing', 'remote.log': 'Remote' }[label] || label;
  const button = view.root.findAllByType('button').find(node =>
    node.props.title === label || node.props.title?.includes(label) || node.children.includes(renderedLabel) ||
    node.findAllByType('span').some(span => span.children.includes(renderedLabel)));
  expect(button, label).toBeTruthy();
  await act(async () => button!.props.onClick());
};

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: new URL('http://127.0.0.1:7474/'),
    setTimeout, clearTimeout, setInterval, clearInterval, innerWidth: 800, innerHeight: 720,
    requestAnimationFrame: vi.fn(), cancelAnimationFrame: vi.fn(),
  }));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected request')));
  vi.spyOn(cuemeshClient, 'readWorkspaceFile').mockImplementation(readWorkspaceFile);
  await i18n.changeLanguage('en-US');
  useExternalSessionsStore.setState({ sessions: [session], activeSession: session,
    activeMessages: messages, detailLoaded: true, detailLoading: false, detailError: null,
    refreshSessions: vi.fn(), refreshActiveSession: vi.fn(),
  });
  // Deliberately set a distinct local project with the same filename.
  useWorkbenchStore.setState({
    activeThreadId: 'local', activeAgentId: 'voxy-lead', cuemeshOnline: false,
    threads: [{ id: 'local', title: 'Unrelated local workspace', agentId: 'voxy-lead',
      cuemeshSessionId: 'local', projectDir: '/fixture/local-project', turns: [],
      eventCursor: 0, running: false, updatedAt: '' }],
    workspaceFiles: [{ path: '/fixture/local-project/report.log', name: 'report.log',
      relativePath: 'report.log', ext: '.log', language: 'text', sizeBytes: 42, updatedAt: '', source: 'workspace' }],
    openFileInRightPane: openFile, openMediaInRightPane: openMedia, openBrowserTab: openBrowser,
    sendPrompt: send, showToast: vi.fn(),
  });
  scroll = { scrollHeight: 1000, scrollTop: 0, clientHeight: 300 };
  await act(async () => {
    view = create(h(ExternalSessionLiveView, { embeddedInSettings: true }), {
      createNodeMock: element => element.props['data-testid'] === 'external-transcript-scroll' ? scroll : null,
    });
  });
});
afterEach(async () => {
  act(() => view.unmount());
  useWorkbenchStore.setState(initial, true);
  useExternalSessionsStore.setState(external, true);
  await i18n.changeLanguage(language);
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function noAutomaticAccess() {
  expect(openFile).not.toHaveBeenCalled();
  expect(openMedia).not.toHaveBeenCalled();
  expect(openBrowser).not.toHaveBeenCalled();
  expect(readWorkspaceFile).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
}

describe('external session transcript reference boundary', () => {
  it('opens reference-only state for same-named unrelated, missing and remote files', async () => {
    await clickFile('report.log');
    noAutomaticAccess();
    expect(panel()).toHaveLength(1);
    expect(displayed()).toContain('Source device unverified');
    expect(displayed()).toContain(session.title);
    expect(displayed()).toContain(session.project_dir);
    noAutomaticAccess();
    await clickFile('missing.rs');
    expect(panel()).toHaveLength(1);
    expect(panel()[0].findAll(node => node.children.includes('missing.rs'))).not.toHaveLength(0);
    await clickFile('remote.log');
    expect(displayed()).toContain('remote.log');
    noAutomaticAccess();
  });

  it('permits only an explicit local File preview and never associates it with the original', async () => {
    await clickFile('report.log');
    await act(async () => { await import('./cuemesh/StudioFilePreview'); });
    const dir = mkdtempSync(join(tmpdir(), 'external-transcript-fixture-'));
    const path = join(dir, 'chosen.log');
    try {
      writeFileSync(path, 'DISPOSABLE AUTHORIZED LOCAL TEXT');
      const file = new File([readFileSync(path, 'utf8')], 'chosen.log', { type: 'text/plain' });
      await act(async () => {
        const picker = view.root.findAllByType('input').find(node => node.props.type === 'file');
        expect(picker).toBeTruthy();
        picker!.props.onChange({ currentTarget: { files: [file], value: 'chosen.log' } });
      });
      expect(displayed()).toContain('DISPOSABLE AUTHORIZED LOCAL TEXT');
      expect(displayed()).toContain('not automatically associated');
      expect(displayed()).toContain('chosen.log');
      noAutomaticAccess();
      await act(async () => useExternalSessionsStore.setState({
        activeSession: { ...session, id: 'ext:codex:other', external_id: 'other' },
      }));
      expect(panel()).toHaveLength(0);
      expect(displayed()).not.toContain('DISPOSABLE AUTHORIZED LOCAL TEXT');
    } finally {
      unlinkSync(path);
      rmdirSync(dir);
    }
  });

  it('keeps path-derived images as references only', async () => {
    expect(view.root.findAllByType('img').some(img => /foreign\.png|picture\.png|api\/media/.test(img.props.src || ''))).toBe(false);
    expect(displayed()).toContain('Some image references are unavailable');
    await clickFile('Image');
    expect(panel()).toHaveLength(1);
    noAutomaticAccess();
  });

  it('preserves the reading position on updates and follows only at the tail', async () => {
    const stream = () => view.root.findAllByType('div').find(node =>
      node.props['data-testid'] === 'external-transcript-scroll' ||
      /overflow-y-auto.*py-6/.test(node.props.className || ''))!;
    expect(typeof stream().props.onScroll).toBe('function');
    expect(stream().props.className).toContain('external-transcript');
    expect(scroll.scrollTop).toBe(1000);
    scroll.scrollTop = 100;
    act(() => stream().props.onScroll({ currentTarget: scroll }));
    scroll.scrollHeight = 1500;
    await act(async () => useExternalSessionsStore.setState({ activeMessages: [...messages, {
      id: 'next', role: 'assistant', text: 'Stream update', model: null, timestamp: null,
    }] }));
    expect(scroll.scrollTop).toBe(100);
    scroll.scrollTop = 1200;
    act(() => stream().props.onScroll({ currentTarget: scroll }));
    scroll.scrollHeight = 1800;
    await act(async () => useExternalSessionsStore.setState({ activeMessages: [...messages, {
      id: 'tail', role: 'assistant', text: 'Tail update', model: null, timestamp: null,
    }] }));
    expect(scroll.scrollTop).toBe(1800);
    noAutomaticAccess();
  });
});
