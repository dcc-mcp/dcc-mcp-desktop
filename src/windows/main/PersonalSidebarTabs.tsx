import {
  Component, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore,
  type ReactNode,
} from 'react';
import { ApprovalCheckGlyph } from '../../components/ui/choiceIcons';
import { Activity, ChevronDown, ChevronRight, Settings2, Undo2 } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { manage_sidebar, sidebarPanel, type ManageSidebarParams } from '../../api/manageSidebar';
import { activeProject, sidebarRows } from '../../lib/personalSidebar/activity';
import type { SidebarTab } from '../../lib/personalSidebar/registry';
import type { SidebarSnapshot } from '../../lib/personalSidebar/runtime';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { usePersonalSidebarLabels } from './personalSidebarLabels';

interface Navigation {
  onThread: (threadId: string) => void;
  onApproval: (threadId: string, approvalId: string) => void;
}

const focus = 'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--dcc-link)]';
const button = `dcc-sidebar-action dcc-sidebar-caption shrink-0 whitespace-nowrap rounded-lg px-2 py-1 hover:bg-[var(--dcc-hover)] ${focus}`;
const row = `dcc-sidebar-row flex w-full min-w-0 shrink-0 items-center whitespace-nowrap rounded-lg text-left hover:bg-[var(--dcc-hover)] ${focus}`;

class TabBoundary extends Component<{ children: ReactNode; fallback: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <p role="alert" className="dcc-sidebar-caption px-2">{this.props.fallback}</p> : this.props.children;
  }
}

function TabContent({ tab, onThread, onApproval }: Navigation & { tab: SidebarTab }) {
  const labels = usePersonalSidebarLabels();
  const sources = tab.manifest.dataSources;
  const state = useWorkbenchStore(useShallow(s => ({
    threads: s.threads, activeThreadId: s.activeThreadId,
    lastResult: sources.includes('runs') ? s.lastResult : undefined,
    pendingApprovalsBySession: sources.includes('approvals') ? s.pendingApprovalsBySession : undefined,
    resolvingApprovalIds: sources.includes('approvals') ? s.resolvingApprovalIds : undefined,
  })));
  const [, tick] = useState(0);
  const rows = sidebarRows(tab, state, Date.now());
  const expires = rows.reduce((next, item) => item.expires ? Math.min(next, item.expires) : next, Infinity);
  useEffect(() => {
    if (!Number.isFinite(expires)) return;
    const timer = setTimeout(() => tick(n => n + 1), Math.min(2_147_483_647, Math.max(1, expires - Date.now())));
    return () => clearTimeout(timer);
  }, [expires]);

  if (!rows.length) return <p className="dcc-sidebar-caption px-2 py-1">{labels.empty}</p>;
  return (
    <div className="dcc-scroll-thin max-h-48 min-w-0 overflow-x-hidden overflow-y-auto">
      {rows.map(item => (
        <button
          key={JSON.stringify([item.threadId, item.approvalId])}
          type="button"
          title={item.title}
          onClick={() => item.approvalId ? onApproval(item.threadId, item.approvalId) : onThread(item.threadId)}
          className={row}
        >
          <span className="dcc-sidebar-item min-w-0 flex-1 truncate">{item.title}</span>
          <span className="dcc-sidebar-caption max-w-[45%] shrink-0 truncate">{item.status === 'failed' ? labels.runFailed : labels[item.status]}</span>
        </button>
      ))}
    </div>
  );
}

