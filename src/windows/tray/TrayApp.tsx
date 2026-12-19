import { lazy, Suspense, useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Activity, Monitor, ExternalLink, Flame, PhoneCall, Settings, X } from 'lucide-react';
import { listen } from '@tauri-apps/api/event';
import { openMainWindow, quitApp } from '../../api/tauriCommands';
import {
  isTauriShell,
  resolveCueMeshOrigin,
  resolveLocalStudioBridgeOrigin,
} from '../../platform/platformAdapter';
import { useBuddyStore } from '../../stores/useBuddyStore';
import { useGatewayStore } from '../../stores/useGatewayStore';
import type { DccInstance, GatewayCallEvent, GatewayRuntimeStatus } from '../../types/gateway';
import { HubRoutingGraph } from './HubRoutingGraph';
import { LiveCallStream } from './LiveCallStream';
import DccMcpBrand from '../../components/DccMcpBrand';
import { LiveCallPanel } from './LiveCallPanel';
import { RecentAgents } from './RecentAgents';
import { openCueMeshLocation, requestQuickPanelSnapshot } from './quickPanelClient';
import {
  QUICK_PANEL_SNAPSHOT_EVENT,
  applyQuickPanelSnapshot,
  type CueMeshOpenLocation,
  type QuickPanelRecentSession,
  type QuickPanelSnapshotCursor,
  type QuickPanelSnapshotV1,
} from './quickPanelContract';
import './quickPanel.css';
import './desktopTasks.css';

const DesktopTaskPanel = lazy(() => import('./DesktopTaskPanel'));
type TrayHost = Window & { __DCC_BUDDY_DESKTOP_TASK_OPEN__?: boolean };
function peekDesktopIntent() {
  return (window as TrayHost).__DCC_BUDDY_DESKTOP_TASK_OPEN__ === true;
}

type TrayTab = 'feed' | 'live' | 'routing' | 'instances' | 'calls';

interface TrayFeedHeadline {
  id: string;
  title: string;
  source?: string;
  topic?: string;
  url?: string;
}

const TRAY_FEED_HEADLINES_EVENT = 'tray://feed-headlines';

const emptySnapshotCursor: QuickPanelSnapshotCursor = { snapshot: null, revision: -1 };

function errorDetail(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

function RuntimeView({
  tab,
  runtime,
  events,
  instances,
  buddyEventsCount,
  buddyEvents,
  feedHeadlines,
  onOpenFeed,
}: {
  tab: TrayTab;
  runtime: GatewayRuntimeStatus;
  events: GatewayCallEvent[];
  instances: DccInstance[];
  buddyEventsCount: number;
  buddyEvents: ReturnType<typeof useBuddyStore.getState>['recentEvents'];
  feedHeadlines: TrayFeedHeadline[];
  onOpenFeed: () => void;
}) {
  if (tab === 'feed') {
    return (
      <div className="tray-runtime-list">
        {feedHeadlines.slice(0, 5).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={onOpenFeed}
            className="tray-runtime-item w-full text-left transition-colors hover:bg-[#222228]"
          >
            <span className="min-w-0 flex-1 pr-2">
              <strong className="block truncate">{item.title}</strong>
              <small>{[item.topic, item.source].filter(Boolean).join(' · ') || 'Community Feed'}</small>
            </span>
            <ExternalLink size={11} className="shrink-0 text-[#71717a]" />
          </button>
        ))}
        {!feedHeadlines.length && (
          <div className="flex flex-col items-center gap-2 py-4 text-center">
            <p>暂无缓存热点，打开主窗口刷新动态流</p>
            <button
              type="button"
              onClick={onOpenFeed}
              className="rounded-md border border-[#32323a] bg-[#1e1e24] px-2.5 py-1 text-[11px] text-[#e4e4e7] hover:bg-[#27272f]"
            >
              前往热点动态
            </button>
          </div>
        )}
      </div>
    );
  }
  if (tab === 'live') return <LiveCallPanel />;
  if (tab === 'routing') {
    return <HubRoutingGraph state={runtime.health.reachable ? 'connected' : 'failed'} events={events} />;
  }
  if (tab === 'calls') return <LiveCallStream events={events} buddyEvents={buddyEvents} />;
  return <div className="tray-runtime-list">
    {instances.slice(0, 4).map((instance) => <div key={instance.instance_id} className="tray-runtime-item">
      <span><strong>{instance.dcc_app}</strong><small>{instance.scene_basename || instance.instance_id}</small></span>
      <span data-state={instance.status}>{instance.status}</span>
    </div>)}
    {!instances.length && <p>当前网关没有已注册实例{buddyEventsCount > 0 ? ` · Buddy 事件 ${buddyEventsCount}` : ''}</p>}
  </div>;
}

