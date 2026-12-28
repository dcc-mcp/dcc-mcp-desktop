import { readFileSync } from 'node:fs';
import { parse } from 'postcss';
import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentInstallPlan } from '../../api/agentInstall';
import { allAgentInstallPlans } from '../../lib/agentInstallPlan';
import type { DetectedAgent } from '../../types/agent';
import { AgentInstallPanelHost } from './AgentInstallPanelHost';
import { agentInstallCopy } from './agentInstallCopy';
import { AgentInstallPanel } from '../../vendor/agent-install-panel/agent-install-panel';

const api = vi.hoisted(() => ({
  language: 'en-US',
  plans: vi.fn(), scan: vi.fn(), install: vi.fn(), invalidate: vi.fn(), copy: vi.fn(), open: vi.fn(),
}));
vi.mock('../../api/agentInstall', () => ({ listAgentInstallPlans: api.plans, installAgentViaVx: api.install }));
vi.mock('../../api/workbenchCommands', () => ({ scanLocalAgents: api.scan, openExternalUrl: api.open }));
vi.mock('../../api/tauriCommands', () => ({ invalidateAgentScan: api.invalidate }));
vi.mock('../../lib/useAssistantReadiness', () => ({ invalidateAssistantReadiness: vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: api.language } }),
}));

const plan: AgentInstallPlan = {
  id: 'claude-code', displayName: 'Claude Code', support: 'vx', officialUrl: '',
  vxTool: 'claude', displayCommand: 'vx install claude', scope: 'vx_managed',
  managedEntrypointAvailable: true, executionAllowed: true,
};
const empty: DetectedAgent = {
  id: 'claude-code', display_name: 'Claude Code', installed: false, connected: false,
  config_path: null, version: 'not detected', supported_ingress: [],
};
const installed = { ...empty, id: 'claude', version: 'detected', executable: 'claude.cmd', installed: true };
const published = vi.fn();
let view: ReturnType<typeof create>;
async function render(refreshToken = 0) {
  await act(async () => {
    const host = createElement(AgentInstallPanelHost, { refreshToken, onAgentsChanged: published });
    if (view) view.update(host);
    else view = create(host);
  });
}
const rows = () => view.root.findAllByType('article');
const row = (id: string) => view.root.findByProps({ 'data-tool-id': id });
const find = (id: string) => view.root.findAllByProps({ 'data-testid': id });
const toggle = (id: string) => act(() => { row(id).findByType('h3').findByType('button').props.onClick(); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('navigator', { clipboard: { writeText: api.copy } });
  api.language = 'en-US';
  api.plans.mockResolvedValue([plan]);
  api.scan.mockResolvedValue([installed]);
});
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it('matches the first-run inventory without substituting a supported IDE for an installed command', async () => {
  const names = ['Codex', 'Claude Code', 'GitHub Copilot CLI', 'Gemini CLI', 'OpenClaw', 'OpenCode',
    'Node.js + npm', 'CodeBuddy', 'Cursor', 'Qwen Code', 'Pi'];
  const catalogue = allAgentInstallPlans();
  api.plans.mockResolvedValue(catalogue.map(item => ({ ...item, nativePrerequisiteDetected: item.id === 'node' })));
  const tools = ['codex', 'claude', 'gh-copilot', 'gemini', 'openclaw', 'opencode', 'codebuddy', 'cursor-agent', 'qwen', 'pi'];
  api.scan.mockResolvedValue(tools.map(id => ({
    ...empty, id, display_name: id, version: 'detected', installed: true, executable: id + '.cmd',
  })));
  await render();
  const overview = find('first-use-agent-install-panel')[0];
  const articles = overview.findAllByType('article');
  expect(articles.map(item => item.findByProps({ className: 'dcc-agent-name' }).children.join(''))).toEqual(names);
  expect(articles.map(item => item.findByProps({ role: 'img' }).props['aria-label']))
    .toEqual(names.map(name => name === 'Node.js + npm' ? 'Node.js' : name));
  expect(overview.findAllByProps({ 'data-tool-id': 'antigravity' })).toHaveLength(0);
  const more = view.root.findByProps({ className: 'dcc-agent-inventory-more' });
  expect(more.findByType('summary').findByProps({ children: 'Google Antigravity' })).toBeTruthy();
  expect(row('antigravity').props['data-status']).toBe('not-installed');
  expect(row('antigravity').findAllByProps({ 'data-testid': 'action-install' })).toHaveLength(0);
  expect(api.copy).not.toHaveBeenCalled();
  expect(api.install).not.toHaveBeenCalled();
  expect(api.open).not.toHaveBeenCalled();
});

