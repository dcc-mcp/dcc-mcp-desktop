import { useTranslation } from 'react-i18next';
import { CardMarkdown } from '../../components/CardMarkdown';
import { ReleaseNotesSummary } from '../../components/updater/ReleaseNotesMarkdown';
import { BUDDY_NAME } from '../../lib/buddyIdentity';
import { nextVoxySkin, type VoxySkin } from '../../types/workbench';
import { AssistantAvatar } from '../../components/AssistantAvatar';
import type { PersonaState } from '../../vendor/conversation/Persona';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Brain,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Cloud,
  Copy,
  Cpu,
  ExternalLink,
  FileText,
  Heart,
  Link2,
  ListChecks,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
  Trash2,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import { cuemeshClient } from '../../api/cuemeshClient';
import {
  type CueMeshHostStatus,
  getCueMeshHostStatus,
  isTauriRuntime,
  setCueMeshLanAccess,
} from '../../api/workbenchCommands';
import { resolveMuseMicroStatus } from '../../components/VoxyMascot';
import { WorkbenchAvatar, useWorkbenchAppearance } from '../../components/WorkbenchAvatar';
import { BotGeometricAvatar } from '../../components/BotGeometricAvatar';
import { resolveBotEmblemStyle } from '../../config/workspaceModes';
import { resolveLocalStudioBridgeOrigin } from '../../platform/platformAdapter';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { PersonalAgentBackend, StudioAutomationJob } from '../../types/workbench';

async function writeClipboardReliable(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to DOM selection copy inside desktop WebView contexts
  }
  try {
    if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    }
  } catch {
    // Ignore
  }
  return false;
}

function formatShortCardDate(iso?: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return '12.07.26';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const yy = String(d.getFullYear()).slice(-2);
  return `${mm}.${dd}.${yy}`;
}

