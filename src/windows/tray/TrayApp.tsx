import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Activity, ExternalLink, RefreshCw, Settings, X } from 'lucide-react';
import { listen } from '@tauri-apps/api/event';
import { openMainWindow, quitApp } from '../../api/tauriCommands';
import {
  invokeNativeGetBuddyIdentity,
  subscribeBuddyIdentityChanged,
} from '../../api/workbenchCommands';
import { useBuddyStore } from '../../stores/useBuddyStore';
import { useGatewayStore } from '../../stores/useGatewayStore';
import { loadStoredBuddyIdentity } from '../../utils/buddyIdentity';
import type { DccInstance, GatewayCallEvent, GatewayRuntimeStatus } from '../../types/gateway';
import { HubRoutingGraph } from './HubRoutingGraph';
import { LiveCallStream } from './LiveCallStream';
import DccMcpBrand from '../../components/DccMcpBrand';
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

type TrayTab = 'instances' | 'skills' | 'routing' | 'calls';

const emptySnapshotCursor: QuickPanelSnapshotCursor = { snapshot: null, revision: -1 };

function errorDetail(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

function RuntimeView({ tab, runtime, events, instances, buddyEventsCount, buddyEvents }: {
  tab: TrayTab;
  runtime: GatewayRuntimeStatus;
  events: GatewayCallEvent[];
  instances: DccInstance[];
  buddyEventsCount: number;
  buddyEvents: ReturnType<typeof useBuddyStore.getState>['recentEvents'];
}) {
  if (tab === 'routing') {
    return <HubRoutingGraph state={runtime.health.reachable ? 'connected' : 'failed'} events={events} />;
  }
  if (tab === 'calls') return <LiveCallStream events={events} buddyEvents={buddyEvents} />;
  if (tab === 'instances') {
    return <div className="tray-runtime-list">
      {instances.slice(0, 4).map((instance) => <div key={instance.instance_id} className="tray-runtime-item">
        <span><strong>{instance.dcc_app}</strong><small>{instance.scene_basename || instance.instance_id}</small></span>
        <span data-state={instance.status}>{instance.status}</span>
      </div>)}
      {!instances.length && <p>当前网关没有已注册实例{buddyEventsCount > 0 ? ` · Buddy 事件 ${buddyEventsCount}` : ''}</p>}
    </div>;
  }
  const recentSkills = events.flatMap<string>(({ skill_action }) =>
    typeof skill_action === 'string' && skill_action ? [skill_action] : []);
  const skills = [...new Set(recentSkills)].slice(0, 5);
  return <div className="tray-runtime-list">
    {skills.map((skill) => <div key={skill} className="tray-runtime-item">
      <span><strong>{skill}</strong><small>最近调用</small></span>
      <span>{events.filter(({ skill_action }) => skill_action === skill).length} 次</span>
    </div>)}
    {!skills.length && <p>尚无 Skill 调用记录</p>}
  </div>;
}

export default function TrayApp() {
  const [tab, setTab] = useState<TrayTab>('routing');
  const [buddyName, setBuddyName] = useState<string>(() => loadStoredBuddyIdentity().name);
  const [snapshot, setSnapshot] = useState<QuickPanelSnapshotV1 | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState(true);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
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
    void requestQuickPanelSnapshot().catch((cause: unknown) => {
      setSnapshotLoading(false);
      setSnapshotError(`无法请求主窗口状态：${errorDetail(cause)}`);
    });
    requestTimeout.current = window.setTimeout(() => {
      setSnapshotLoading(false);
      setSnapshotError((current) => current ?? '主窗口尚未发布可用的 CueMesh 状态。');
    }, 2500);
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
    void invokeNativeGetBuddyIdentity()
      .then((snap) => {
        if (!disposed && snap?.config?.name) {
          setBuddyName(snap.config.name);
        }
      })
      .catch(() => undefined);
    const unlistenIdentity = subscribeBuddyIdentityChanged((report) => {
      if (!disposed && report?.config?.name) {
        setBuddyName(report.config.name);
      }
    });
    return () => {
      disposed = true;
      window.clearTimeout(requestTimeout.current);
      stopGatewayEvents();
      stopBuddyStream();
      void unlistenStatus.then((unlisten) => unlisten());
      void unlistenSnapshot.then((unlisten) => unlisten());
      void unlistenFocus.then((unlisten) => unlisten());
      void unlistenIdentity.then((unlisten) => unlisten());
    };
  }, [acceptSnapshot, connectBuddy, connectGateway, gatewayUrl, refreshGateway, refreshSnapshot, setRuntime]);

  return (
    <div className="magpie-panel tray-shell flex h-full w-full flex-col overflow-hidden text-[#ececef]"
      onKeyDown={onPanelKeyDown}>
      <header className="flex h-[42px] shrink-0 items-center justify-between border-b border-[#29292e] px-3" data-tauri-drag-region>
        <div className="flex items-center gap-2">
          <DccMcpBrand size={22} showLabel={false} />
          <div>
            <div className="text-[11.5px] font-semibold tracking-wide">{buddyName}</div>
            <div className="font-mono text-[8.5px] tracking-[0.08em] text-[#5c5c62]">QUICK PANEL</div>
          </div>
        </div>
        <span className="font-mono text-[9px] text-[#68686f]">{snapshot?.context.state === 'connected' ? 'LIVE' : snapshot?.context.state === 'reconnecting' ? 'SYNC' : 'OFFLINE'}</span>
      </header>

      <RecentAgents snapshot={snapshot} buddySessions={buddySessions} loading={snapshotLoading} error={snapshotError}
        onOpenAgent={openAgent} onOpenSession={openSession} onRefresh={refreshSnapshot} />

      <nav className="tray-quick-nav" aria-label="快速面板视图" role="tablist">
        {([
          ['instances', `实例 ${instances.length}`],
          ['skills', `技能 ${new Set(events.map((event) => event.skill_action)).size}`],
          ['routing', '路由'],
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
        <RuntimeView tab={tab} runtime={runtime} events={events} instances={instances} buddyEventsCount={buddyEvents.length} buddyEvents={buddyEvents} />
      </div>

      <footer className="tray-panel-footer" aria-label="应用操作">
        <button type="button" className="tray-action-row" onClick={openDesktop}>
          <span>打开 {buddyName}</span><span />
        </button>
        <button type="button" className="tray-action-row" onClick={openSettings}>
          <span className="flex items-center gap-2"><Settings size={13} />设置…</span><small>Ctrl+,</small>
        </button>
        <button type="button" className="tray-action-row" data-tone="danger" onClick={() => void quitApp()}>
          <span className="flex items-center gap-2"><X size={13} />退出 {buddyName}</span><span />
        </button>
      </footer>
    </div>
  );
}