export default function TrayApp() {
  const [tab, setTab] = useState<TrayTab>('feed');
  const [desktopTask, setDesktopTask] = useState(peekDesktopIntent);
  const [taskMounted, setTaskMounted] = useState(peekDesktopIntent);
  const [focused, setFocused] = useState(true);
  const showTask = useCallback(() => {
    delete (window as TrayHost).__DCC_BUDDY_DESKTOP_TASK_OPEN__;
    setTaskMounted(true);
    setDesktopTask(true);
  }, []);
  useEffect(() => {
    if (!isTauriShell()) return;
    let disposed = false;
    const off = listen('desktop-task-open', () => { if (!disposed) showTask(); });
    void off.then(() => { if (!disposed && peekDesktopIntent()) showTask(); }).catch(() => undefined);
    return () => { disposed = true; void off.then(fn => fn()).catch(() => undefined); };
  }, [showTask]);
  const [snapshot, setSnapshot] = useState<QuickPanelSnapshotV1 | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState(true);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [feedHeadlines, setFeedHeadlines] = useState<TrayFeedHeadline[]>([]);
  const [bridgeInstances, setBridgeInstances] = useState<DccInstance[]>([]);
  const cursor = useRef<QuickPanelSnapshotCursor>(emptySnapshotCursor);
  const requestTimeout = useRef<number | undefined>(undefined);
  const { events, runtime, instances, gatewayUrl, refreshGateway, connectGateway, setRuntime } = useGatewayStore();
  const {
    sidecar: buddySidecar,
    sessions: buddySessions,
    recentEvents: buddyEvents,
    connectBuddy,
  } = useBuddyStore();

  const acceptSnapshot = useCallback((payload: unknown) => {
    const decision = applyQuickPanelSnapshot(cursor.current, payload);
    cursor.current = decision.cursor;
    if (decision.accepted) {
      window.clearTimeout(requestTimeout.current);
      setSnapshot(decision.snapshot);
      setSnapshotLoading(false);
      setSnapshotError(null);
      return;
    }
    if (decision.reason === 'stale' && cursor.current.snapshot) {
      window.clearTimeout(requestTimeout.current);
      setSnapshotLoading(false);
      setSnapshotError(null);
      return;
    }
    if (decision.reason === 'invalid') {
      window.clearTimeout(requestTimeout.current);
      setSnapshotLoading(false);
      setSnapshotError('主窗口发布的最近 Agent 状态无效，已拒绝渲染。');
    }
  }, []);

  const hydrateBrowserQuickPanel = useCallback(async () => {
    const bridgeOrigin = resolveLocalStudioBridgeOrigin();
    const cuemeshOrigin = resolveCueMeshOrigin();
    const fetchJson = async (url: string | null, timeoutMs = 2400) => {
      if (!url) return null;
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
        return res.ok ? await res.json() : null;
      } catch {
        return null;
      }
    };
    const publishSnapshot = (
      mappedInstances: DccInstance[],
      rawSessions: Array<Record<string, unknown>>,
    ) => {
      const recentSessions: QuickPanelRecentSession[] = rawSessions
        .slice(0, 4)
        .map((s, idx) => ({
          id: String(s.id ?? `session-${idx}`),
          agent_id: 'voxy-lead',
          title: String(s.title ?? 'DCC Buddy 主会话'),
          updated_at: typeof s.updated_at === 'string' ? s.updated_at : new Date().toISOString(),
          state: s.status === 'running' ? 'running' : 'idle',
          subagent_count: mappedInstances.length,
        }));
      const effectiveSessions: QuickPanelRecentSession[] =
        recentSessions.length > 0
          ? recentSessions
          : [
              {
                id: 'personal_voxy-lead',
                agent_id: 'voxy-lead',
                title: '跨端个人 AI 助手 · 实时待命',
                updated_at: new Date().toISOString(),
                state: 'idle',
                subagent_count: mappedInstances.length,
              },
            ];
      const nextRevision = Math.max(0, cursor.current.revision + 1);
      acceptSnapshot({
        schema_version: 1,
        revision: nextRevision,
        published_at: new Date().toISOString(),
        context: {
          context_id: 'browser-quick-panel',
          display_name: mappedInstances.length > 0 ? `本机 · ${mappedInstances.length} DCC 在线` : '本机工作台',
          state: 'connected',
        },
        main_agent: {
          id: 'voxy-lead',
          name: 'DCC Buddy',
          skin: 'fold',
          activity: 'idle',
          state: 'idle',
          active_session_id: effectiveSessions[0]?.id,
        },
        recent_sessions: effectiveSessions,
      });
    };

    let latestInstances: DccInstance[] = [];
    let latestSessions: Array<Record<string, unknown>> = [];

    const feedTask = fetchJson(bridgeOrigin ? `${bridgeOrigin}/api/feed` : null, 2000).then((feedResp) => {
      if (feedResp && Array.isArray(feedResp.items)) {
        setFeedHeadlines(
          feedResp.items.slice(0, 6).map((item: Record<string, unknown>, idx: number) => ({
            id: String(item.id ?? `feed-${idx}`),
            title: String(item.title ?? ''),
            source: typeof item.linkText === 'string' ? item.linkText : typeof item.source === 'string' ? item.source : undefined,
            topic: typeof item.topicTag === 'string' ? item.topicTag : undefined,
            url: typeof item.linkUrl === 'string' ? item.linkUrl : undefined,
          })),
        );
      }
    });

    const dccsTask = fetchJson(bridgeOrigin ? `${bridgeOrigin}/api/live/dccs` : null, 3500).then((dccsResp) => {
      const rawDccs = Array.isArray(dccsResp?.instances)
        ? dccsResp.instances
        : Array.isArray(dccsResp)
          ? dccsResp
          : [];
      const mappedInstances: DccInstance[] = rawDccs.map((row: Record<string, unknown>, idx: number) => ({
        instance_id: String(row.id ?? `dcc-${idx}`),
        dcc_app: String(row.dcc_app ?? row.name ?? 'DCC'),
        version: String(row.version ?? 'live'),
        pid: typeof row.pid === 'number' ? row.pid : 0,
        protocol: 'gateway_http',
        scene_path: typeof row.scene === 'string' ? row.scene : null,
        scene_basename: typeof row.scene === 'string' ? row.scene : String(row.name ?? ''),
        is_dirty: false,
        status: 'connected',
        loaded_skills: ['dcc-mcp'],
      }));
      latestInstances = mappedInstances;
      if (mappedInstances.length > 0) {
        setBridgeInstances(mappedInstances);
      }
      publishSnapshot(latestInstances, latestSessions);
    });

    const sessionsTask = fetchJson(`${cuemeshOrigin}/api/v1/sessions`, 1800).then((sessionsResp) => {
      const rawSessions = Array.isArray(sessionsResp?.sessions)
        ? sessionsResp.sessions
        : Array.isArray(sessionsResp)
          ? sessionsResp
          : [];
      latestSessions = rawSessions;
      publishSnapshot(latestInstances, latestSessions);
    });

    publishSnapshot(latestInstances, latestSessions);
    await Promise.allSettled([feedTask, dccsTask, sessionsTask]);
  }, [acceptSnapshot]);

  const refreshSnapshot = useCallback(() => {
    window.clearTimeout(requestTimeout.current);
    if (!isTauriShell()) {
      setSnapshotLoading(true);
      void hydrateBrowserQuickPanel().finally(() => setSnapshotLoading(false));
      return;
    }
    setSnapshotLoading(true);
    void requestQuickPanelSnapshot().catch((cause: unknown) => {
      setSnapshotLoading(false);
      setSnapshotError(`无法请求主窗口状态：${errorDetail(cause)}`);
    });
    requestTimeout.current = window.setTimeout(() => {
      setSnapshotLoading(false);
      if (!cursor.current.snapshot) {
        setSnapshotError((current) => current ?? '主窗口正在同步 CueMesh 状态，请稍候或打开主窗口。');
      }
    }, 2500);
  }, [hydrateBrowserQuickPanel]);

  const openLocation = useCallback(async (location: CueMeshOpenLocation) => {
    setSnapshotError(null);
    try {
      await openCueMeshLocation(location);
    } catch (cause) {
      setSnapshotError(`主窗口定位暂不可用：${errorDetail(cause)}`);
    }
  }, []);

  const openAgent = useCallback((current: QuickPanelSnapshotV1) => {
    const agent = current.main_agent;
    if (!agent) return;
    if (agent.active_session_id) {
      void openLocation({
        kind: 'conversation',
        context_id: current.context.context_id,
        main_agent_id: agent.id,
        session_id: agent.active_session_id,
      });
      return;
    }
    void openLocation({ kind: 'agent', context_id: current.context.context_id, main_agent_id: agent.id });
  }, [openLocation]);

  const openSession = useCallback((current: QuickPanelSnapshotV1, recent: QuickPanelRecentSession) => {
    const agent = current.main_agent;
    if (!agent || recent.agent_id !== agent.id) {
      setSnapshotError('会话与当前主 Agent 不匹配，已拒绝打开。');
      return;
    }
    void openLocation({
      kind: 'conversation',
      context_id: current.context.context_id,
      main_agent_id: agent.id,
      session_id: recent.id,
    });
  }, [openLocation]);

  const openDesktop = useCallback(() => {
    if (!snapshot) {
      void openMainWindow('agents');
      return;
    }
    openAgent(snapshot);
  }, [openAgent, snapshot]);

  const openSettings = useCallback(() => {
    void openLocation({
      kind: 'settings',
      context_id: snapshot?.context.context_id,
      section: 'agents',
    });
  }, [openLocation, snapshot]);

  const onPanelKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (isTauriShell()) {
        void getCurrentWindow().hide();
      }
    } else if ((event.ctrlKey || event.metaKey) && event.key === ',') {
      event.preventDefault();
      openSettings();
    }
  }, [openSettings]);

  useEffect(() => {
    let disposed = false;
    void refreshGateway();
    const stopGatewayEvents = connectGateway();
    const stopBuddyStream = connectBuddy();
    let unlistenStatus: Promise<() => void> | null = null;
    let unlistenSnapshot: Promise<() => void> | null = null;
    let unlistenFeed: Promise<() => void> | null = null;
    let unlistenFocus: Promise<() => void> | null = null;
    if (isTauriShell()) {
      unlistenStatus = listen<GatewayRuntimeStatus>('gateway://status', ({ payload }) => {
        setRuntime(payload);
      });
      unlistenSnapshot = listen<unknown>(QUICK_PANEL_SNAPSHOT_EVENT, ({ payload }) => {
        if (!disposed) acceptSnapshot(payload);
      });
      unlistenFeed = listen<TrayFeedHeadline[]>(TRAY_FEED_HEADLINES_EVENT, ({ payload }) => {
        if (!disposed && Array.isArray(payload)) {
          setFeedHeadlines(payload.slice(0, 6));
        }
      });
      unlistenFocus = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
        if (!disposed) setFocused(focused);
        if (!focused && !disposed && !desktopTask) {
          void getCurrentWindow().hide();
        } else if (focused && !disposed) {
          if (peekDesktopIntent()) showTask();
          refreshSnapshot();
        }
      });
    }
    refreshSnapshot();
    return () => {
      disposed = true;
      window.clearTimeout(requestTimeout.current);
      stopGatewayEvents();
      stopBuddyStream();
      void unlistenStatus?.then((unlisten) => unlisten());
      void unlistenSnapshot?.then((unlisten) => unlisten());
      void unlistenFeed?.then((unlisten) => unlisten());
      void unlistenFocus?.then((unlisten) => unlisten());
    };
  }, [acceptSnapshot, connectBuddy, connectGateway, desktopTask, gatewayUrl, refreshGateway, refreshSnapshot, setRuntime, showTask]);

  const effectiveInstances = instances.length > 0 ? instances : bridgeInstances;

  return (
    <div className="magpie-panel tray-shell flex h-full w-full flex-col overflow-hidden text-[#ececef]"
      onKeyDown={onPanelKeyDown}>
      <header className="flex h-[42px] shrink-0 items-center justify-between border-b border-[#29292e] px-3" data-tauri-drag-region>
        <div className="flex items-center gap-2">
          <DccMcpBrand size={22} showLabel={false} />
          <div>
            <div className="text-[11.5px] font-semibold tracking-wide">DCC Buddy</div>
            <div className="font-mono text-[8.5px] tracking-[0.08em] text-[#5c5c62]">QUICK PANEL</div>
          </div>
        </div>
        {isTauriShell() && !desktopTask && (
          <button type="button" className="dt-launch" onClick={showTask} title="桌面任务 · Ctrl + Alt + Space">
            <Monitor size={14}/>桌面任务
          </button>
        )}
        <span className="font-mono text-[9px] text-[#68686f]">{snapshot?.context.state === 'connected' ? 'LIVE' : snapshot?.context.state === 'reconnecting' ? 'SYNC' : 'OFFLINE'}</span>
      </header>

      {taskMounted && <Suspense fallback={desktopTask ? <p role="status">正在加载桌面任务…</p> : null}>
        <div hidden={!desktopTask} className="min-h-0 flex-1 overflow-auto">
          <DesktopTaskPanel snapshot={snapshot} visible={desktopTask && focused} onBack={() => setDesktopTask(false)} />
        </div>
      </Suspense>}
      {!desktopTask && <>
      <div className="grid grid-cols-2 gap-1.5 border-b border-[#26262c] bg-[#141418] px-3 py-2">
        <button
          type="button"
          onClick={() => setTab('live')}
          className={`flex items-center justify-center gap-1.5 rounded-[9px] border px-2.5 py-1.5 text-[11.5px] font-medium transition-colors ${
            tab === 'live'
              ? 'border-[#22c55e]/50 bg-[#14261c] text-[#86efac]'
              : 'border-[#2b2b33] bg-[#1a1a20] text-[#e4e4e7] hover:bg-[#23232b]'
          }`}
        >
          <PhoneCall size={12.5} />
          <span>Agent 实时语音</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('feed')}
          className={`flex items-center justify-center gap-1.5 rounded-[9px] border px-2.5 py-1.5 text-[11.5px] font-medium transition-colors ${
            tab === 'feed'
              ? 'border-[#3b82f6]/50 bg-[#172133] text-[#93c5fd]'
              : 'border-[#2b2b33] bg-[#1a1a20] text-[#e4e4e7] hover:bg-[#23232b]'
          }`}
        >
          <Flame size={12.5} />
          <span>热点浏览{feedHeadlines.length > 0 ? ` (${feedHeadlines.length})` : ''}</span>
        </button>
      </div>

      <RecentAgents snapshot={snapshot} buddySessions={buddySessions} loading={snapshotLoading} error={snapshotError}
        onOpenAgent={openAgent} onOpenSession={openSession} onRefresh={refreshSnapshot} />

      <nav className="tray-quick-nav" aria-label="快速面板视图" role="tablist">
        {([
          ['feed', `热点 ${feedHeadlines.length}`],
          ['live', '通话'],
          ['routing', '路由'],
          ['instances', `实例 ${effectiveInstances.length}`],
          ['calls', `调用 ${events.length}`],
        ] as Array<[TrayTab, string]>).map(([value, label]) => (
          <button key={value} type="button" role="tab" aria-selected={tab === value} onClick={() => setTab(value)}>
            {label}
          </button>
        ))}
      </nav>

      <div className="tray-health-line">
        <span><Activity size={11} className={runtime.health.verified ? 'text-[#22c55e]' : runtime.health.reachable ? 'text-[#eab978]' : 'text-[#ef4444]'} /><strong>{runtime.health.verified ? 'verified' : runtime.health.reachable ? 'external' : runtime.sidecar.state}</strong> · buddy {buddySidecar.state === 'running' ? buddySidecar.mode : buddySidecar.state} · {events.length + buddyEvents.length} 事件</span>
        <button type="button" className="flex items-center gap-1" onClick={() => void openMainWindow('topology')}>路由 <ExternalLink size={10} /></button>
      </div>

      <div key={tab} className="tray-runtime-view magpie-tab-view" role="tabpanel">
        <RuntimeView
          tab={tab}
          runtime={runtime}
          events={events}
          instances={effectiveInstances}
          buddyEventsCount={buddyEvents.length}
          buddyEvents={buddyEvents}
          feedHeadlines={feedHeadlines}
          onOpenFeed={() => void openMainWindow('feed')}
        />
      </div>

      <footer className="tray-panel-footer" aria-label="应用操作">
        <button type="button" className="tray-action-row" onClick={openDesktop}>
          <span>打开 DCC Buddy</span><span />
        </button>
        <button type="button" className="tray-action-row" onClick={openSettings}>
          <span className="flex items-center gap-2"><Settings size={13} />设置…</span><small>Ctrl+,</small>
        </button>
        <button type="button" className="tray-action-row" data-tone="danger" onClick={() => void quitApp()}>
          <span className="flex items-center gap-2"><X size={13} />退出 DCC Buddy</span><span />
        </button>
      </footer>
      </>}
    </div>
  );
}