function formatDayBucket(iso?: string): string {
  if (!iso) return 'Today';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Today';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return 'Today';
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yest.getFullYear() &&
    d.getMonth() === yest.getMonth() &&
    d.getDate() === yest.getDate();
  if (isYesterday) return 'Yesterday';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function PersonalAgentProfileModal() {
  const { t } = useTranslation();
  const {
    agentProfileOpen,
    agentProfileTab,
    skin,
    cuemeshOnline,
    cuemeshAgents,
    leadAgentId,
    activeAgentId,
    runtimeConfig,
    modelCatalog,
    personalMemory,
    personalMemoryGauge,
    personalEpisodes,
    automations,
    instances,
    threads,
    activeLanes,
    traceLogs,
    traceLogFile,
    traceLogCategory,
    setSkin,
    setAgentProfileOpen,
    setAgentProfileTab,
    setBotDrawerAgentId,
    updateAgentProfileDetails,
    switchAgentBackend,
    selectModelOption,
    selectEffortOption,
    setReplyLanguage,
    saveRuntimeConfig,
    updateProactiveSettings,
    triggerProactiveCheckIn,
    saveAutomationJob,
    toggleAutomationJob,
    runAutomationJobNow,
    openMarkdownEditorTab,
    openFileInRightPane,
    setRailView,
    createAutonomyTask,
    runAutonomyTask,
    deleteAutonomyTask,
    updateFederationConfig,
    syncWithCloudNow,
    refreshTraceLogs,
    clearAllTraceLogs,
    cancelLaneRun,
    showToast,
  } = useWorkbenchStore();

  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [previewState, setPreviewState] = useState<PersonaState | null>(null);
  const [detectedRuntimes, setDetectedRuntimes] = useState<
    Array<{
      id: string;
      display_name: string;
      version: string;
      installed: boolean;
      connected: boolean;
    }>
  >([]);
  const [switchingBackend, setSwitchingBackend] = useState<PersonalAgentBackend | null>(null);
  useEffect(() => {
    if (!agentProfileOpen || agentProfileTab !== 'backend') return;
    const bridge = resolveLocalStudioBridgeOrigin();
    if (!bridge) return;
    let cancelled = false;
    void fetch(`${bridge}/api/local/cli-agents`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { agents?: typeof detectedRuntimes } | null) => {
        if (!cancelled && Array.isArray(data?.agents)) {
          setDetectedRuntimes(data.agents);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [agentProfileOpen, agentProfileTab]);

  const FEATURED_BUDDY_SKINS: ReadonlyArray<{ id: VoxySkin; label: string }> = [
    { id: 'fold', label: '白色团子' },
    { id: 'classic', label: '经典 Voxy' },
    { id: 'chick', label: '元气小鸡' },
    { id: 'model', label: '建模方糖' },
    { id: 'rig', label: '绑定关节豆' },
    { id: 'lookdev', label: '灯光材质' },
  ];
  const LIVE_PREVIEW_STATES: ReadonlyArray<{ id: PersonaState; label: string }> = [
    { id: 'idle', label: '待机' },
    { id: 'thinking', label: '思考' },
    { id: 'executing', label: '执行' },
    { id: 'speaking', label: '通话' },
    { id: 'success', label: '完成' },
  ];
  const [modelFilter, setModelFilter] = useState('');
  const [logQuery, setLogQuery] = useState('');
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  const [schedExpanded, setSchedExpanded] = useState(true);
  const [selectedAutoId, setSelectedAutoId] = useState<string | null>(null);
  const [quickAutoOpen, setQuickAutoOpen] = useState(false);
  const [quickAutoName, setQuickAutoName] = useState('DCC 每日场景健康巡检');
  const [quickAutoCron, setQuickAutoCron] = useState('0 9 * * 1-5');
  const [quickAutoPrompt, setQuickAutoPrompt] = useState('巡检所有在线 DCC 场景状态并汇总拓扑、灯光与关键帧健康度。');
  const [autonomyFormOpen, setAutonomyFormOpen] = useState(false);
  const [autonomyTitle, setAutonomyTitle] = useState('');
  const [autonomyGoal, setAutonomyGoal] = useState('');
  const [autonomyTrigger, setAutonomyTrigger] = useState<'idle' | 'dcc_online'>('idle');
  const [fedConfigOpen, setFedConfigOpen] = useState(false);
  const [fedNodeLabel, setFedNodeLabel] = useState('');
  const [fedNodeRole, setFedNodeRole] = useState<'local-primary' | 'cloud-hub' | 'peer-workstation'>('local-primary');
  const [fedCloudUrl, setFedCloudUrl] = useState('');
  const [fedJoinToken, setFedJoinToken] = useState('');
  const [fedSyncing, setFedSyncing] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [hostStatus, setHostStatus] = useState<CueMeshHostStatus | null>(null);
  const [togglingLan, setTogglingLan] = useState(false);
  const [specName, setSpecName] = useState('');
  const [specDesc, setSpecDesc] = useState('');
  const [specInstructions, setSpecInstructions] = useState('');
  const [savingSpec, setSavingSpec] = useState(false);
  const fedPanelRef = useRef<HTMLDivElement | null>(null);

  const activeSpecialist = useMemo(
    () =>
      activeAgentId && activeAgentId !== leadAgentId
        ? cuemeshAgents.find((a) => a.id === activeAgentId) ?? null
        : null,
    [cuemeshAgents, activeAgentId, leadAgentId],
  );

  useEffect(() => {
    if (!activeSpecialist) return;
    setSpecName(activeSpecialist.name || '');
    setSpecDesc(activeSpecialist.description || '');
    setSpecInstructions(activeSpecialist.instructions || '');
  }, [activeSpecialist?.id, activeSpecialist?.name, activeSpecialist?.description, activeSpecialist?.instructions]);

  useEffect(() => {
    if (!agentProfileOpen || agentProfileTab !== 'identity') return;
    void getCueMeshHostStatus().then(setHostStatus);
  }, [agentProfileOpen, agentProfileTab]);

  const agentName = runtimeConfig?.agentName || BUDDY_NAME;
  const activeBackend: PersonalAgentBackend = runtimeConfig?.backend || 'claude-code';
  const proactive = personalMemory?.proactive ?? {
    enabled: true,
    interval_minutes: 60,
    idle_consolidation_minutes: 30,
  };
  const proactiveIntervalMins =
    proactive.interval_minutes ?? proactive.heartbeat_interval_minutes ?? 60;
  const idleConsolidationMins = proactive.idle_consolidation_minutes ?? 30;

  const personalThread = useMemo(
    () => threads.find((t) => t.id === `personal_${leadAgentId}`) ?? null,
    [threads, leadAgentId],
  );

  const scheduledItems = useMemo(() => {
    const fromStudio = automations.filter((a) => a.enabled).map((a) => ({
      id: a.id,
      name: a.name,
      sub: a.scheduleLabel || a.scheduleExpr,
      status: a.lastStatus || 'ready',
    }));
    const fromCueMesh = (personalMemory?.schedules ?? [])
      .filter((s) => s.enabled)
      .map((s) => ({
        id: s.id,
        name: s.name,
        sub: s.cron,
        status: s.last_status || 'scheduled',
      }));
    const seen = new Set<string>();
    return [...fromStudio, ...fromCueMesh].filter((it) => {
      if (seen.has(it.name)) return false;
      seen.add(it.name);
      return true;
    });
  }, [automations, personalMemory?.schedules]);

  const activityGroups = useMemo(() => {
    const items: Array<{
      id: string;
      bucket: string;
      title: string;
      summary: string;
      time: string;
    }> = [];

    const turns = [...(personalThread?.turns ?? [])].reverse();
    for (const turn of turns.slice(0, 14)) {
      items.push({
        id: turn.id,
        bucket: 'Today',
        title: turn.userText || 'Proactive studio check-in',
        summary: turn.replyMarkdown || (turn.streaming ? 'Running…' : 'Completed in CueMesh'),
        time: turn.timestamp || '',
      });
    }

    for (const log of traceLogs.slice(0, 10)) {
      if (log.category === 'chat') continue;
      const d = new Date(log.ts);
      const hm = Number.isNaN(d.getTime())
        ? ''
        : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      items.push({
        id: log.id,
        bucket: formatDayBucket(log.ts),
        title: log.action,
        summary: log.summary,
        time: hm,
      });
    }

    const grouped = new Map<string, typeof items>();
    for (const it of items) {
      const list = grouped.get(it.bucket) ?? [];
      list.push(it);
      grouped.set(it.bucket, list);
    }
    return Array.from(grouped.entries());
  }, [personalThread?.turns, traceLogs]);

  const filteredModels = useMemo(() => {
    const q = modelFilter.trim().toLowerCase();
    if (!q) return modelCatalog.models;
    return modelCatalog.models.filter(
      (m) =>
        String(m?.label ?? '').toLowerCase().includes(q) ||
        String(m?.value ?? '').toLowerCase().includes(q),
    );
  }, [modelCatalog.models, modelFilter]);

  const appearance = useWorkbenchAppearance();
  const museStatus = resolveMuseMicroStatus(appearance.state, activeLanes.length);
  const selectedAutomation: StudioAutomationJob | null = useMemo(
    () => automations.find((a) => a.id === selectedAutoId) ?? null,
    [automations, selectedAutoId],
  );

  if (!agentProfileOpen) return null;

  // Grok Bots `Ctrl+Shift+I` Specialist Bot Details Drawer when a non-lead Bot is active
  if (activeSpecialist) {
    const emblem = resolveBotEmblemStyle(activeSpecialist.id);
    const handleSaveSpecialist = async (ev: React.FormEvent) => {
      ev.preventDefault();
      if (!specName.trim() || savingSpec) return;
      setSavingSpec(true);
      try {
        await updateAgentProfileDetails(activeSpecialist.id, {
          name: specName.trim(),
          avatar: activeSpecialist.avatar ?? '',
          description: specDesc.trim(),
          instructions: specInstructions.trim(),
        });
      } finally {
        setSavingSpec(false);
      }
    };

    return (
      <aside
        aria-label="Bot Details Drawer"
        className="relative flex h-full w-[min(344px,calc(100vw-54px))] shrink-0 flex-col overflow-hidden border-l border-[var(--dcc-divider)] bg-[var(--dcc-pane)] text-[var(--dcc-text)] select-none"
      >
        <button
          type="button"
          onClick={() => setAgentProfileOpen(false)}
          title="收起 Bot 详情 (Esc)"
          className="absolute right-3.5 top-3.5 z-10 grid h-7 w-7 place-items-center rounded-full text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          <X size={15} />
        </button>

        <div className="flex shrink-0 flex-col items-center border-b border-[var(--dcc-divider)] px-5 pb-4 pt-6">
          {activeSpecialist.avatar ? (
            <WorkbenchAvatar agentId={activeSpecialist.id} size={56} />
          ) : (
            <BotGeometricAvatar
              agentId={activeSpecialist.id}
              name={activeSpecialist.name}
              shape={emblem.shape}
              accent={emblem.accent}
              size={56}
              active
            />
          )}
          <div className="mt-2.5 text-[15px] font-semibold text-[var(--dcc-text)]">
            {activeSpecialist.name}
          </div>
          <div className="mt-0.5 font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
            {activeSpecialist.id} · {activeSpecialist.provider || activeBackend}
          </div>
        </div>

        <form
          onSubmit={(e) => void handleSaveSpecialist(e)}
          className="flex-1 space-y-4 overflow-y-auto px-4 py-4 text-[12px]"
        >
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--dcc-secondary)]">Bot 名称</span>
            <input
              value={specName}
              onChange={(e) => setSpecName(e.target.value)}
              className="h-[34px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 text-[var(--dcc-text)]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--dcc-secondary)]">职责简介</span>
            <input
              value={specDesc}
              onChange={(e) => setSpecDesc(e.target.value)}
              placeholder="例如：负责场景巡检、材质核对或资产审片"
              className="h-[34px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 text-[var(--dcc-text)]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--dcc-secondary)]">
              系统提示词 (Instructions)
            </span>
            <textarea
              rows={7}
              value={specInstructions}
              onChange={(e) => setSpecInstructions(e.target.value)}
              placeholder="定义该 Bot 的角色边界、输出风格与工具使用偏好…"
              className="w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-2.5 leading-[1.55] text-[var(--dcc-text)]"
            />
          </label>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={() => setBotDrawerAgentId(activeSpecialist.id)}
              className="inline-flex h-[32px] items-center gap-1.5 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 text-[11.5px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
            >
              <Link2 size={12.5} />
              <span>IM 频道绑定</span>
            </button>

            <button
              type="submit"
              disabled={savingSpec || !specName.trim()}
              className="inline-flex h-[32px] items-center gap-1.5 rounded-[9px] bg-[var(--dcc-ink-btn)] px-4 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90 disabled:opacity-50"
            >
              <Check size={13} />
              <span>{savingSpec ? '保存中…' : '保存 Bot 配置'}</span>
            </button>
          </div>
        </form>
      </aside>
    );
  }

  const handleOpenMemoryDoc = async (docPath: string, docTitle: string) => {
    await openMarkdownEditorTab({
      path: docPath,
      title: docTitle,
      scope: 'personal-memory',
    });
    if (typeof window !== 'undefined' && window.innerWidth < 1140) {
      setAgentProfileOpen(false);
    }
    showToast(`✓ 已在右侧编辑器打开 ${docTitle}`);
  };

  const handleCopyPairingToken = async () => {
    let token = personalMemory?.federation?.pairing_token || '';
    if (!token) {
      try {
        const fresh = await cuemeshClient.getFederationSyncStatus('voxy-lead');
        token = fresh.pairing_token || '';
      } catch (err) {
        showToast(err instanceof Error ? err.message : '无法读取配对令牌');
        return;
      }
    }
    if (!token) {
      showToast('当前尚未生成配对令牌，请稍后重试');
      return;
    }
    const ok = await writeClipboardReliable(token);
    setCopiedToken(true);
    window.setTimeout(() => setCopiedToken(false), 2000);
    showToast(
      ok
        ? '✓ 已复制 cmfed1 一体配对令牌（可在 WSL / Podman / 远端节点粘贴配对）'
        : `配对令牌: ${token.slice(0, 24)}…`,
    );
  };

  const handleToggleHostLanListener = async () => {
    if (!isTauriRuntime() || togglingLan) return;
    setTogglingLan(true);
    try {
      const nextEnabled = !(hostStatus?.lan_enabled ?? false);
      const updated = await setCueMeshLanAccess(nextEnabled);
      setHostStatus(updated);
      showToast(
        updated.lan_enabled
          ? `✓ 已开启 0.0.0.0:${updated.port} 互通监听（WSL / Podman / 局域网可直接连接）`
          : `已恢复仅本机回环监听 (${updated.bind})`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingLan(false);
    }
  };

  const handleBackendSwitch = async (next: PersonalAgentBackend) => {
    if (next === activeBackend || switchingBackend) return;
    setSwitchingBackend(next);
    try {
      await switchAgentBackend(next);
    } finally {
      setSwitchingBackend(null);
    }
  };

  const handleSaveAgentName = async () => {
    const trimmed = nameDraft.trim();
    setRenaming(false);
    if (!trimmed || trimmed === agentName) return;
    await saveRuntimeConfig({ agentName: trimmed });
  };

  return (
    <aside
      aria-label={t('cards.personalAgent')}
      className="relative flex h-full w-[min(344px,calc(100vw-54px))] shrink-0 flex-col overflow-hidden border-l border-[var(--dcc-divider)] bg-[var(--dcc-pane)] text-[var(--dcc-text)] select-none"
    >
      {/* Top Close Button */}
      <button
        type="button"
        onClick={() => setAgentProfileOpen(false)}
        title="收起智能体侧边栏 (Esc)"
        className="absolute right-3.5 top-3.5 z-10 grid h-7 w-7 place-items-center rounded-full text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
      >
        <X size={15} />
      </button>

      {/* Avatar + Name + Calm Muse Micro-Status Header */}
      <div className="flex shrink-0 flex-col items-center px-5 pb-3 pt-5">
        <div className="relative">
          <div className="grid h-[112px] w-[112px] place-items-center overflow-hidden rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] shadow-sm">
            {previewState ? (
              <AssistantAvatar skin={skin} state={previewState} size={96} animate />
            ) : (
              <WorkbenchAvatar size={96} animate />
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              const nextSkin = nextVoxySkin(skin);
              setSkin(nextSkin);
              showToast(`✓ 已切换 ${agentName} 形象皮肤`);
            }}
            title={`切换 ${agentName} 形象皮肤`}
            className="absolute bottom-0.5 right-0.5 grid h-[28px] w-[28px] place-items-center rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] text-[var(--dcc-secondary)] shadow-sm hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <Pencil size={12.5} />
          </button>
        </div>

        {/* 6-Skin Live Animated Switcher + Interactive Multi-State Motion Preview */}
        <div
          data-testid="buddy-six-skin-picker"
          className="mt-3 flex items-center justify-center gap-1.5"
        >
          {FEATURED_BUDDY_SKINS.map((item) => {
            const active = skin === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                aria-label={`切换形象：${item.label}`}
                title={`${item.label}（点击实时切换形象）`}
                onClick={() => {
                  setSkin(item.id);
                  showToast(`✓ 已切换为「${item.label}」`);
                }}
                className={`grid h-[38px] w-[38px] shrink-0 place-items-center overflow-hidden rounded-full border transition-all ${
                  active
                    ? 'scale-105 border-[var(--dcc-link)] bg-[var(--dcc-active)] ring-2 ring-[var(--dcc-link)]/30'
                    : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] opacity-80 hover:scale-105 hover:border-[var(--dcc-border-strong)] hover:opacity-100'
                }`}
              >
                <AssistantAvatar
                  skin={item.id}
                  state={active ? (previewState ?? 'idle') : 'idle'}
                  size={32}
                  animate={active}
                />
              </button>
            );
          })}
        </div>

        <div
          data-testid="buddy-state-motion-strip"
          className="mt-1.5 flex flex-wrap items-center justify-center gap-1"
        >
          {LIVE_PREVIEW_STATES.map((st) => {
            const active = (previewState ?? 'idle') === st.id;
            return (
              <button
                key={st.id}
                type="button"
                onClick={() => setPreviewState(st.id === 'idle' ? null : st.id)}
                className={`whitespace-nowrap rounded-full border px-2 py-[2px] text-[10px] transition-colors ${
                  active
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'border-transparent bg-[var(--dcc-canvas)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                }`}
              >
                {st.label}
              </button>
            );
          })}
        </div>

        {renaming ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSaveAgentName();
            }}
            className="mt-2 flex items-center gap-1.5"
          >
            <input
              autoFocus
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              onBlur={() => void handleSaveAgentName()}
              className="h-[28px] w-[150px] rounded-[8px] border border-[var(--dcc-focus-border)] bg-[var(--dcc-canvas)] px-2.5 text-center text-[14px] font-semibold text-[var(--dcc-text)]"
            />
          </form>
        ) : (
          <button
            type="button"
            onClick={() => {
              setNameDraft(agentName);
              setRenaming(true);
            }}
            title={t('cards.rename')}
            className="mt-2 inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[15px] font-semibold tracking-[-0.01em] text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
          >
            <span>{agentName}</span>
          </button>
        )}

        <div className="mt-0.5 flex flex-wrap items-center justify-center gap-1.5 text-[12px] text-[var(--dcc-secondary)]">
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`h-2 w-2 rounded-full ${cuemeshOnline ? 'bg-[#22c55e]' : 'bg-[#ef4444]'}`}
            />
            <span>
              {cuemeshOnline ? 'Connected' : 'Offline'} ·{' '}
              {activeBackend === 'codex' ? 'Codex' : 'Claude Code'}
            </span>
          </span>
          {museStatus && (
            <span
              data-testid="inspector-muse-micro-status"
              className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--dcc-text)]"
            >
              <span className="dcc-pulse h-1.5 w-1.5 rounded-full bg-[#3b82f6]" />
              <span>{museStatus.label}</span>
            </span>
          )}
        </div>

        {/* 4-Tab Segmented Pill Bar */}
        <div className="mt-3.5 grid w-full grid-cols-4 gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-1">
          {[
            { id: 'activity' as const, icon: ListChecks, title: '主动日程与活动时间线' },
            { id: 'backend' as const, icon: Cpu, title: '后端引擎与模型配置' },
            { id: 'identity' as const, icon: Brain, title: 'IDENTITY · SOUL · MEMORY' },
            { id: 'logs' as const, icon: Terminal, title: '调试与行为追溯日志' },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = agentProfileTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                title={tab.title}
                onClick={() => setAgentProfileTab(tab.id)}
                className={`grid h-[28px] place-items-center rounded-full transition-colors ${
                  active
                    ? 'bg-[var(--dcc-card)] text-[var(--dcc-text)] shadow-sm'
                    : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-secondary)]'
                }`}
              >
                <Icon size={14} />
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 overflow-y-auto border-t border-[var(--dcc-divider)] px-4 py-3.5">
        {/* TAB 1: Scheduled Tasks, Codex-Style Drill-Down Progress Timeline & Activity Stream */}
        {agentProfileTab === 'activity' && selectedAutomation && (
          <div className="space-y-3.5">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setSelectedAutoId(null)}
                className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] font-medium text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <ArrowLeft size={13.5} />
                <span>返回活动列表</span>
              </button>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => void runAutomationJobNow(selectedAutomation.id)}
                  title="立即触发执行"
                  className="inline-flex h-[26px] items-center gap-1 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-active)]"
                >
                  <Play size={11} />
                  <span>运行</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void toggleAutomationJob(
                      selectedAutomation.id,
                      !selectedAutomation.enabled,
                    )
                  }
                  title={selectedAutomation.enabled ? '暂停任务' : '恢复启用'}
                  className="grid h-[26px] w-[26px] place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                >
                  {selectedAutomation.enabled ? <Pause size={11.5} /> : <Play size={11.5} />}
                </button>
              </div>
            </div>

            <div className="rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3.5">
              <div className="flex items-start gap-2.5">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-[var(--dcc-active)] text-[var(--dcc-text)]">
                  <CalendarClock size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
                    {selectedAutomation.name}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        selectedAutomation.enabled ? 'bg-[#22c55e]' : 'bg-[var(--dcc-muted)]'
                      }`}
                    />
                    <span>{selectedAutomation.enabled ? '监控中' : '已暂停'}</span>
                    <span>·</span>
                    <span>{selectedAutomation.scheduleLabel || selectedAutomation.scheduleExpr}</span>
                  </div>
                </div>
              </div>
              <div className="mt-2.5 min-w-0 text-[12px]">
                <CardMarkdown text={selectedAutomation.prompt} />
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-[11.5px] font-semibold text-[var(--dcc-secondary)]">
                进度与触发时间线
              </div>
              <div className="relative space-y-3 border-l border-[var(--dcc-divider)] pl-4 ml-2">
                {(selectedAutomation.history ?? []).map((ev, idx) => (
                  <div key={ev.id} className="relative space-y-0.5">
                    <span className="absolute -left-[21px] top-0.5 grid h-3.5 w-3.5 place-items-center rounded-full bg-[var(--dcc-pane)]">
                      {idx === 0 ? (
                        <CircleDot size={12} className="text-[#22c55e]" />
                      ) : (
                        <CheckCircle2 size={12} className="text-[var(--dcc-muted)]" />
                      )}
                    </span>
                    <div className="text-[12px] font-medium text-[var(--dcc-text)]">
                      <ReleaseNotesSummary text={ev.title} />
                    </div>
                    <div className="text-[11px] leading-[1.45] text-[var(--dcc-muted)]">
                      <CardMarkdown text={ev.detail} />
                    </div>
                    <div className="font-mono-tabular text-[10px] text-[var(--dcc-subtle)]">
                      {new Date(ev.ts).toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {agentProfileTab === 'activity' && !selectedAutomation && (
          <div className="space-y-4">
            {/* Scheduled & Proactive Worker Header */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setSchedExpanded((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--dcc-text)]"
                >
                  <span>
                    {scheduledItems.length > 0
                      ? `${scheduledItems.length} scheduled task${scheduledItems.length > 1 ? 's' : ''}`
                      : 'Proactive Loop Ready'}
                  </span>
                  <ChevronDown
                    size={13}
                    className={`text-[var(--dcc-muted)] transition-transform ${
                      schedExpanded ? '' : '-rotate-90'
                    }`}
                  />
                </button>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setQuickAutoOpen((v) => !v)}
                    title="快速创建跨端同步自动化任务（Desktop / MCP / Maya AuroraView 共享）"
                    className="grid h-[26px] w-[26px] place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                  >
                    <Plus size={12.5} />
                  </button>
                  <button
                    type="button"
                    onClick={() => void triggerProactiveCheckIn()}
                    className="inline-flex h-[26px] items-center gap-1 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)] transition-colors hover:bg-[var(--dcc-active)]"
                  >
                    <Zap size={11.5} className="text-[#f59e0b]" />
                    <span>主动巡检</span>
                  </button>
                </div>
              </div>

              {quickAutoOpen && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!quickAutoName.trim() || !quickAutoPrompt.trim()) return;
                    await saveAutomationJob({
                      name: quickAutoName.trim(),
                      agentId: 'voxy-lead',
                      targetDcc: instances[0]?.name || null,
                      scheduleExpr: quickAutoCron.trim() || '0 9 * * 1-5',
                      scheduleLabel: quickAutoCron.trim() || '0 9 * * 1-5',
                      prompt: quickAutoPrompt.trim(),
                      enabled: true,
                    });
                    setQuickAutoOpen(false);
                  }}
                  className="space-y-2 rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-3 text-[11.5px]"
                >
                  <div className="font-semibold text-[var(--dcc-text)]">
                    新建跨端同步自动化任务
                  </div>
                  <input
                    value={quickAutoName}
                    onChange={(e) => setQuickAutoName(e.target.value)}
                    placeholder="任务标题"
                    className="h-[28px] w-full rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[var(--dcc-text)]"
                  />
                  <input
                    value={quickAutoCron}
                    onChange={(e) => setQuickAutoCron(e.target.value)}
                    placeholder="Cron (例如 0 9 * * 1-5)"
                    className="h-[28px] w-full rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 font-mono-tabular text-[var(--dcc-text)]"
                  />
                  <textarea
                    rows={2}
                    value={quickAutoPrompt}
                    onChange={(e) => setQuickAutoPrompt(e.target.value)}
                    placeholder="定时执行的提示词指令…"
                    className="w-full resize-none rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-2 text-[var(--dcc-text)]"
                  />
                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setQuickAutoOpen(false)}
                      className="rounded-md px-2.5 py-1 text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      className="rounded-md bg-[var(--dcc-send-bg)] px-3 py-1 font-medium text-[var(--dcc-send-fg)]"
                    >
                      创建并同步
                    </button>
                  </div>
                </form>
              )}

              {schedExpanded && (
                <div className="space-y-1.5">
                  <div className="flex items-start gap-2.5 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-2">
                    <CalendarClock size={15} className="mt-0.5 shrink-0 text-[#f59e0b]" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12.5px] font-medium text-[var(--dcc-text)]">
                        CueMesh Proactive Heartbeat Worker
                      </div>
                      <div className="text-[11px] text-[var(--dcc-muted)]">
                        {proactive.enabled
                          ? `Every ${proactiveIntervalMins}m · Idle memory consolidation ${idleConsolidationMins}m`
                          : 'Paused · Click Backend tab to enable'}
                      </div>
                    </div>
                  </div>

                  {automations.slice(0, 5).map((sc) => (
                    <button
                      key={sc.id}
                      type="button"
                      onClick={() => setSelectedAutoId(sc.id)}
                      className="flex w-full items-center justify-between gap-2.5 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-2 text-left transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
                    >
                      <div className="flex min-w-0 items-start gap-2.5">
                        <CalendarClock
                          size={15}
                          className="mt-0.5 shrink-0 text-[var(--dcc-secondary)]"
                        />
                        <div className="min-w-0">
                          <div className="truncate text-[12.5px] font-medium text-[var(--dcc-text)]">
                            {sc.name}
                          </div>
                          <div className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                            {sc.enabled ? '监控中' : '已暂停'} · {sc.scheduleLabel || sc.scheduleExpr}
                          </div>
                        </div>
                      </div>
                      <ChevronRight size={13} className="shrink-0 text-[var(--dcc-muted)]" />
                    </button>
                  ))}

                  <button
                    type="button"
                    onClick={() => {
                      setRailView('automations');
                    }}
                    className="w-full py-1 text-center text-[11.5px] font-medium text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                  >
                    See all scheduled tasks →
                  </button>
                </div>
              )}
            </div>

            {/* Self-Directed Autonomous Tasks & Zero-LLM World Sensor */}
            <div className="space-y-2 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--dcc-text)]">
                    <Sparkles size={13} className="text-[#f59e0b]" />
                    <span>{agentName} 自主待办与环境感知</span>
                  </div>
                  <div className="mt-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                    在线软件 {personalMemory?.sensor_state?.live_dcc_count ?? instances.length} · 静默免打扰{' '}
                    {proactive.silent_ok_count ?? personalMemory?.sensor_state?.silent_heartbeat_count ?? 0} 次
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setAutonomyFormOpen((v) => !v)}
                  className="inline-flex h-[25px] shrink-0 items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11px] font-medium text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                >
                  <Plus size={11.5} />
                  <span>自主目标</span>
                </button>
              </div>

              {autonomyFormOpen && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!autonomyTitle.trim()) return;
                    await createAutonomyTask({
                      title: autonomyTitle.trim(),
                      goal: autonomyGoal.trim() || autonomyTitle.trim(),
                      trigger_kind: autonomyTrigger,
                    });
                    setAutonomyTitle('');
                    setAutonomyGoal('');
                    setAutonomyFormOpen(false);
                  }}
                  className="space-y-1.5 rounded-[10px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-2.5 text-[11.5px]"
                >
                  <input
                    value={autonomyTitle}
                    onChange={(e) => setAutonomyTitle(e.target.value)}
                    placeholder={`交给 ${agentName} 空闲时自主跟进的目标…`}
                    className="h-[27px] w-full rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[var(--dcc-text)]"
                  />
                  <textarea
                    rows={2}
                    value={autonomyGoal}
                    onChange={(e) => setAutonomyGoal(e.target.value)}
                    placeholder="执行标准或检查细节（可选）…"
                    className="w-full resize-none rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-2 text-[var(--dcc-text)]"
                  />
                  <div className="flex items-center justify-between pt-0.5">
                    <select
                      value={autonomyTrigger}
                      onChange={(e) =>
                        setAutonomyTrigger(e.target.value === 'dcc_online' ? 'dcc_online' : 'idle')
                      }
                      className="h-[24px] rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-1.5 text-[10.5px] text-[var(--dcc-secondary)]"
                    >
                      <option value="idle">会话空闲时自动推进</option>
                      <option value="dcc_online">DCC 软件在线时自动推进</option>
                    </select>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => setAutonomyFormOpen(false)}
                        className="rounded px-2 py-0.5 text-[11px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                      >
                        取消
                      </button>
                      <button
                        type="submit"
                        className="rounded bg-[var(--dcc-send-bg)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--dcc-send-fg)]"
                      >
                        加入队列
                      </button>
                    </div>
                  </div>
                </form>
              )}

              {(personalMemory?.autonomy_tasks ?? []).length === 0 ? (
                <div className="rounded-[9px] bg-[var(--dcc-canvas)] px-2.5 py-2 text-[11px] leading-[1.5] text-[var(--dcc-muted)]">
                  当对话中提到「稍后帮我… / 空闲时跟进…」或 {agentName} 巡检发现待跟进事项时，会自动在此创建自主任务并在空闲时静默执行。
                </div>
              ) : (
                <div className="space-y-1.5">
                  {(personalMemory?.autonomy_tasks ?? []).slice(0, 5).map((task) => (
                    <div
                      key={task.id}
                      className="flex items-start justify-between gap-2 rounded-[9px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2.5 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              task.status === 'completed'
                                ? 'bg-[#22c55e]'
                                : task.status === 'running'
                                  ? 'bg-[#f59e0b]'
                                  : 'bg-[#38bdf8]'
                            }`}
                          />
                          <span className="truncate text-[12px] font-medium text-[var(--dcc-text)]">
                            <ReleaseNotesSummary text={task.title} />
                          </span>
                        </div>
                        <div className="mt-0.5 line-clamp-1 text-[10.5px] text-[var(--dcc-muted)]">
                          <ReleaseNotesSummary text={task.last_result || task.goal} />
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {task.status !== 'completed' && (
                          <button
                            type="button"
                            title="立即自主执行"
                            onClick={() => void runAutonomyTask(task.id)}
                            className="grid h-6 w-6 place-items-center rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                          >
                            <Play size={10.5} />
                          </button>
                        )}
                        <button
                          type="button"
                          title="移除自主任务"
                          onClick={() => void deleteAutonomyTask(task.id)}
                          className="grid h-6 w-6 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[#ef4444]"
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Completed Activity Stream */}
            {activityGroups.map(([bucket, list]) => (
              <div key={bucket} className="space-y-2">
                <div className="text-[11.5px] font-semibold text-[var(--dcc-secondary)]">
                  {bucket}
                </div>
                <div className="space-y-1.5">
                  {list.map((act) => (
                    <div
                      key={act.id}
                      className="flex items-start gap-2.5 rounded-[10px] px-2 py-1.5 transition-colors hover:bg-[var(--dcc-hover)]"
                    >
                      <CheckCircle2
                        size={14}
                        className="mt-0.5 shrink-0 text-[var(--dcc-muted)]"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12.5px] font-medium text-[var(--dcc-text)]">
                          <ReleaseNotesSummary text={act.title} />
                        </div>
                        <div className="line-clamp-1 text-[11.5px] text-[var(--dcc-muted)]">
                          <ReleaseNotesSummary text={act.summary} />
                        </div>
                        {act.time && (
                          <div className="mt-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-subtle)]">
                            {act.time}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* TAB 2: Personal Agent Backend Switcher (Claude Code vs Codex), Full Models & Proactive Config */}
        {agentProfileTab === 'backend' && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="text-[11.5px] font-semibold text-[var(--dcc-secondary)]">
                {t('cards.backend')} (CueMesh Runtime)
              </div>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    {
                      id: 'claude-code' as const,
                      title: 'Claude Code',
                      sub: '本机 ~/.claude 全量模型与 MCP',
                    },
                    {
                      id: 'codex' as const,
                      title: 'Codex',
                      sub: 'codex app-server JSON-RPC',
                    },
                  ] as const
                ).map((opt) => {
                  const selected = activeBackend === opt.id;
                  const busy = switchingBackend === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={Boolean(switchingBackend)}
                      onClick={() => void handleBackendSwitch(opt.id)}
                      className={`flex flex-col items-start rounded-[12px] border p-3 text-left transition-colors ${
                        selected
                          ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)]'
                          : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] hover:border-[var(--dcc-border-strong)]'
                      }`}
                    >
                      <div className="flex w-full items-center justify-between">
                        <span className="text-[13px] font-semibold text-[var(--dcc-text)]">
                          {opt.title}
                        </span>
                        {busy ? (
                          <RefreshCw size={12} className="animate-spin text-[var(--dcc-muted)]" />
                        ) : (
                          selected && <Check size={13} className="text-[#22c55e]" />
                        )}
                      </div>
                      <span className="mt-1 text-[11px] leading-[1.4] text-[var(--dcc-muted)]">
                        {opt.sub}
                      </span>
                    </button>
                  );
                })}
              </div>

              {detectedRuntimes.length > 0 && (
                <div
                  data-testid="cuemesh-local-runtimes"
                  className="mt-2 space-y-1.5 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-2.5"
                >
                  <div className="flex items-center justify-between text-[10.5px] font-medium text-[var(--dcc-muted)]">
                    <span>本机多 Agent Runtime 探测 (CueMesh)</span>
                    <span className="font-mono-tabular">
                      {detectedRuntimes.filter((r) => r.installed).length}/{detectedRuntimes.length} 已安装
                    </span>
                  </div>
                  <div className="space-y-1">
                    {detectedRuntimes.map((rt) => (
                      <div
                        key={rt.id}
                        className="flex items-center justify-between gap-2 rounded-[7px] bg-[var(--dcc-card)] px-2 py-1 text-[11px]"
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              rt.installed ? 'bg-[var(--dcc-connected)]' : 'bg-[var(--dcc-subtle)]'
                            }`}
                          />
                          <span className="truncate font-medium text-[var(--dcc-text)]">
                            {rt.display_name}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                          <span className="max-w-[96px] truncate">
                            {rt.installed ? rt.version : '未安装'}
                          </span>
                          {rt.connected && (
                            <span className="rounded bg-[var(--dcc-active)] px-1 py-[0.5px] text-[9.5px] text-[var(--dcc-connected)]">
                              MCP
                            </span>
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Full Searchable Model Selector */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11.5px]">
                <span className="font-semibold text-[var(--dcc-secondary)]">
                  可用模型列表 ({modelCatalog.models.length})
                </span>
                <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                  当前: {modelCatalog.currentModel}
                </span>
              </div>

              <div className="relative">
                <Search
                  size={12.5}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--dcc-muted)]"
                />
                <input
                  value={modelFilter}
                  onChange={(e) => setModelFilter(e.target.value)}
                  placeholder={`搜索 ${modelCatalog.models.length} 个已发现模型…`}
                  className="h-[30px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] pl-7 pr-2.5 text-[12px] text-[var(--dcc-text)]"
                />
              </div>

              <div className="max-h-[176px] space-y-0.5 overflow-y-auto rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-1">
                {filteredModels.map((m) => {
                  const selected = m.value === modelCatalog.currentModel;
                  return (
                    <button
                      key={m.value}
                      type="button"
                      onClick={() => void selectModelOption(m.value)}
                      className={`flex w-full items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] ${
                        selected
                          ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                          : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate">{m.label}</div>
                        {m.label !== m.value && (
                          <div className="truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                            {m.value}
                          </div>
                        )}
                      </div>
                      {selected && <Check size={12.5} className="shrink-0 text-[#22c55e]" />}
                    </button>
                  );
                })}
              </div>

              {/* Reasoning Effort */}
              <div className="flex flex-wrap gap-1 pt-1">
                {modelCatalog.efforts.map((ef) => {
                  const active = ef.value === modelCatalog.currentEffort;
                  return (
                    <button
                      key={ef.value}
                      type="button"
                      onClick={() => void selectEffortOption(ef.value)}
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                        active
                          ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                          : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                      }`}
                    >
                      {ef.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Global & Per-Agent Reply Language Policy */}
            <div className="space-y-2 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-[12.5px] font-semibold text-[var(--dcc-text)]">
                    智能体回复语言 (Reply Language)
                  </div>
                  <div className="text-[11px] text-[var(--dcc-muted)]">
                    同步至全局配置、SOUL.md 与对话思考回执
                  </div>
                </div>
                <span className="rounded bg-[var(--dcc-hover)] px-1.5 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
                  {runtimeConfig?.replyLanguage || 'zh-CN'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                {(
                  [
                    { code: 'zh-CN' as const, label: '简体中文', sub: '全程中文推理与回复' },
                    { code: 'en-US' as const, label: 'English', sub: 'Full English output' },
                    { code: 'ja-JP' as const, label: '日本語', sub: '日本語で思考・応答' },
                    { code: 'auto' as const, label: '自动跟随', sub: '匹配最新提问语言' },
                  ] as const
                ).map((opt) => {
                  const activeLang = runtimeConfig?.replyLanguage || 'zh-CN';
                  const selected = activeLang === opt.code;
                  return (
                    <button
                      key={opt.code}
                      type="button"
                      onClick={() => void setReplyLanguage(opt.code)}
                      className={`flex flex-col items-start rounded-[9px] border px-2.5 py-1.5 text-left transition-colors ${
                        selected
                          ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)]'
                          : 'border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] hover:border-[var(--dcc-border-strong)]'
                      }`}
                    >
                      <div className="flex w-full items-center justify-between text-[12px] font-medium text-[var(--dcc-text)]">
                        <span>{opt.label}</span>
                        {selected && <Check size={11.5} className="text-[#22c55e]" />}
                      </div>
                      <span className="text-[10px] text-[var(--dcc-muted)]">{opt.sub}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Proactive Scheduler Loop Settings */}
            <div className="space-y-2 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-[12.5px] font-semibold text-[var(--dcc-text)]">
                    主动巡检与睡眠记忆归档 Worker
                  </div>
                  <div className="text-[11px] text-[var(--dcc-muted)]">
                    CueMesh Tokio 后台定时触发 HEARTBEAT.md 与分集整理
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void updateProactiveSettings({ enabled: !proactive.enabled })
                  }
                  className={`h-[22px] w-[40px] rounded-full p-0.5 transition-colors ${
                    proactive.enabled ? 'bg-[#22c55e]' : 'bg-[var(--dcc-hover)]'
                  }`}
                >
                  <span
                    className={`block h-[18px] w-[18px] rounded-full bg-white transition-transform ${
                      proactive.enabled ? 'translate-x-[18px]' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between pt-1 text-[11.5px]">
                <span className="text-[var(--dcc-secondary)]">主动巡检周期</span>
                <div className="flex items-center gap-1">
                  {[15, 30, 60, 90].map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      onClick={() =>
                        void updateProactiveSettings({ interval_minutes: mins })
                      }
                      className={`rounded-md border px-2 py-0.5 font-mono-tabular text-[11px] ${
                        proactiveIntervalMins === mins
                          ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                          : 'border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)]'
                      }`}
                    >
                      {mins}m
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between pt-1 text-[11.5px]">
                <span className="text-[var(--dcc-secondary)]">DCC 拓扑变化自动感知</span>
                <button
                  type="button"
                  onClick={() =>
                    void updateProactiveSettings({
                      auto_on_delta: !(proactive.auto_on_delta ?? true),
                    })
                  }
                  className={`rounded-md border px-2 py-0.5 text-[10.5px] ${
                    (proactive.auto_on_delta ?? true)
                      ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)]'
                  }`}
                >
                  {(proactive.auto_on_delta ?? true) ? '已开启' : '已关闭'}
                </button>
              </div>

              <div className="flex items-center justify-between pt-0.5 text-[11.5px]">
                <span className="text-[var(--dcc-secondary)]">无变化时 [HEARTBEAT_OK] 静默免打扰</span>
                <button
                  type="button"
                  onClick={() =>
                    void updateProactiveSettings({
                      silent_when_ok: !(proactive.silent_when_ok ?? true),
                    })
                  }
                  className={`rounded-md border px-2 py-0.5 text-[10.5px] ${
                    (proactive.silent_when_ok ?? true)
                      ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)]'
                  }`}
                >
                  {(proactive.silent_when_ok ?? true) ? '已开启' : '已关闭'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: IDENTITY.md + SOUL + MEMORY Cards (OpenMausBot / Muse Reference Design) */}
        {agentProfileTab === 'identity' && (
          <div className="space-y-3.5">
            {/* Identity Edit Box */}
            <div className="rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[var(--dcc-text)]">
                  {agentName}
                </span>
                <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                  IDENTITY.md · L1
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleOpenMemoryDoc('IDENTITY.md', 'IDENTITY.md')}
                className="flex h-[34px] w-full items-center justify-center gap-1.5 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[12.5px] font-medium text-[var(--dcc-text)] transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
              >
                <Pencil size={12.5} />
                <span>Edit</span>
              </button>
            </div>

            {/* Side-by-Side Matte SOUL & MEMORY Cards (Zero Neon / Zero Purple-Blue Gradient) */}
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => void handleOpenMemoryDoc('SOUL.md', 'SOUL.md')}
                className="group flex h-[118px] flex-col justify-between rounded-[14px] border border-[#9e3344]/60 bg-[#7a2230] p-3.5 text-left text-white transition-transform hover:scale-[1.01]"
              >
                <div>
                  <div className="font-mono-tabular text-[13px] font-bold tracking-wide">
                    SOUL
                  </div>
                  <div className="mt-0.5 font-mono-tabular text-[9.5px] tracking-[0.08em] text-white/75">
                    ACCESS WITH CARE
                  </div>
                </div>
                <div className="flex items-center justify-between font-mono-tabular text-[11px] text-white/85">
                  <span>{formatShortCardDate(personalMemory?.soul_updated_at)}</span>
                  <Heart size={13} className="fill-white/80 text-white/80" />
                </div>
              </button>

              <button
                type="button"
                onClick={() => void handleOpenMemoryDoc('MEMORY.md', 'MEMORY.md')}
                className="group flex h-[118px] flex-col justify-between rounded-[14px] border border-[#355991]/60 bg-[#1f3a63] p-3.5 text-left text-white transition-transform hover:scale-[1.01]"
              >
                <div>
                  <div className="font-mono-tabular text-[13px] font-bold tracking-wide">
                    MEMORY
                  </div>
                  <div className="mt-0.5 font-mono-tabular text-[9.5px] tracking-[0.08em] text-white/75">
                    ACCESS WITH CARE
                  </div>
                </div>
                <div className="flex items-center justify-between font-mono-tabular text-[11px] text-white/85">
                  <span>{formatShortCardDate(personalMemory?.memory_updated_at)}</span>
                  <Heart size={13} className="fill-white/80 text-white/80" />
                </div>
              </button>
            </div>

            {/* Layer 3-5 Active Continuity Summary + Topic Files */}
            <div className="space-y-2 rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--dcc-text)]">
                  <Sparkles size={13} className="text-[var(--dcc-secondary)]" />
                  <span>5 层记忆架构实时状态</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setRailView('memory');
                    if (typeof window !== 'undefined' && window.innerWidth < 1140) {
                      setAgentProfileOpen(false);
                    }
                  }}
                  className="font-mono-tabular text-[11px] text-[var(--dcc-connected)] hover:underline"
                  title="点击打开完整 5 层互通记忆中心"
                >
                  ● Active →
                </button>
              </div>

              <div className="grid grid-cols-3 gap-1.5 pt-0.5 text-center font-mono-tabular text-[11px]">
                <button
                  type="button"
                  onClick={() => void handleOpenMemoryDoc('MEMORY.md', 'MEMORY.md')}
                  title="点击在右侧编辑器打开 MEMORY.md"
                  className="rounded-[8px] border border-transparent bg-[var(--dcc-canvas)] px-2 py-1.5 transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
                >
                  <div className="font-semibold text-[var(--dcc-text)]">
                    {personalMemoryGauge ? `${personalMemoryGauge.lines}/200` : 'L2'}
                  </div>
                  <div className="text-[10px] text-[var(--dcc-muted)]">MEMORY 行数</div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const firstTopic = personalMemory?.topics?.[0];
                    if (firstTopic) {
                      void handleOpenMemoryDoc(
                        firstTopic.path,
                        firstTopic.path.split('/').pop() || firstTopic.name,
                      );
                    } else {
                      setRailView('memory');
                      if (typeof window !== 'undefined' && window.innerWidth < 1140) {
                        setAgentProfileOpen(false);
                      }
                      showToast('已打开互通记忆中心（可新建或检索 L3 专题记忆）');
                    }
                  }}
                  title="点击查看或管理 L3 专题记忆"
                  className="rounded-[8px] border border-transparent bg-[var(--dcc-canvas)] px-2 py-1.5 transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
                >
                  <div className="font-semibold text-[var(--dcc-text)]">
                    {personalMemory?.topics?.length ?? 0}
                  </div>
                  <div className="text-[10px] text-[var(--dcc-muted)]">L3 专题记忆</div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRailView('memory');
                    if (typeof window !== 'undefined' && window.innerWidth < 1140) {
                      setAgentProfileOpen(false);
                    }
                    showToast('已打开互通记忆中心（L4 分集归档摘要）');
                  }}
                  title="点击查看 L4 分集归档摘要"
                  className="rounded-[8px] border border-transparent bg-[var(--dcc-canvas)] px-2 py-1.5 transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
                >
                  <div className="font-semibold text-[var(--dcc-text)]">
                    {personalEpisodes.length}
                  </div>
                  <div className="text-[10px] text-[var(--dcc-muted)]">L4 分集摘要</div>
                </button>
              </div>

              <div className="space-y-1 pt-1">
                <button
                  type="button"
                  onClick={() => void handleOpenMemoryDoc('HEARTBEAT.md', 'HEARTBEAT.md')}
                  className="flex w-full items-center justify-between rounded-[8px] px-2 py-1.5 text-left text-[12px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  <span className="flex items-center gap-2 font-mono-tabular">
                    <Activity size={12.5} />
                    <span>HEARTBEAT.md</span>
                  </span>
                  <span className="text-[10.5px] text-[var(--dcc-muted)]">主动巡检清单</span>
                </button>

                {(personalMemory?.topics ?? []).slice(0, 5).map((topic) => (
                  <button
                    key={topic.path}
                    type="button"
                    onClick={() =>
                      void handleOpenMemoryDoc(
                        topic.path,
                        topic.path.split('/').pop() || topic.name,
                      )
                    }
                    className="flex w-full items-center justify-between rounded-[8px] px-2 py-1.5 text-left text-[12px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                  >
                    <span className="flex min-w-0 items-center gap-2 font-mono-tabular">
                      <FileText size={12.5} className="shrink-0" />
                      <span className="truncate">{topic.path}</span>
                    </span>
                    <span className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                      {(topic.bytes / 1024).toFixed(1)} KB
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Sovereign Unified Identity & Local-First <-> WSL / Podman / Cloud Federation Sync */}
            <div
              ref={fedPanelRef}
              className="space-y-2.5 rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--dcc-text)]">
                  <Cloud size={13.5} className="text-[var(--dcc-secondary)]" />
                  <span>跨设备一体身份与本地/云端互通</span>
                </span>
                <span
                  className={`rounded px-1.5 py-0.5 font-mono-tabular text-[10px] ${
                    personalMemory?.federation?.last_sync_status === 'synced' ||
                    personalMemory?.federation?.last_sync_status === 'paired'
                      ? 'bg-[#22c55e]/15 font-medium text-[#16a34a] dark:text-[#4ade80]'
                      : 'bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)]'
                  }`}
                >
                  {personalMemory?.federation?.last_sync_status || 'local_only'}
                </span>
              </div>

              <div className="space-y-1 rounded-[9px] bg-[var(--dcc-canvas)] p-2.5 font-mono-tabular text-[10.5px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--dcc-muted)]">统一主体 UID</span>
                  <button
                    type="button"
                    onClick={() => {
                      const uid = personalMemory?.federation?.agent_uid;
                      if (uid) {
                        void writeClipboardReliable(uid);
                        showToast(`✓ 已复制统一主体 UID: ${uid}`);
                      }
                    }}
                    title="点击复制统一主体 UID"
                    className="truncate font-medium text-[var(--dcc-text)] hover:underline"
                  >
                    {personalMemory?.federation?.agent_uid || 'initializing…'}
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--dcc-muted)]">当前物理节点</span>
                  <span className="truncate text-[var(--dcc-secondary)]">
                    {personalMemory?.federation?.node_label || 'local'} (
                    {personalMemory?.federation?.node_role || 'local-primary'})
                  </span>
                </div>
                {personalMemory?.federation?.cloud_upstream_url && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--dcc-muted)]">互通对端地址</span>
                    <span className="truncate text-[#22c55e]">
                      {personalMemory.federation.cloud_upstream_url}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleCopyPairingToken()}
                  className="inline-flex h-[28px] flex-1 items-center justify-center gap-1 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 text-[11px] font-medium text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                >
                  {copiedToken ? <Check size={11.5} className="text-[#22c55e]" /> : <Copy size={11.5} />}
                  <span>{copiedToken ? '已复制 cmfed1 令牌' : '复制一体配对令牌'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const fed = personalMemory?.federation;
                    const nextOpen = !fedConfigOpen;
                    if (nextOpen) {
                      setFedNodeLabel(fed?.node_label || '');
                      setFedNodeRole(
                        (fed?.node_role as 'local-primary' | 'cloud-hub' | 'peer-workstation') ||
                          'local-primary',
                      );
                      setFedCloudUrl(fed?.cloud_upstream_url || '');
                      setFedJoinToken('');
                      void getCueMeshHostStatus().then(setHostStatus);
                      window.setTimeout(() => {
                        fedPanelRef.current?.scrollIntoView({
                          behavior: 'smooth',
                          block: 'end',
                        });
                      }, 40);
                    }
                    setFedConfigOpen(nextOpen);
                  }}
                  className={`inline-flex h-[28px] items-center justify-center gap-1 rounded-[8px] border px-2.5 text-[11px] font-medium transition-colors ${
                    fedConfigOpen
                      ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                      : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  <Link2 size={11.5} />
                  <span>配对/云端</span>
                </button>
                {personalMemory?.federation?.cloud_upstream_url && (
                  <button
                    type="button"
                    disabled={fedSyncing}
                    onClick={async () => {
                      setFedSyncing(true);
                      try {
                        await syncWithCloudNow();
                      } finally {
                        setFedSyncing(false);
                      }
                    }}
                    title="执行 HMAC-SHA256 双向增量同步"
                    className="inline-flex h-[28px] items-center justify-center gap-1 rounded-[8px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)]"
                  >
                    <RefreshCw size={11.5} className={fedSyncing ? 'animate-spin' : ''} />
                    <span>同步</span>
                  </button>
                )}
              </div>

              {fedConfigOpen && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setFedSyncing(true);
                    try {
                      await updateFederationConfig({
                        node_label: fedNodeLabel.trim() || undefined,
                        node_role: fedNodeRole,
                        cloud_upstream_url: fedCloudUrl.trim(),
                        join_pairing_token: fedJoinToken.trim() || undefined,
                      });
                      if (fedCloudUrl.trim()) {
                        await syncWithCloudNow();
                      }
                      setFedJoinToken('');
                      setFedConfigOpen(false);
                    } finally {
                      setFedSyncing(false);
                    }
                  }}
                  className="space-y-2.5 rounded-[10px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] p-2.5 text-[11.5px]"
                >
                  {/* WSL / Podman / LAN Host Listener Toggle right inside Pairing Card */}
                  {isTauriRuntime() && hostStatus && (
                    <div className="space-y-1.5 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--dcc-text)]">
                          <Wifi
                            size={11.5}
                            className={hostStatus.lan_enabled ? 'text-[#22c55e]' : 'text-[var(--dcc-muted)]'}
                          />
                          <span>WSL / Podman / 局域网监听</span>
                        </span>
                        <button
                          type="button"
                          disabled={togglingLan}
                          onClick={() => void handleToggleHostLanListener()}
                          className={`rounded-full border px-2 py-0.5 font-mono-tabular text-[10px] font-medium ${
                            hostStatus.lan_enabled
                              ? 'border-[#22c55e]/40 bg-[#22c55e]/10 text-[#16a34a] dark:text-[#4ade80]'
                              : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
                          }`}
                        >
                          {hostStatus.lan_enabled ? `● 0.0.0.0:${hostStatus.port}` : '开启 0.0.0.0 互通'}
                        </button>
                      </div>
                      <div className="text-[10px] leading-[1.45] text-[var(--dcc-muted)]">
                        推荐：Podman / WSL2 映射端口（如{' '}
                        <code className="font-mono-tabular text-[var(--dcc-secondary)]">
                          -p 127.0.0.1:17484:7474
                        </code>
                        ）并在下方填入{' '}
                        <code className="font-mono-tabular text-[var(--dcc-secondary)]">
                          http://127.0.0.1:17484
                        </code>
                        ，无需放行防火墙即可完成双向消息与记忆同步；局域网其他设备直连本机时再开启上方{' '}
                        <code className="font-mono-tabular text-[var(--dcc-secondary)]">0.0.0.0</code>{' '}
                        监听。
                      </div>
                    </div>
                  )}

                  <div>
                    <div className="mb-1 text-[10.5px] text-[var(--dcc-muted)]">
                      本机节点名称与角色
                    </div>
                    <div className="flex gap-1.5">
                      <input
                        value={fedNodeLabel}
                        onChange={(e) => setFedNodeLabel(e.target.value)}
                        placeholder="例如 Studio Workstation"
                        className="h-[27px] min-w-0 flex-1 rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[var(--dcc-text)]"
                      />
                      <select
                        value={fedNodeRole}
                        onChange={(e) =>
                          setFedNodeRole(
                            e.target.value as
                              | 'local-primary'
                              | 'cloud-hub'
                              | 'peer-workstation',
                          )
                        }
                        className="h-[27px] rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-1.5 text-[11px] text-[var(--dcc-secondary)]"
                      >
                        <option value="local-primary">本地主节点</option>
                        <option value="peer-workstation">协作工作站</option>
                        <option value="cloud-hub">云端中枢</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <div className="mb-1 text-[10.5px] text-[var(--dcc-muted)]">
                      对端 CueMesh 地址（WSL / Podman 映射端口 / 局域网或云端节点）
                    </div>
                    <input
                      value={fedCloudUrl}
                      onChange={(e) => setFedCloudUrl(e.target.value)}
                      placeholder="例如 http://127.0.0.1:17484 或 http://10.0.0.8:7474"
                      className="h-[27px] w-full rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 font-mono-tabular text-[11px] text-[var(--dcc-text)]"
                    />
                  </div>

                  <div>
                    <div className="mb-1 text-[10.5px] text-[var(--dcc-muted)]">
                      加入对端一体配对令牌（可选，粘贴 cmfed1... 共享同一智能体身份）
                    </div>
                    <input
                      value={fedJoinToken}
                      onChange={(e) => setFedJoinToken(e.target.value)}
                      placeholder="cmfed1.pagent_xxx.secret..."
                      className="h-[27px] w-full rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 font-mono-tabular text-[11px] text-[var(--dcc-text)]"
                    />
                  </div>

                  <div className="flex justify-end gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={() => setFedConfigOpen(false)}
                      className="rounded px-2 py-1 text-[11px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      disabled={fedSyncing}
                      className="inline-flex items-center gap-1 rounded bg-[var(--dcc-send-bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--dcc-send-fg)] disabled:opacity-50"
                    >
                      {fedSyncing && <RefreshCw size={10.5} className="animate-spin" />}
                      <span>{fedCloudUrl.trim() ? '保存并立即同步' : '保存互通配置'}</span>
                    </button>
                  </div>
                </form>
              )}

              {(personalMemory?.federation?.known_peers ?? []).length > 0 && (
                <div className="space-y-1 pt-0.5">
                  <div className="text-[10.5px] font-medium text-[var(--dcc-muted)]">
                    已认证互通节点 ({personalMemory?.federation?.known_peers.length})
                  </div>
                  {(personalMemory?.federation?.known_peers ?? []).map((peer) => (
                    <div
                      key={peer.node_id}
                      className="flex items-center justify-between rounded-[7px] bg-[var(--dcc-canvas)] px-2 py-1.5 text-[11px]"
                    >
                      <div className="min-w-0">
                        <span className="font-medium text-[var(--dcc-text)]">
                          {peer.node_label}
                        </span>
                        <span className="ml-1.5 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                          {peer.node_role} · {peer.os}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono-tabular text-[10px] text-[#22c55e]">
                        seq #{peer.last_seq}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 4: Unified Debug & Behavior Trace Logs (`trace.jsonl`) */}
        {agentProfileTab === 'logs' && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-[var(--dcc-text)]">
                全链路可追溯日志 ({traceLogs.length})
              </span>
              <div className="flex items-center gap-1">
                {traceLogFile && (
                  <button
                    type="button"
                    onClick={() => void openFileInRightPane(traceLogFile, 'trace.jsonl')}
                    title="在右侧内置容器中查看完整 trace.jsonl"
                    className="inline-flex h-[24px] items-center gap-1 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[10.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                  >
                    <ExternalLink size={11} />
                    <span>trace.jsonl</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void refreshTraceLogs(traceLogCategory, logQuery)}
                  title="刷新日志"
                  className="grid h-6 w-6 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  <RefreshCw size={12} />
                </button>
                <button
                  type="button"
                  onClick={() => void clearAllTraceLogs()}
                  title="清空日志"
                  className="grid h-6 w-6 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[#ef4444]"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-1">
              {['all', 'chat', 'memory', 'feed', 'plugin', 'mcp', 'proactive', 'file', 'media'].map(
                (cat) => {
                  const active = traceLogCategory === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => void refreshTraceLogs(cat, logQuery)}
                      className={`rounded-full border px-2 py-0.5 font-mono-tabular text-[10.5px] ${
                        active
                          ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                          : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                      }`}
                    >
                      {cat}
                    </button>
                  );
                },
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void refreshTraceLogs(traceLogCategory, logQuery);
              }}
              className="relative"
            >
              <Search
                size={12}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--dcc-muted)]"
              />
              <input
                value={logQuery}
                onChange={(e) => setLogQuery(e.target.value)}
                placeholder="过滤 action / session / 插件 / 记忆变更…"
                className="h-[28px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] pl-7 pr-2.5 text-[11.5px] text-[var(--dcc-text)]"
              />
            </form>

            {/* Background Active Runs (Diagnostic-only inside Logs tab — never clutters main chat) */}
            {activeLanes.length > 0 && (
              <div className="space-y-1.5 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-2.5 text-[11px]">
                <div className="flex items-center justify-between text-[10.5px] font-medium text-[var(--dcc-muted)]">
                  <span>后台活跃执行 ({activeLanes.length})</span>
                </div>
                {activeLanes.map((run) => (
                  <div
                    key={run.run_id}
                    className="flex items-center justify-between gap-2 rounded-[7px] bg-[var(--dcc-canvas)] px-2 py-1.5"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-text)]">
                        {run.source} · {run.lane_id}
                      </div>
                      <div className="truncate text-[10.5px] text-[var(--dcc-muted)]">
                        {run.prompt_preview || run.run_id}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void cancelLaneRun(run.run_id)}
                      className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] text-[var(--dcc-muted)] hover:bg-[#ef4444]/10 hover:text-[#ef4444]"
                    >
                      停止
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="max-h-[290px] space-y-1.5 overflow-y-auto pr-0.5">
              {traceLogs.length === 0 ? (
                <div className="rounded-[11px] border border-dashed border-[var(--dcc-divider)] py-8 text-center text-[11.5px] text-[var(--dcc-muted)]">
                  暂无匹配追溯记录
                </div>
              ) : (
                traceLogs.map((entry) => {
                  const expanded = expandedLogId === entry.id;
                  const timeStr = (() => {
                    const d = new Date(entry.ts);
                    return Number.isNaN(d.getTime())
                      ? entry.ts
                      : d.toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        });
                  })();
                  return (
                    <div
                      key={entry.id}
                      onClick={() => setExpandedLogId(expanded ? null : entry.id)}
                      className="cursor-pointer rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-2 text-[11.5px] transition-colors hover:border-[var(--dcc-border-strong)]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-mono-tabular font-medium text-[var(--dcc-text)]">
                          <span className="rounded bg-[var(--dcc-hover)] px-1.5 py-0.5 text-[10px] text-[var(--dcc-secondary)]">
                            {entry.category}
                          </span>
                          <span className="truncate">{entry.action}</span>
                        </span>
                        <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                          {timeStr}
                        </span>
                      </div>
                      <div className="mt-1 text-[11px] leading-[1.45] text-[var(--dcc-secondary)]">
                        {entry.summary}
                      </div>
                      {expanded && entry.data && (
                        <pre className="mt-1.5 overflow-x-auto rounded-[7px] bg-[var(--dcc-code-block)] p-2 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                          {JSON.stringify(entry.data, null, 2)}
                        </pre>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