function Tabs({ snapshot, ...navigation }: Navigation & { snapshot: SidebarSnapshot }) {
  const labels = usePersonalSidebarLabels();
  const prefix = useId();
  const [selected, setSelected] = useState<string | null>(null);
  const { effective, registrations } = snapshot;
  const active = effective.find(tab => tab.id === selected);
  const select = (tab: SidebarTab) => {
    sidebarPanel.acknowledge(tab.id);
    setSelected(tab.id);
  };
  if (!effective.length) return null;
  return (
    <>
      <div role="tablist" aria-label={labels.heading} aria-orientation="vertical"
        className="dcc-scroll-thin max-h-48 min-w-0 overflow-x-hidden overflow-y-auto">
        {effective.map((tab, index) => {
          const { title, view } = tab.manifest;
          const Icon = view === 'review' ? ApprovalCheckGlyph : Activity;
          const open = tab === active;
          const unread = registrations.find(item => item.id === tab.id)?.unread ?? 0;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`${prefix}-${tab.id}`}
              data-personal-tab={tab.id}
              data-testid={`sidebar-tab-${tab.id}`}
              aria-label={unread ? `${title} · ${labels.unread} ${unread}` : title}
              aria-selected={open}
              aria-controls={open ? prefix : undefined}
              tabIndex={open || (!active && index === 0) ? 0 : -1}
              title={title}
              className={`${row} ${open ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]' : ''}`}
              onClick={() => open ? setSelected(null) : select(tab)}
              onKeyDown={event => {
                const count = effective.length;
                const next = {
                  ArrowDown: (index + 1) % count, ArrowUp: (index + count - 1) % count,
                  Home: 0, End: count - 1,
                }[event.key];
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  setSelected(null);
                } else if (typeof next === 'number') {
                  event.preventDefault();
                  select(effective[next]);
                  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
                }
              }}
            >
              <Icon size={16} className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">{title}</span>
              {unread > 0 && (
                <span aria-label={`${labels.unread} ${unread}`} className="dcc-sidebar-caption shrink-0 font-mono-tabular text-[var(--dcc-link)]">
                  {unread}
                </span>
              )}
              {open ? <ChevronDown size={14} className="shrink-0" /> : <ChevronRight size={14} className="shrink-0" />}
            </button>
          );
        })}
      </div>
      {active && (
        <div id={prefix} role="tabpanel" aria-labelledby={`${prefix}-${active.id}`}
          className="ml-2 min-w-0 border-l border-[var(--dcc-divider)] pl-1">
          <TabBoundary key={active.id} fallback={labels.unavailable}>
            <TabContent tab={active} {...navigation} />
          </TabBoundary>
        </div>
      )}
    </>
  );
}

function Review({ review }: { review: NonNullable<SidebarSnapshot['review']> }) {
  const labels = usePersonalSidebarLabels();
  const project = useWorkbenchStore(activeProject);
  const ref = useRef<HTMLDivElement>(null);
  const { operation, scope, id, before, after, permissions, token } = review;
  const manifest = after?.manifest ?? before?.manifest;
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, [token]);
  return (
    <div ref={ref} role="group" aria-label={labels.confirm} data-testid="sidebar-review"
      className="dcc-sidebar-caption my-1 min-w-0 space-y-1 rounded-lg border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-2 [overflow-wrap:anywhere]">
      <p className="font-medium text-[var(--dcc-text)]">{labels.confirm} · {labels[operation]}</p>
      <p><bdi>{manifest?.title}</bdi> · <bdi>{id}</bdi></p>
      <p>{labels[scope]}{scope === 'project' && <bdi> · {project}</bdi>}</p>
      {manifest && <p>{labels[manifest.view]} · {manifest.placement.modes.map(mode => labels.modes[mode]).join(' / ')}</p>}
      {after?.manifest && (
        <p>
          {labels.order} {before?.manifest && `${before.manifest.placement.order} → `}{after.manifest.placement.order}
          {!after.enabled && ` · ${labels.disabled}`}
        </p>
      )}
      {!after && operation === 'rollback' && <p>{labels.remove}</p>}
      {permissions.map(permission => <p key={permission}>{labels.permissions[permission]}</p>)}
      <div className="flex items-center justify-end gap-1">
        {[false, true].map(allow => (
          <button
            key={String(allow)}
            type="button"
            data-testid={allow ? 'sidebar-allow' : 'sidebar-deny'}
            className={`${button} ${allow ? 'bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)] hover:!bg-[var(--dcc-ink-btn)]' : ''}`}
            onClick={event => {
              if (!event.isTrusted) return;
              const result = sidebarPanel.decide(token, allow);
              if (allow && !result.ok) useWorkbenchStore.getState().showToast(labels.failed);
            }}
          >
            {allow ? labels.allow : labels.deny}
          </button>
        ))}
      </div>
    </div>
  );
}

