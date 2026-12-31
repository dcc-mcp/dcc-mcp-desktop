import { act, createElement as h, type ComponentProps } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AgentComposerStatusTray } from '@auroraview/agent-ui/composer-status-tray';
import { useComposerBudget } from '../hooks/useComposerBudget';
import { ComposerContextGauge } from './ComposerContextGauge';
import { ComposerStatusTray } from './ComposerStatusTray';
import { ChecklistProgressRing } from './guidance/OnboardingChecklistCard';

const api = vi.hoisted(() => ({ read: vi.fn(), compact: vi.fn() }));
vi.mock('../api/contextBudgetClient', () => ({ fetchSessionUsage: api.read, compactSessionNow: api.compact, formatCompactTokens: String }));
vi.mock('react-i18next', async load => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (key: string, options?: object) => key + (options ? JSON.stringify(options) : ''),
    i18n: { language: 'en-US' },
  }),
}));

let view: ReactTestRenderer | undefined;
const props = {
  open: true, sessionId: 'a', fastMode: false, persistentMode: false,
  onError: vi.fn(), onClose: vi.fn(), onToggleFast: vi.fn(), onTogglePersistent: vi.fn(), onCompacted: vi.fn(),
};
type FixtureProps = Omit<ComponentProps<typeof ComposerStatusTray>, 'budget'> & {
  sessionId?: string;
  isRunning?: boolean;
  gauge?: boolean;
  onCompacted: (saved: number) => void;
  onError: (error: string) => void;
};

function Fixture({ sessionId, isRunning, gauge, onCompacted, onError, ...controls }: FixtureProps) {
  const budget = useComposerBudget({ sessionId, isRunning, enabled: controls.open || !!gauge, onCompacted, onError });
  return h('div', null,
    h(ComposerStatusTray, { ...controls, budget }),
    gauge && h(ComposerContextGauge, { usage: budget.snapshot?.usage, memoryLines: 6,
      memoryPct: 3, open: controls.open, onToggle: controls.onClose }),
    h('button', { id: 'shortcut', onClick: budget.compact }));
}

async function render(change: Partial<FixtureProps> = {}) {
  await act(async () => {
    const tree = h(Fixture, { ...props, ...change });
    if (view) view.update(tree);
    else view = create(tree);
  });
}
const slot = (name: string) => view!.root.findByProps({ 'data-slot': name });
const tray = () => view!.root.findByType(AgentComposerStatusTray).props;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const usage = (sessionId: string, usedPercent = 30) => ({
  sessionId, usage: { contextUsed: 30, contextWindow: 100, usedPercent },
  rateLimits: { limits: [{ label: 'Weekly', usedPercent: 25, resetsAt: 1800000000 }, { label: 'Daily', usedPercent: 60, detail: 'Other' }] },
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
  api.read.mockImplementation(async (id: string) => usage(id));
});
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('uses SDK values and lets the host handle eligible controls and Escape', async () => {
  await render({ open: false });
  expect(api.read).not.toHaveBeenCalled();
  await render({ persistentAvailable: true });
  expect(tray().sessionId).toBe('a');
  expect(slot('status-context').children.join('')).toContain('"pct":70');
  expect(tray().rateLimits[0].resetLabel).toContain('guidance.slash.resetAt');
  expect(tray().rateLimits[1].detail).toBe('Other');
  expect(view!.root.findAllByProps({ role: 'progressbar' }).map(el => el.props['aria-valuenow'])).toEqual([75, 40]);
  act(() => {
    slot('status-fast-toggle').props.onClick();
    slot('status-persistent-toggle').props.onClick();
    window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  });
  expect(props.onToggleFast).toHaveBeenCalledOnce();
  expect(props.onTogglePersistent).toHaveBeenCalledOnce();
  expect(props.onClose).toHaveBeenCalledOnce();
});

it('withholds draft actions, allows stopping an active mode and ignores a stale read', async () => {
  const old = deferred<ReturnType<typeof usage>>();
  api.read.mockReturnValueOnce(old.promise);
  await render();
  await render({ sessionId: 'draft:local', memoryLines: 6 });
  await act(async () => old.resolve(usage('a')));
  expect(api.read).toHaveBeenCalledTimes(1);
  expect(tray().contextUsed).toBeUndefined();
  expect(slot('status-context').children.join('')).toContain('"lines":6');
  for (const name of ['status-copy-id', 'status-persistent-toggle', 'status-compact-btn']) {
    expect(view!.root.findAllByProps({ 'data-slot': name })).toHaveLength(0);
  }
  await render({ sessionId: 'b', persistentMode: true });
  expect(slot('status-persistent-toggle').props['aria-pressed']).toBe(true);
  await render({ sessionId: 'b', isRunning: true });
  expect(api.read).toHaveBeenLastCalledWith('b');
});

