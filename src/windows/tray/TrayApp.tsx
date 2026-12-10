import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Activity, ExternalLink, Flame, PhoneCall, Settings, X } from 'lucide-react';
import { listen } from '@tauri-apps/api/event';
import { openMainWindow, quitApp } from '../../api/tauriCommands';
import { resolveCueMeshOrigin } from '../../platform/platformAdapter';
import { loopbackAwareFetch } from '../../api/tauriLoopbackFetch';
import { FEED_CACHE_STORAGE_KEY } from '../../utils/feedManager';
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

type TrayTab = 'feed' | 'live' | 'routing' | 'instances' | 'calls';

interface TrayFeedHeadline {
  id: string;
  title: string;
  source?: string;
  topic?: string;
  url?: string;
}

function readCachedFeedHeadlines(): TrayFeedHeadline[] {
  try {
    const raw = window.localStorage.getItem(FEED_CACHE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { items?: unknown[] })?.items)
        ? ((parsed as { items: unknown[] }).items)
        : [];
    return list
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .slice(0, 6)
      .map((item, idx) => ({
        id: typeof item.id === 'string' ? item.id : `feed-${idx}`,
        title:
          typeof item.title === 'string' && item.title.trim()
            ? item.title.trim()
            : 'Untitled Feed Item',
        source:
          typeof item.source_label === 'string'
            ? item.source_label
            : typeof item.source === 'string'
              ? item.source
              : undefined,
        topic: typeof item.topic === 'string' ? item.topic : undefined,
        url: typeof item.url === 'string' ? item.url : undefined,
      }));
  } catch {
    return [];
  }
}

async function fetchDirectCueMeshSnapshot(): Promise<QuickPanelSnapshotV1 | null> {
  try {
    const origin = resolveCueMeshOrigin();
    const [agentsRes, sessionsRes] = await Promise.all([
      loopbackAwareFetch(`${origin}/api/v1/agents`),
      loopbackAwareFetch(`${origin}/api/v1/sessions`),
    ]);
    if (!agentsRes.ok) return null;
    const agentsJson = (await agentsRes.json()) as {
      agents?: Array<{ id: string; name?: string; description?: string }>;
    };
    const sessionsJson = sessionsRes.ok
      ? ((await sessionsRes.json()) as {
          sessions?: Array<{
            id: string;
            agent_id: string;
            title?: string | null;
            updated_at: string;
          }>;
        })
      : { sessions: [] };
    const agents = Array.isArray(agentsJson.agents) ? agentsJson.agents : [];
    const primary = agents[0] ?? null;
    const sessions = (Array.isArray(sessionsJson.sessions) ? sessionsJson.sessions : [])
      .filter((s) => !primary || s.agent_id === primary.id)
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
      .slice(0, 5)
      .map((s) => ({
        id: s.id,
        agent_id: s.agent_id,
        title: s.title?.trim() || s.id,
        state: 'idle' as const,
        updated_at: s.updated_at,
        subagent_count: 0,
      }));
    return {
      schema_version: 1,
      revision: 0,
      published_at: new Date().toISOString(),
      context: {
        context_id: origin,
        display_name: 'CueMesh Local',
        state: 'connected',
      },
      main_agent: primary
        ? {
            id: primary.id,
            name: primary.name?.trim() || primary.id,
            state: 'idle',
            active_session_id: sessions[0]?.id ?? null,
          }
        : null,
      recent_sessions: sessions,
    };
  } catch {
    return null;
  }
}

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
  const [snapshot, setSnapshot] = useState<QuickPanelSnapshotV1 | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState(true);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [feedHeadlines, setFeedHeadlines] = useState<TrayFeedHeadline[]>(() =>
    readCachedFeedHeadlines(),
  );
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

  const refreshSnapshot = useCallback(() => {
    window.clearTimeout(requestTimeout.current);
    setSnapshotLoading(true);
    setFeedHeadlines(readCachedFeedHeadlines());
    void requestQuickPanelSnapshot().catch(() => undefined);
    // Fallback directly to CueMesh HTTP if the main window is minimized or hasn't published yet.
    requestTimeout.current = window.setTimeout(() => {
      void fetchDirectCueMeshSnapshot().then((direct) => {
        if (direct && !cursor.current.snapshot) {
          setSnapshot(direct);
          setSnapshotLoading(false);
          setSnapshotError(null);
          return;
        }
        setSnapshotLoading(false);
        if (!cursor.current.snapshot) {
          setSnapshotError((current) => current ?? 'CueMesh 服务尚未就绪，可点击下方打开主窗口。');
        }
      });
    }, 900);
  }, []);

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
      void getCurrentWindow().hide();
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
    const unlistenStatus = listen<GatewayRuntimeStatus>('gateway://status', ({ payload }) => {
      setRuntime(payload);
    });
    const unlistenSnapshot = listen<unknown>(QUICK_PANEL_SNAPSHOT_EVENT, ({ payload }) => {
      if (!disposed) acceptSnapshot(payload);
    });
    const unlistenFocus = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (!focused && !disposed) {
        void getCurrentWindow().hide();
      } else if (focused && !disposed) {
        refreshSnapshot();
      }
    });
    refreshSnapshot();
    return () => {
      disposed = true;
      window.clearTimeout(requestTimeout.current);
      stopGatewayEvents();
      stopBuddyStream();
      void unlistenStatus.then((unlisten) => unlisten());
      void unlistenSnapshot.then((unlisten) => unlisten());
      void unlistenFocus.then((unlisten) => unlisten());
    };
  }, [acceptSnapshot, connectBuddy, connectGateway, gatewayUrl, refreshGateway, refreshSnapshot, setRuntime]);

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
        <span className="font-mono text-[9px] text-[#68686f]">{snapshot?.context.state === 'connected' ? 'LIVE' : snapshot?.context.state === 'reconnecting' ? 'SYNC' : 'OFFLINE'}</span>
      </header>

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
          ['instances', `实例 ${instances.length}`],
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
          instances={instances}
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
    </div>
  );
}