function Management({ snapshot }: { snapshot: SidebarSnapshot }) {
  const labels = usePersonalSidebarLabels();
  const [error, setError] = useState(false);
  const propose = (request: ManageSidebarParams) => {
    setError(manage_sidebar(request).code !== 'approval_required');
  };
  return (
    <div className="dcc-sidebar-caption min-w-0 space-y-2 px-1 py-1">
      {snapshot.tabs.map(({ manifest, id, enabled, scope, reason }) => (
        <div key={scope + id} className="min-w-0 border-t border-[var(--dcc-divider)] pt-1">
          <p className="min-w-0 truncate text-[var(--dcc-text)]" title={manifest ? `${manifest.title} · ${id}` : id}>{manifest?.title || id}</p>
          <p className="min-w-0 truncate" title={labels[scope]}>{labels[scope]}</p>
          {!enabled && (
            <p className="leading-5">{reason === 'disabled' ? labels.disabled : reason === 'duplicate_id' ? labels.duplicate : labels.recovery}</p>
          )}
          {enabled && (
            <form
              className="flex min-w-0 items-center gap-1 py-1"
              onSubmit={event => {
                event.preventDefault();
                const input = event.currentTarget.elements.namedItem('order') as HTMLInputElement;
                propose({ operation: 'reorder', scope, id, order: input.valueAsNumber });
              }}
            >
              <input name="order" type="number" min={0} max={9999} step={1} required
                defaultValue={manifest.placement.order} aria-label={`${manifest.title} · ${labels.order}`}
                className={`dcc-sidebar-action min-w-0 flex-1 rounded bg-[var(--dcc-canvas)] px-1 py-1 font-mono-tabular ${focus}`} />
              <button type="submit" className={button}>{labels.reorder}</button>
            </form>
          )}
          <div className="flex items-center justify-end gap-1">
            {enabled ? (
              <button type="button" className={button} onClick={() => propose({ operation: 'disable', scope, id })}>{labels.disable}</button>
            ) : manifest && reason !== 'duplicate_id' && (
              <button type="button" className={button} onClick={() => propose({ operation: 'install', scope, manifest })}>{labels.install}</button>
            )}
            <button type="button" className={button} onClick={() => propose({ operation: 'remove', scope, id })}>{labels.remove}</button>
          </div>
        </div>
      ))}
      {(['profile', 'project'] as const).map(scope => snapshot.rollback[scope] && (
        <button type="button" key={scope} className={row} title={`${labels[scope]} · ${snapshot.rollback[scope]}`}
          onClick={() => propose({ operation: 'rollback', scope })}>
          <Undo2 size={14} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{labels.rollback} · {snapshot.rollback[scope]}</span>
        </button>
      ))}
      {error && <p role="alert">{labels.failed}</p>}
    </div>
  );
}

export function PersonalSidebarTabs(navigation: Navigation) {
  const labels = usePersonalSidebarLabels();
  const snapshot = useSyncExternalStore(sidebarPanel.subscribe, sidebarPanel.getSnapshot, () => null);
  const [manage, setManage] = useState(false);
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const nodes = ref.current?.querySelectorAll<HTMLElement>('[data-personal-tab]');
    sidebarPanel.recordRender(nodes ? Array.from(nodes, node => node.dataset.personalTab) : []);
    return () => sidebarPanel.recordRender(null);
  }, [snapshot]);
  if (!snapshot) return null;
  const { review, rollback, invalidEntries, tabs, lastDecision } = snapshot;
  const status = lastDecision?.code;
  const showError = status && !['applied', 'denied'].includes(status);
  if (!tabs.length && !review && !rollback.profile && !rollback.project && !invalidEntries && !showError) return null;
  const damaged = tabs.some(tab => tab.reason && tab.reason !== 'disabled');
  return (
    <section ref={ref} aria-label={labels.heading} data-testid="personal-sidebar-tabs"
      className="min-w-0 overflow-x-clip pr-1 text-[var(--dcc-secondary)]">
      <div className="flex min-w-0 items-center gap-2 pl-2">
        <h3 className="dcc-sidebar-caption min-w-0 flex-1 truncate" title={labels.heading}>{labels.heading}</h3>
        <button type="button" aria-expanded={manage} aria-label={labels.manage} title={labels.manage}
          className={`${button} dcc-sidebar-square`} onClick={() => setManage(!manage)} data-testid="sidebar-manage-tabs">
          <Settings2 size={16} />
        </button>
      </div>
      {review && <Review review={review} key={review.token} />}
      {!review && showError && (
        <p role="status" className="dcc-sidebar-caption px-2">{status === 'expired' ? labels.expired : labels.failed}</p>
      )}
      {!!invalidEntries && <p role="status" className="dcc-sidebar-caption px-2">{labels.invalid}</p>}
      {damaged && !manage && <p role="status" className="dcc-sidebar-caption px-2">{labels.recovery}</p>}
      {manage && !review && <Management snapshot={snapshot} />}
      <Tabs snapshot={snapshot} {...navigation} />
    </section>
  );
}