it('summarizes eleven local tools once and keeps each verification action out of the initial overview', async () => {
  api.language = 'zh-CN';
  const copy = agentInstallCopy(api.language);
  const catalogue = allAgentInstallPlans();
  api.plans.mockResolvedValue(catalogue.map(item => ({ ...item, nativePrerequisiteDetected: item.id === 'node' })));
  api.scan.mockResolvedValue(catalogue.filter(item => item.id !== 'node').map(item => ({
    ...empty, id: item.id, display_name: item.displayName, version: 'detected', installed: true,
  })));
  await render();
  const overview = find('first-use-agent-install-panel')[0];
  const strings = overview.findAll(node => node.children.some(child => typeof child === 'string'))
    .flatMap(node => node.children.filter(child => typeof child === 'string'));
  expect(rows()).toHaveLength(11);
  expect(find('action-recheck')).toHaveLength(0);
  expect(strings.join('').split(copy.detected)).toHaveLength(2);
  expect(strings.filter(text => text === copy.note)).toHaveLength(1);
  expect(strings).not.toContain(copy.evidence.reported);
  expect(overview.findByType('h2').findByType('span').children).toEqual(['11']);
  for (const tool of rows()) {
    const disclosure = tool.findByType('button');
    expect(disclosure.props['aria-expanded']).toBe(false);
    const slot = disclosure.findByProps({ className: 'dcc-agent-mark' });
    expect(slot.props['aria-hidden']).toBe('true');
    const node = tool.props['data-tool-id'] === 'node';
    const glyph = node ? slot.findByType('img') : slot.findByType('svg');
    expect(Number(glyph.props.width)).toBe(20);
    expect(Number(glyph.props.height)).toBe(20);
    if (node) {
      expect(glyph.props.src).toBe('/branding/tools/nodejs.svg');
      expect(glyph.props.className).toContain('object-contain');
      expect(slot.findByProps({ role: 'img' }).props['aria-label']).toBe('Node.js');
    } else {
      expect(glyph.props.className ?? '').not.toContain('lucide');
    }
    expect(disclosure.findAllByType('svg').some(icon => icon.props.className?.includes('lucide-bot'))).toBe(false);
  }
  expect(api.install).not.toHaveBeenCalled();
  expect(api.scan).toHaveBeenCalledOnce();
});

it('renders the actual panel with discovered aliases first and includes unplanned local tools once', async () => {
  api.plans.mockResolvedValue([{ ...plan, id: 'missing', displayName: 'Other' }, plan]);
  const qwen = { ...installed, id: 'qwen-code', display_name: 'Qwen Code', executable: 'qwen.cmd' };
  api.scan.mockResolvedValue([empty, installed, qwen, { ...qwen, id: 'qwen' }]);
  await render();
  expect(rows().map(item => item.props['data-tool-id'])).toEqual(['claude-code', 'qwen-code', 'missing']);
  expect(row(plan.id).props['data-status']).toBe('installed');
  expect(row('qwen-code').findAllByProps({ 'data-testid': 'action-install' })).toHaveLength(0);
  expect(row(plan.id).findAllByProps({ 'data-testid': 'action-install' })).toHaveLength(0);
  expect(row('missing').findAllByProps({ 'data-testid': 'action-install' })).toHaveLength(1);
  expect(view.root.findAllByType('code')).toHaveLength(0);
  expect(view.root.findAllByProps({ role: 'radio' })).toHaveLength(0);
  expect(api.install).not.toHaveBeenCalled();
});

it('reveals only the detected command on demand and ignores a stale install or retry action', async () => {
  api.plans.mockResolvedValue([plan, { ...plan, id: 'missing', displayName: 'Missing tool' }]);
  await render();
  const panel = view.root.findByType(AgentInstallPanel);
  await act(async () => {
    await panel.props.onAction({ type: 'install', toolId: plan.id });
    await panel.props.onAction({ type: 'retry-install', toolId: plan.id });
    await panel.props.onAction({ type: 'copy-command', toolId: plan.id });
  });
  expect(api.install).not.toHaveBeenCalled();
  expect(api.copy).not.toHaveBeenCalled();
  toggle(plan.id);
  expect(row(plan.id).findAllByType('code')).toHaveLength(0);
  act(() => find('agent-install-show-commands')[0].props.onChange({ target: { checked: true } }));
  expect(row(plan.id).findByType('code').children).toEqual(['claude.cmd']);
  expect(find('action-copy-install-command')).toHaveLength(0);
  await act(async () => { find('action-copy-command')[0].props.onClick(); });
  expect(api.copy).toHaveBeenCalledExactlyOnceWith('claude.cmd');
});