it('coalesces compactions and only accepts an active matching receipt', async () => {
  const pending = deferred<unknown>();
  api.compact.mockReturnValueOnce(pending.promise);
  await render();
  const compact = tray().onCompact;
  act(() => { void compact(); void compact(); });
  expect(api.compact).toHaveBeenCalledExactlyOnceWith('a', { mode: 'managed' });
  expect(slot('status-compact-btn').props.disabled).toBe(true);
  await render({ sessionId: 'b' });
  const receipt = { ...usage('b', 20), ok: true, compaction: { savedTokens: 10 } };
  await act(async () => pending.resolve({ ...receipt, sessionId: 'a' }));
  expect(props.onCompacted).not.toHaveBeenCalled();
  api.compact.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(receipt);
  await act(async () => tray().onCompact());
  expect(tray().compacting).toBe(false);
  expect(props.onError).toHaveBeenCalledWith('unavailable');
  expect(props.onCompacted).not.toHaveBeenCalled();
  await act(async () => tray().onCompact());
  expect(props.onCompacted).toHaveBeenCalledExactlyOnceWith(10);
  expect(tray().contextUsedPercent).toBe(20);
});

it('shares the SDK gauge and receipt between the trigger, tray and direct shortcut', async () => {
  const arc = () => view!.root.findByProps({ 'data-ring-id': 'context' }).findByProps({ className: 'av-agent-usage-arc' });
  const button = () => view!.root.findByProps({ 'data-testid': 'composer-context-ring-btn' });
  await render({ open: false, gauge: true });
  const before = arc().props.d;
  expect(button().props['aria-label']).toContain('30 / 100 (30%)');
  act(() => button().props.onClick());
  expect(props.onClose).toHaveBeenCalledOnce();
  await render({ gauge: true });
  expect(api.read).toHaveBeenCalledOnce();
  const receipt = deferred<unknown>();
  api.compact.mockReturnValueOnce(receipt.promise);
  act(() => { void view!.root.findByProps({ id: 'shortcut' }).props.onClick(); void tray().onCompact(); });
  expect(api.compact).toHaveBeenCalledOnce();
  await act(async () => receipt.resolve({ ...usage('a', 10), ok: true,
    usage: { contextUsed: 10, contextWindow: 100 }, compaction: { savedTokens: 20 } }));
  expect(arc().props.d).not.toBe(before);
  expect(button().props['aria-label']).toContain('10 / 100 (10%)');
  expect(tray().contextUsed).toBe(10);
  expect(tray().rateLimits).toHaveLength(2);
  expect(props.onCompacted).toHaveBeenCalledExactlyOnceWith(20);
  await render({ gauge: true, sessionId: 'draft:x' });
  expect(button().props['aria-label']).toContain('6/200 (3%)');
  expect(view!.root.findByProps({ id: 'shortcut' }).props.onClick).toBeUndefined();
});

it('never restores an earlier read after compaction or applies a mismatched receipt', async () => {
  const read = deferred<unknown>();
  api.read.mockReturnValueOnce(read.promise);
  await render({ gauge: true });
  api.compact.mockResolvedValueOnce({ ...usage('a', 100), ok: true, compaction: { savedTokens: 1 } })
    .mockResolvedValueOnce({ ...usage('other', 10), ok: true, compaction: { savedTokens: 5 } });
  await act(async () => tray().onCompact());
  await act(async () => read.resolve(usage('a', 15)));
  await act(async () => tray().onCompact());
  expect(tray().contextUsedPercent).toBe(100);
  expect(view!.root.findByProps({ className: 'av-agent-usage-arc' }).props.stroke).toBe('var(--dcc-danger)');
  expect(props.onCompacted).toHaveBeenCalledExactlyOnceWith(1);
});

it('uses the shared ring for onboarding progress and handles an empty checklist', () => {
  act(() => { view = create(h(ChecklistProgressRing, { completed: 3, total: 4, size: 26 })); });
  const arcs = () => view!.root.findByProps({ 'data-ring-id': 'checklist' }).findAllByProps({ className: 'av-agent-usage-arc' });
  expect(view!.root.findByType('svg').props.width).toBe(26);
  expect(arcs()).toHaveLength(1);
  act(() => view!.update(h(ChecklistProgressRing, { completed: 0, total: 0 })));
  expect(arcs()).toHaveLength(0);
});