it('keeps missing install commands and official downloads available without exposing detected paths', async () => {
  const missing = { ...plan, id: 'missing', displayName: 'Missing', displayCommand: 'vx install missing' };
  const official = { ...plan, id: 'official', displayName: 'Official', support: 'official', officialUrl: 'fixture', displayCommand: null };
  api.plans.mockResolvedValue([plan, missing, official]);
  await render();
  const other = find('agent-install-other-tools')[0];
  expect(other.findAllByProps({ 'data-testid': 'action-install' })).toHaveLength(1);
  expect(other.findAllByProps({ 'data-testid': 'action-open-official-download' })).toHaveLength(1);
  expect(view.root.findAllByType('code')).toHaveLength(0);
  act(() => find('agent-install-show-install-commands')[0].props.onChange({ target: { checked: true } }));
  expect(view.root.findByType('code').children).toEqual([missing.displayCommand]);
  toggle(plan.id);
  expect(row(plan.id).findAllByType('code')).toHaveLength(0);
  expect(api.install).not.toHaveBeenCalled();
  expect(api.open).not.toHaveBeenCalled();
});

it('does not publish a false absence on failure and recovers through a fresh scan', async () => {
  api.scan.mockRejectedValueOnce(new Error('fixture failure'));
  await render();
  expect(find('agent-install-recheck').length).toBe(1);
  expect(find('action-install')).toHaveLength(0);
  expect(published).not.toHaveBeenCalled();
  await act(async () => { find('agent-install-recheck')[0].props.onClick(); });
  expect(api.invalidate).toHaveBeenCalledOnce();
  expect(row(plan.id).props['data-status']).toBe('installed');
  expect(published).toHaveBeenCalledExactlyOnceWith([installed]);
});

it('retains VX provenance and conflicts, revealing and rechecking only the selected tool', async () => {
  const copy = agentInstallCopy();
  api.plans.mockResolvedValueOnce([
    { ...plan, managedExecutable: 'managed/claude.cmd' },
    { ...plan, id: 'codex', displayName: 'Codex', managedExecutable: 'managed/codex.cmd' },
  ]);
  await render();
  expect(row(plan.id).props['data-status']).toBe('conflict');
  expect(row('codex').props['data-status']).toBe('installed');
  expect(view.root.findAllByProps({ title: copy.evidence.managed })).toHaveLength(2);
  expect(find('action-recheck')).toHaveLength(0);
  toggle(plan.id);
  expect(row(plan.id).findByProps({ children: copy.conflict })).toBeTruthy();
  act(() => find('agent-install-show-commands')[0].props.onChange({ target: { checked: true } }));
  expect(view.root.findByType('code').children).toEqual(['claude.cmd']);
  toggle('codex');
  expect(row(plan.id).findByType('button').props['aria-expanded']).toBe(false);
  expect(row('codex').findByType('p').children).toEqual([copy.evidence.managed]);
  expect(view.root.findAllByType('code')).toHaveLength(0);
  expect(find('agent-install-show-commands')[0].props.checked).toBe(false);
  const controls = row('codex').findByType('h3').findByType('button').props;
  expect(controls['aria-expanded']).toBe(true);
  expect(row('codex').findByProps({ id: controls['aria-controls'] }).props.hidden).toBe(false);
  expect(api.scan).toHaveBeenCalledOnce();
  await act(async () => { find('action-recheck')[0].props.onClick(); });
  expect(api.scan).toHaveBeenCalledTimes(2);
  expect(api.invalidate).toHaveBeenCalledOnce();
  expect(rows().map(item => item.props['data-tool-id'])).toEqual([plan.id]);
  expect(row(plan.id).props['data-status']).toBe('installed');
  expect(find('action-recheck')).toHaveLength(0);
  expect(api.install).not.toHaveBeenCalled();
  expect(api.open).not.toHaveBeenCalled();
});

it('keeps successful local discovery when the plan service is unavailable', async () => {
  api.plans.mockRejectedValueOnce(new Error('fixture plans unavailable'));
  await render();
  expect(row(plan.id).props['data-status']).toBe('installed');
  expect(find('action-install')).toHaveLength(0);
  expect(find('action-open-official-download')).toHaveLength(0);
  expect(published).toHaveBeenCalledExactlyOnceWith([installed]);
});

it('does not grant an installation when local search is incomplete or only configuration exists', async () => {
  api.scan.mockResolvedValue([{ ...empty, detected_from: ['limited search'] }]);
  await render();
  expect(row(plan.id).props['data-status']).toBe('unavailable');
  expect(find('action-install')).toHaveLength(0);
  api.scan.mockResolvedValue([{ ...empty, installed: true, config_path: 'fixture', detected_from: ['config'] }]);
  await render(1);
  expect(find('action-install')).toHaveLength(0);
  expect(row(plan.id).props['data-status']).toBe('unavailable');
});

it('shows an existing Node pair without inferring a version from file metadata', async () => {
  api.plans.mockResolvedValue([{ ...plan, id: 'node', displayName: 'Node.js 22 + npm', nativePrerequisiteDetected: true }]);
  api.scan.mockResolvedValue([empty]);
  await render();
  expect(row('node').props['data-status']).toBe('installed');
  const title = row('node').findByType('h3').findByProps({ title: 'Node.js + npm' });
  expect(title.children.join('')).not.toContain('22');
  toggle('node');
  expect(row('node').findByType('p').children).toContain(agentInstallCopy().evidence.prerequisite);
  expect(find('action-install')).toHaveLength(0);
});

it('accepts a scan that reports installed commands without returning private executable paths', async () => {
  api.plans.mockResolvedValue([]);
  api.scan.mockResolvedValue([
    { ...empty, installed: true, version: '1.0.0', config_path: 'fixture/config' },
    { ...empty, id: 'codex', version: 'not_installed', config_path: 'fixture/other' },
  ]);
  await render();
  expect(rows().map(item => item.props['data-tool-id'])).toEqual(['claude-code']);
  expect(row(plan.id).props['data-status']).toBe('installed');
  toggle(plan.id);
  expect(row(plan.id).findByType('p').children).toContain(agentInstallCopy().evidence.reported);
  expect(find('action-install')).toHaveLength(0);
  expect(find('agent-install-show-commands')).toHaveLength(0);
});

it('does not expose an empty inventory as a list of missing commands', async () => {
  api.scan.mockResolvedValue([]);
  await render();
  expect(find('agent-install-recheck')).toHaveLength(1);
  expect(find('action-install')).toHaveLength(0);
  expect(rows()).toHaveLength(0);
  expect(published).not.toHaveBeenCalled();
});

it('does not present commands or paths when there are none to reveal', async () => {
  api.scan.mockResolvedValue([empty]);
  api.plans.mockResolvedValue([{ ...plan, searchLimited: true }]);
  await render();
  expect(find('agent-install-show-commands')).toHaveLength(0);
  expect(view.root.findAllByType('input')).toHaveLength(0);
  expect(find('action-install')).toHaveLength(0);
});

it('ignores an old action after a newer discovery and keeps the current tool visible', async () => {
  api.scan.mockResolvedValueOnce([empty]).mockResolvedValueOnce([installed]);
  await render();
  const stale = view.root.findByType(AgentInstallPanel).props.onAction;
  await render(1);
  await act(async () => { await stale({ type: 'install', toolId: plan.id }); });
  expect(api.install).not.toHaveBeenCalled();
  expect(row(plan.id).props['data-status']).toBe('installed');
});

it('avoids a second simulated install on rapid activation and keeps newer discovery authoritative', async () => {
  let finish!: (result: unknown) => void;
  api.scan.mockResolvedValueOnce([empty]).mockResolvedValueOnce([installed]);
  api.install.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await render();
  const action = view.root.findByType(AgentInstallPanel).props.onAction;
  let installing!: Promise<void>;
  await act(async () => {
    installing = action({ type: 'install', toolId: plan.id });
    await action({ type: 'install', toolId: plan.id });
  });
  expect(api.install).toHaveBeenCalledTimes(1);
  await render(1);
  await act(async () => { finish({ status: 'failed', agentId: plan.id }); await installing; });
  expect(row(plan.id).props['data-status']).toBe('installed');
  expect(find('action-retry-install')).toHaveLength(0);
  expect(api.scan).toHaveBeenCalledTimes(2);
});

it('keeps a recheck available when an older host has no plans and reports no commands', async () => {
  api.plans.mockResolvedValue([]);
  api.scan.mockResolvedValue([empty]);
  await render();
  expect(find('agent-install-recheck')).toHaveLength(1);
  expect(find('action-install')).toHaveLength(0);
});

it('handles a rejected install request without exposing transport details', async () => {
  api.scan.mockResolvedValueOnce([empty]);
  api.install.mockRejectedValueOnce(new Error('private fixture detail'));
  await render();
  await act(async () => {
    await view.root.findByType(AgentInstallPanel).props.onAction({ type: 'install', toolId: plan.id });
  });
  expect(view.root.findByProps({ role: 'alert' }).children.join('')).not.toContain('private fixture detail');
  expect(find('action-recheck')).toHaveLength(1);
  await act(async () => { find('action-recheck')[0].props.onClick(); });
  expect(view.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
  expect(row(plan.id).props['data-status']).toBe('installed');
});

it.each([['en-US', 'Detected on this computer'], ['zh-CN', '本机已发现'], ['ja-JP', 'このコンピューターで検出']])(
  'describes local discovery in %s without reporting a login or a usable chat', async (locale, label) => {
    api.language = locale;
    api.scan.mockResolvedValue([{ ...installed, connected: true }]);
    await render();
    const tool = row(plan.id);
    expect(view.root.findByProps({ role: 'status' }).findByType('h2').children).toContain(label);
    toggle(plan.id);
    expect(tool.findByType('p').children.join('')).toContain(agentInstallCopy(locale).configured);
    expect(tool.findAllByProps({ 'data-testid': 'action-open-login' })).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).not.toContain('guidance.install.signedIn');
    expect(JSON.stringify(view.toJSON())).not.toContain('guidance.assistant.available');
  },
);

it('keeps the narrow layout scoped to this host with wrappable commands and an explicit focus ring', () => {
  const css = readFileSync('src/components/guidance/agentInstall.css', 'utf8');
  expect(css).toContain('@container');
  expect(css).toContain('minmax(0, 1fr)');
  expect(css).toContain('overflow-wrap: anywhere');
  expect(css).toContain('flex-direction: row');
  expect(css).toContain(':focus-visible');
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
});

it('sizes the overview from its own content width and protects long tool names and touch targets', () => {
  const css = parse(readFileSync('src/components/guidance/agentInstall.css', 'utf8'));
  const columns = new Map<string, string>();
  const rules = new Map<string, string>();
  css.walkRules(rule => {
    if (rule.selector === '.dcc-agent-inventory .dcc-agent-grid') {
      const parent = rule.parent;
      const condition = parent.type === 'atrule' ? `${parent.name} ${parent.params}` : 'default';
      rule.walkDecls('grid-template-columns', decl => { columns.set(condition, decl.value); });
    }
    if (rule.selector === '.dcc-agent-inventory .dcc-agent-name' ||
        rule.selector === '.dcc-agent-inventory .dcc-agent-toggle') {
      rule.walkDecls(decl => { rules.set(decl.prop, decl.value); });
    }
  });
  expect(columns.get('default')).toBe('minmax(0, 1fr)');
  expect(columns.get('container agent-inventory (min-width: 424px)')).toBe('repeat(2, minmax(0, 1fr))');
  expect(columns.get('container agent-inventory (min-width: 640px)')).toBe('repeat(3, minmax(0, 1fr))');
  const mark = new Map<string, string>();
  css.walkRules(rule => {
    if (rule.selector.startsWith('.dcc-agent-inventory .dcc-agent-mark,')) {
      rule.walkDecls(decl => { mark.set(decl.prop, decl.value); });
    }
  });
  expect(mark.get('width')).toBe('24px');
  expect(mark.get('height')).toBe('24px');
  expect(mark.get('place-items')).toBe('center');
  expect(mark.get('overflow')).toBe('visible');
  expect(mark.get('background')).toBe('transparent');
  expect(mark.get('border-radius')).toBe('0');
  expect(rules.get('min-height')).toBe('44px');
  expect(rules.get('white-space')).toBe('nowrap');
  expect(rules.get('text-overflow')).toBe('ellipsis');
  expect(rules.get('min-width')).toBe('0');
});
