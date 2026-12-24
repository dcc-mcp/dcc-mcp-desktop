import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import {
  DCC_STUDIO_SEED,
  GENERAL_TEAM_SEED,
  type CueDomainId,
  type CueDomainSeedBundle,
} from '../adapters/presets';
import { defaultCueMeshClient } from '../sdk/client';
import {
  evaluatePanelToolCall,
  type PanelCapabilityDescriptor,
} from '../sdk/panelCapabilities';
import type {
  ArtifactReviewStatus,
  AutonomyMode,
  CueActionProposal,
  CueAgent,
  CueAgentTemplate,
  CueBackupSnapshot,
  CueMeshEndpointStatus,
  CueMessage,
  CueOutboxItem,
  CueProductArchetype,
  CueProviderHealth,
  CueScheduledBot,
  CueSession,
  CueSurfaceMode,
  CueTargetEntity,
  CueTeamRun,
  CueTeamWorkflow,
  CueWebhookTrigger,
  CueWorkItem,
  CueWorkspaceGrant,
  MemoryScope,
  OutboxPolicyConfig,
  ScopedMemoryNote,
  WakeQueueEvent,
  WorkItemStatus,
  WorkspaceGrantRole,
} from '../sdk/types';

async function resolveLocalCueMeshEndpoint(): Promise<CueMeshEndpointStatus> {
  const hasTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  if (hasTauri) {
    try {
      const local = await invoke<{ base_url: string; token_required: boolean } | null>(
        'cuemesh_discover',
      );
      if (local?.base_url) {
        return {
          status: 'offline',
          address: local.base_url,
          pid: null,
          mode: 'offline (preview)',
          token_required: local.token_required,
          source: 'tauri-endpoint',
        };
      }
    } catch {
      // Fall back to default loopback probe below
    }
  }
  return {
    status: 'offline',
    address: 'http://127.0.0.1:7474',
    pid: null,
    mode: 'offline (preview)',
    token_required: false,
    source: 'default-port',
  };
}

export type WorkspaceSection = 'briefing' | 'personal' | 'teams' | 'infrastructure';
export type TeamsSubTab = 'board' | 'pipelines' | 'schedules' | 'access';

const INITIAL_PROVIDERS: CueProviderHealth[] = [
  {
    id: 'claude-code',
    name: 'Claude Code Runtime (claude-cli)',
    command_or_endpoint: 'claude --output-format stream-json',
    installed: true,
    authenticated: true,
    last_probe_state: 'succeeded',
    last_probe_note: 'Authenticated · Models discovered (sonnet-4-6, opus-4-6)',
  },
  {
    id: 'codex-cli',
    name: 'OpenAI Codex App-Server',
    command_or_endpoint: 'codex app-server',
    installed: true,
    authenticated: true,
    last_probe_state: 'succeeded',
    last_probe_note: 'Ready · Worktree & sandbox isolation available',
  },
  {
    id: 'workbuddy-acp',
    name: 'WorkBuddy / Standard ACP',
    command_or_endpoint: 'codebuddy --acp',
    installed: true,
    authenticated: true,
    last_probe_state: 'idle',
    last_probe_note: 'Installed on PATH · Probe to verify token quota',
  },
];

const INITIAL_GRANTS: CueWorkspaceGrant[] = [
  {
    id: 'gr_lead_rev',
    label: 'Art Director iPad · Reviewer Pair',
    role: 'reviewer',
    kind: 'device',
    created_at: '2026-12-01',
    active: true,
  },
  {
    id: 'gr_auroraview_plg',
    label: 'AuroraView In-Host Bridge Token',
    role: 'operator',
    kind: 'plugin',
    created_at: '2026-12-02',
    active: true,
  },
];

const INITIAL_TRIGGERS: CueWebhookTrigger[] = [
  {
    id: 'trg_git_lfs',
    name: 'Git LFS / Asset Naming Guard',
    event_type_filter: 'asset.pushed',
    secret_env: 'CUEMESH_WEBHOOK_GIT_LFS',
    ingress_path: '/api/v1/work/ingress/trg_git_lfs',
    dispatch_bot_id: null,
    deliveries_count: 14,
  },
  {
    id: 'trg_renderfarm',
    name: 'Render Farm Sequence Complete',
    event_type_filter: 'job.completed',
    secret_env: 'CUEMESH_WEBHOOK_RFT',
    ingress_path: '/api/v1/work/ingress/trg_renderfarm',
    dispatch_bot_id: 'bot-nightly-lod',
    deliveries_count: 6,
  },
];

const INITIAL_BACKUPS: CueBackupSnapshot[] = [
  {
    id: 'bkp_20261203_1200',
    filename: 'workspace_20261203_1200.cuemesh.sqlite',
    created_at: '今日 12:00',
    size_label: '4.8 MB',
    includes_manifests: true,
  },
  {
    id: 'bkp_20261202_2300',
    filename: 'workspace_20261202_2300.cuemesh.sqlite',
    created_at: '昨日 23:00',
    size_label: '4.4 MB',
    includes_manifests: true,
  },
];

const INITIAL_WAKE_LOG: WakeQueueEvent[] = [
  {
    id: 'wk_01',
    timestamp: '16:14:09',
    source: 'watch_folder',
    target_agent_id: 'director-td',
    signal: '连续 3 次贴图文件落盘信号合并防抖为 1 次回访闹钟',
    disposition: 'coalesced',
  },
  {
    id: 'wk_02',
    timestamp: '16:08:41',
    source: 'approval_token',
    target_agent_id: 'rig-guardian',
    signal: '高风险写入触发 Supervised Write 钩子 -> 序列化现场并零成本休眠',
    disposition: 'queued_behind_lease',
  },
  {
    id: 'wk_03',
    timestamp: '16:02:15',
    source: 'webhook',
    target_agent_id: 'lookdev-baker',
    signal: 'HMAC-SHA256 签名触发器验签通过 -> 自动创建 Triage 分诊单',
    disposition: 'woke_run',
  },
];

const INITIAL_OUTBOX_POLICY: OutboxPolicyConfig = {
  quiet_hours_enabled: true,
  quiet_hours_range: '22:30 – 08:30 (Asia/Shanghai)',
  escalate_approvals_to_im: true,
  active_channels: [
    {
      id: 'feishu-collab',
      name: '飞书 · 项目实时协作机器人',
      transport: 'HTTP Callback (/api/v1/channels/feishu/events)',
      connected: true,
      bound_agent_id: 'director-td',
    },
    {
      id: 'wecom-qc',
      name: '企业微信 · 自动化质检通知群',
      transport: 'Bot Long-Connection WebSocket',
      connected: true,
      bound_agent_id: 'lookdev-baker',
    },
    {
      id: 'wechat-ilink',
      name: '个人微信 (iLink 本地配对桥)',
      transport: 'Local iLink Paired Bridge',
      connected: false,
      bound_agent_id: 'director-td',
    },
  ],
};

let idSeq = 1;
const nextId = (prefix: string): string =>
  `${prefix}_${Date.now().toString(36)}_${(idSeq++).toString(36)}`;

const workItemDispatchGen = new Map<string, number>();
const bumpWorkItemGen = (itemId: string): number => {
  const next = (workItemDispatchGen.get(itemId) ?? 0) + 1;
  workItemDispatchGen.set(itemId, next);
  return next;
};

const syncChannel =
  typeof window !== 'undefined' && 'BroadcastChannel' in window
    ? new BroadcastChannel('cuemesh-desktop-sync')
    : null;

const nowHHMM = () =>
  new Date().toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

const getBundle = (domainId: CueDomainId): CueDomainSeedBundle =>
  domainId === 'dcc-studio' ? DCC_STUDIO_SEED : GENERAL_TEAM_SEED;

export interface CueKitStoreState {
  // Product archetype & domain configuration
  archetype: CueProductArchetype;
  surfaceMode: CueSurfaceMode;
  domainId: CueDomainId;
  productTitle: string;
  productSubtitle: string;
  targetNoun: string;
  supportsViewportCapture: boolean;
  supportsGatewayInfra: boolean;
  sampleQuickPrompt: string;

  // Navigation
  activeSection: WorkspaceSection;
  teamsSubTab: TeamsSubTab;
  embeddedTargetId: string | null;

  // Backend status
  endpointStatus: CueMeshEndpointStatus;
  operationError: string | null;
  providers: CueProviderHealth[];
  backups: CueBackupSnapshot[];
  restoredNotice: string | null;

  // Core entities
  templates: CueAgentTemplate[];
  targets: CueTargetEntity[];
  agents: CueAgent[];
  selectedAgentId: string;
  sessions: CueSession[];
  activeSessionId: string;
  messagesBySession: Record<string, CueMessage[]>;
  proposalsById: Record<string, CueActionProposal>;
  outboxItems: CueOutboxItem[];
  selectedOutboxId: string | null;
  memoryNotes: ScopedMemoryNote[];
  workItems: CueWorkItem[];
  selectedWorkItemId: string | null;
  workGateWarning: string | null;
  workflows: CueTeamWorkflow[];
  teamRuns: CueTeamRun[];
  scheduledBots: CueScheduledBot[];
  grants: CueWorkspaceGrant[];
  triggers: CueWebhookTrigger[];
  wakeLog: WakeQueueEvent[];
  outboxPolicy: OutboxPolicyConfig;

  // Lifecycle & Mode Switchers
  bootstrap: () => Promise<void>;
  clearOperationError: () => void;
  setArchetype: (archetype: CueProductArchetype) => void;
  setSurfaceMode: (mode: CueSurfaceMode, targetId?: string | null) => void;
  switchDomain: (domainId: CueDomainId) => void;
  setActiveSection: (section: WorkspaceSection) => void;
  setTeamsSubTab: (tab: TeamsSubTab) => void;

  // Agent CRUD & Always-On Controls
  selectAgent: (agentId: string) => void;
  createAgentFromTemplate: (input: {
    templateId: string;
    name: string;
    avatar: string;
    description: string;
    instructions: string;
  }) => Promise<boolean>;
  updateAgent: (
    agentId: string,
    patch: Partial<
      Pick<
        CueAgent,
        | 'name'
        | 'avatar'
        | 'description'
        | 'instructions'
        | 'model'
        | 'effort'
        | 'fast_tier'
        | 'autonomy_mode'
      >
    >,
  ) => Promise<boolean>;
  wakeAgentNow: (agentId: string) => void;
  scheduleFollowup: (agentId: string, minutes: number, reason: string) => void;

  // Chat, Sessions, Import/Export & MCP Apps
  createNewSession: (agentId?: string) => void;
  selectSession: (sessionId: string) => void;
  archiveSession: (sessionId: string) => void;
  bindSessionTarget: (sessionId: string, targetId: string | null) => void;
  sendMessage: (
    content: string,
    opts?: { attachmentLabel?: string; attachInteractiveMcpApp?: boolean },
  ) => void;
  callMcpAppTool: (
    sessionId: string,
    appId: string,
    toolName: string,
    args: Record<string, unknown>,
    descriptor?: PanelCapabilityDescriptor,
  ) => Promise<unknown>;
  exportSessionTranscript: (sessionId: string) => string;
  importSessionTranscript: (agentId: string, title: string, rawText: string) => void;

  // Outbox & Deferred Proposals
  selectOutboxItem: (itemId: string | null) => void;
  toggleOutboxPin: (itemId: string) => void;
  archiveOutboxItem: (itemId: string) => void;
  retryOutboxDelivery: (itemId: string) => void;
  decideProposal: (
    proposalId: string,
    decision: 'approved' | 'rejected',
    fromSync?: boolean,
  ) => void;
  toggleQuietHours: () => void;

  // Scoped Memory
  addMemoryNote: (scope: MemoryScope, scopeTarget: string, title: string, content: string) => void;
  deleteMemoryNote: (noteId: string) => void;
  togglePinMemoryNote: (noteId: string) => void;

  // Teams, Work-Items, Artifacts, Workflows, Grants & Triggers
  selectWorkItem: (itemId: string | null) => void;
  createWorkItem: (input: {
    title: string;
    description: string;
    moduleTag: string;
    priority: 'urgent' | 'high' | 'normal';
    assigneeAgentId: string | null;
    boundTargetId: string | null;
    linkedSessionId?: string | null;
  }) => void;
  promoteSessionToWorkItem: (sessionId: string) => void;
  assignWorkItem: (itemId: string, agentId: string | null) => void;
  dispatchBotOnWorkItem: (itemId: string) => void;
  uploadArtifactVersion: (itemId: string, artifactName: string, specSummary: string) => void;
  reviewArtifact: (
    itemId: string,
    artifactId: string,
    version: number,
    decision: Exclude<ArtifactReviewStatus, 'pending'>,
    note?: string,
  ) => void;
  moveWorkItem: (itemId: string, nextStatus: WorkItemStatus) => void;
  clearWorkGateWarning: () => void;
  triggerWorkflowRun: (
    workflowId: string,
    targetId: string,
    inputValues: Record<string, string>,
  ) => void;
  cancelTeamRun: (runId: string) => void;
  toggleScheduledBot: (botId: string) => void;
  issueGrant: (label: string, role: WorkspaceGrantRole, kind: 'device' | 'plugin') => void;
  revokeGrant: (grantId: string) => void;
  createTrigger: (
    name: string,
    eventFilter: string,
    secretEnv: string,
    dispatchBotId: string | null,
  ) => void;

  // Providers & Backups
  probeProvider: (providerId: string) => void;
  createSnapshotBackup: () => Promise<void>;
  restoreSnapshotBackup: (backupId: string) => Promise<void>;
}

const initialSeed = DCC_STUDIO_SEED;

export const useCueKitStore = create<CueKitStoreState>((set, get) => {
  if (syncChannel) {
    syncChannel.onmessage = (event) => {
      const msg = event.data as {
        type?: string;
        proposalId?: string;
        decision?: 'approved' | 'rejected';
      };
      if (msg?.type === 'proposal-decision' && msg.proposalId && msg.decision) {
        get().decideProposal(msg.proposalId, msg.decision, true);
      }
    };
  }

  return {
    archetype: 'agent-team',
    surfaceMode: 'desktop',
    domainId: initialSeed.id,
    productTitle: initialSeed.productTitle,
    productSubtitle: initialSeed.productSubtitle,
    targetNoun: initialSeed.targetNoun,
    supportsViewportCapture: initialSeed.supportsViewportCapture,
    supportsGatewayInfra: initialSeed.supportsGatewayInfra,
    sampleQuickPrompt: initialSeed.sampleQuickPrompt,

    activeSection: 'briefing',
    teamsSubTab: 'board',
    embeddedTargetId: null,

    endpointStatus: {
      status: 'offline',
      address: 'http://127.0.0.1:7474',
      pid: null,
      mode: 'offline (preview)',
      token_required: false,
      source: 'default-port',
    },
    operationError: null,
    providers: INITIAL_PROVIDERS,
    backups: INITIAL_BACKUPS,
    restoredNotice: null,

    templates: initialSeed.templates,
    targets: initialSeed.targets,
    agents: initialSeed.agents,
    selectedAgentId: initialSeed.agents[0].id,
    sessions: initialSeed.sessions,
    activeSessionId: initialSeed.sessions[0].id,
    messagesBySession: initialSeed.messagesBySession,
    proposalsById: initialSeed.proposalsById,
    outboxItems: initialSeed.outboxItems,
    selectedOutboxId: initialSeed.outboxItems[0]?.id ?? null,
    memoryNotes: initialSeed.memoryNotes,
    workItems: initialSeed.workItems,
    selectedWorkItemId: initialSeed.workItems.find((w) => w.status === 'in_review')?.id ?? initialSeed.workItems[0]?.id ?? null,
    workGateWarning: null,
    workflows: initialSeed.workflows,
    teamRuns: initialSeed.teamRuns,
    scheduledBots: initialSeed.scheduledBots,
    grants: INITIAL_GRANTS,
    triggers: INITIAL_TRIGGERS,
    wakeLog: INITIAL_WAKE_LOG,
    outboxPolicy: INITIAL_OUTBOX_POLICY,

    bootstrap: async () => {
      try {
        const discovered = await resolveLocalCueMeshEndpoint();
        defaultCueMeshClient.setBaseUrl(discovered.address);
        const runtime = await defaultCueMeshClient.probeRuntime();
        if (runtime) {
          set({
            endpointStatus: {
              ...discovered,
              status: 'ok',
              mode: runtime.storage_mode || 'local-first',
            },
          });
        } else {
          set({
            endpointStatus: {
              ...discovered,
              status: 'offline',
              mode: 'offline (preview)',
            },
          });
        }
      } catch {
        set((state) => ({
          endpointStatus: {
            ...state.endpointStatus,
            status: 'offline',
            mode: 'offline (preview)',
          },
        }));
      }
    },

    clearOperationError: () => set({ operationError: null }),

    setArchetype: (archetype) => {
      set((state) => ({
        archetype,
        surfaceMode: archetype === 'chatbot' ? state.surfaceMode : 'desktop',
        activeSection:
          archetype === 'chatbot'
            ? 'personal'
            : archetype === 'personal-agent' && state.activeSection === 'teams'
              ? 'briefing'
              : state.activeSection,
      }));
    },

    setSurfaceMode: (surfaceMode, targetId) => {
      if (surfaceMode === 'embedded-dock') {
        const chosenTarget = targetId ?? get().targets[0]?.id ?? null;
        const matchingSession = get().sessions.find((s) => s.bound_target_id === chosenTarget);
        set({
          surfaceMode,
          embeddedTargetId: chosenTarget,
          activeSection: 'personal',
          ...(matchingSession
            ? {
                activeSessionId: matchingSession.id,
                selectedAgentId: matchingSession.agent_id,
              }
            : {}),
        });
      } else {
        set({ surfaceMode, embeddedTargetId: null });
      }
    },

    switchDomain: (domainId) => {
      workItemDispatchGen.clear();
      const bundle = getBundle(domainId);
      set({
        domainId: bundle.id,
        productTitle: bundle.productTitle,
        productSubtitle: bundle.productSubtitle,
        targetNoun: bundle.targetNoun,
        supportsViewportCapture: bundle.supportsViewportCapture,
        supportsGatewayInfra: bundle.supportsGatewayInfra,
        sampleQuickPrompt: bundle.sampleQuickPrompt,
        templates: bundle.templates,
        targets: bundle.targets,
        agents: bundle.agents,
        selectedAgentId: bundle.agents[0].id,
        sessions: bundle.sessions,
        activeSessionId: bundle.sessions[0].id,
        messagesBySession: bundle.messagesBySession,
        proposalsById: bundle.proposalsById,
        outboxItems: bundle.outboxItems,
        selectedOutboxId: bundle.outboxItems[0]?.id ?? null,
        memoryNotes: bundle.memoryNotes,
        workItems: bundle.workItems,
        selectedWorkItemId: bundle.workItems[0]?.id ?? null,
        workGateWarning: null,
        operationError: null,
        workflows: bundle.workflows,
        teamRuns: bundle.teamRuns,
        scheduledBots: bundle.scheduledBots,
        embeddedTargetId: null,
      });
    },

    setActiveSection: (activeSection) => set({ activeSection }),
    setTeamsSubTab: (teamsSubTab) => set({ teamsSubTab }),

    selectAgent: (agentId) => {
      const activeSessions = get().sessions.filter((s) => !s.archived && s.agent_id === agentId);
      if (activeSessions.length > 0) {
        set({ selectedAgentId: agentId, activeSessionId: activeSessions[0].id });
      } else {
        get().createNewSession(agentId);
      }
    },

    createAgentFromTemplate: async ({ templateId, name, avatar, description, instructions }) => {
      const tpl = get().templates.find((t) => t.id === templateId) ?? get().templates[0];
      if (!tpl || !name.trim()) return false;
      const trimmedName = name.trim();
      const resolvedAvatar = avatar || tpl.default_avatar;
      const resolvedDesc = description.trim() || tpl.description;
      const resolvedInstr =
        instructions.trim() || 'Follow workspace memory rules and defer destructive writes.';
      const initials = trimmedName
        .split(/\s+/)
        .map((p) => p[0])
        .join('')
        .slice(0, 2)
        .toUpperCase();

      const baseDefaults: CueAgent = {
        id: nextId('agent'),
        etag: `"rev-${idSeq}"`,
        name: trimmedName,
        role_badge: 'Custom Agent',
        avatar: resolvedAvatar,
        mark: initials || 'AG',
        runtime_type: tpl.runtime_type,
        provider: tpl.provider,
        model: tpl.default_model,
        effort: 'medium',
        fast_tier: false,
        available_models: [tpl.default_model, 'claude-sonnet-4-6', 'gpt-5.3-codex'],
        description: resolvedDesc,
        instructions: resolvedInstr,
        sleep_state: 'sleeping',
        autonomy_mode: 'supervised_write',
        bound_target_id: get().targets[0]?.id ?? null,
        next_wakeup_label: '休眠待命 · 0 tok/hr',
        followup_reason: null,
        channels: ['Desktop'],
        skills: [...tpl.default_skills],
        mcp_servers: ['cuemesh-broker'],
        tokens_today: 0,
        cost_usd_today: 0,
      };

      let newAgent = baseDefaults;
      let sessionId = nextId('ses');

      if (get().endpointStatus.status === 'ok') {
        try {
          const created = await defaultCueMeshClient.createAgentFromTemplate({
            template_id: tpl.id,
            name: trimmedName,
            avatar: resolvedAvatar,
            description: resolvedDesc,
            instructions: resolvedInstr,
          });
          newAgent = {
            ...baseDefaults,
            ...created,
            id: created.id,
            etag: created.etag || baseDefaults.etag,
          };
          const createdSession = await defaultCueMeshClient
            .createSession(newAgent.id)
            .catch(() => null);
          if (createdSession?.id) {
            sessionId = createdSession.id;
          }
        } catch (err) {
          set({
            operationError:
              err instanceof Error ? err.message : 'Failed to create agent on CueMesh runtime',
          });
          return false;
        }
      }

      const welcomeSession: CueSession = {
        id: sessionId,
        agent_id: newAgent.id,
        title: `${newAgent.name} · 初始会话`,
        updated_at: nowHHMM(),
        bound_target_id: newAgent.bound_target_id,
        event_cursor: 1,
      };

      set((state) => ({
        operationError: null,
        agents: [...state.agents, newAgent],
        selectedAgentId: newAgent.id,
        sessions: [welcomeSession, ...state.sessions],
        activeSessionId: welcomeSession.id,
        messagesBySession: {
          ...state.messagesBySession,
          [welcomeSession.id]: [
            {
              id: nextId('msg_init'),
              session_id: welcomeSession.id,
              role: 'system',
              author_name: 'CueMesh Profile Registry',
              content: `已基于模板「${tpl.name}」创建新角色 ${newAgent.name}，当前处于零消耗休眠态 (0 tok/hr)。`,
              created_at: nowHHMM(),
            },
          ],
        },
      }));
      return true;
    },

    updateAgent: async (agentId, patch) => {
      const current = get().agents.find((a) => a.id === agentId);
      if (!current) return false;

      const profilePatch: Partial<
        Pick<CueAgent, 'name' | 'avatar' | 'description' | 'instructions'>
      > = {};
      if (patch.name !== undefined) profilePatch.name = patch.name;
      if (patch.avatar !== undefined) profilePatch.avatar = patch.avatar;
      if (patch.description !== undefined) profilePatch.description = patch.description;
      if (patch.instructions !== undefined) profilePatch.instructions = patch.instructions;
      const hasProfilePatch = Object.keys(profilePatch).length > 0;

      if (get().endpointStatus.status === 'ok' && hasProfilePatch) {
        try {
          const updated = await defaultCueMeshClient.updateAgentProfile(
            agentId,
            current.etag,
            profilePatch,
          );
          set((state) => ({
            operationError: null,
            agents: state.agents.map((a) =>
              a.id === agentId ? { ...a, ...patch, ...updated, etag: updated.etag } : a,
            ),
          }));
          return true;
        } catch (err) {
          set({
            operationError:
              err instanceof Error ? err.message : 'Failed to update agent profile on CueMesh',
          });
          return false;
        }
      }

      const offlineNextEtag = hasProfilePatch ? `"rev-${idSeq++}"` : undefined;
      set((state) => ({
        agents: state.agents.map((a) =>
          a.id === agentId
            ? { ...a, ...patch, etag: offlineNextEtag ?? a.etag }
            : a,
        ),
      }));
      return true;
    },

    wakeAgentNow: (agentId) => {
      const ts = nowHHMM();
      set((state) => ({
        agents: state.agents.map((a) =>
          a.id === agentId
            ? { ...a, sleep_state: 'awake', next_wakeup_label: '手动唤醒执行增量巡检中…' }
            : a,
        ),
        wakeLog: [
          {
            id: nextId('wk'),
            timestamp: `${ts}:10`,
            source: 'timer',
            target_agent_id: agentId,
            signal: '手动唤醒单轮增量检查 -> 完成后立即释放进程恢复休眠',
            disposition: 'woke_run',
          },
          ...state.wakeLog,
        ],
      }));
      globalThis.setTimeout(() => {
        set((state) => ({
          agents: state.agents.map((a) =>
            a.id === agentId && a.sleep_state === 'awake'
              ? { ...a, sleep_state: 'sleeping', next_wakeup_label: '刚刚巡检完毕 · Sleeping (0 tok)' }
              : a,
          ),
        }));
      }, 1200);
    },

    scheduleFollowup: (agentId, minutes, reason) =>
      set((state) => ({
        agents: state.agents.map((a) =>
          a.id === agentId
            ? {
                ...a,
                next_wakeup_label: `⏱ ${minutes}m 后自唤醒: ${reason.slice(0, 14)}`,
                followup_reason: reason,
              }
            : a,
        ),
      })),

    createNewSession: (explicitAgentId) => {
      const agentId = explicitAgentId ?? get().selectedAgentId;
      const agent = get().agents.find((a) => a.id === agentId);
      const newSession: CueSession = {
        id: nextId('ses'),
        agent_id: agentId,
        title: '新对话线程',
        updated_at: nowHHMM(),
        bound_target_id: get().embeddedTargetId ?? agent?.bound_target_id ?? null,
        event_cursor: 1,
      };
      set((state) => ({
        selectedAgentId: agentId,
        sessions: [newSession, ...state.sessions],
        activeSessionId: newSession.id,
        messagesBySession: {
          ...state.messagesBySession,
          [newSession.id]: [],
        },
      }));
    },

    selectSession: (sessionId) => {
      const found = get().sessions.find((s) => s.id === sessionId);
      if (found) {
        set({ activeSessionId: sessionId, selectedAgentId: found.agent_id });
      }
    },

    archiveSession: (sessionId) =>
      set((state) => {
        const updated = state.sessions.map((s) =>
          s.id === sessionId ? { ...s, archived: true } : s,
        );
        const remaining = updated.filter((s) => !s.archived);
        return {
          sessions: updated,
          activeSessionId:
            state.activeSessionId === sessionId
              ? (remaining[0]?.id ?? state.activeSessionId)
              : state.activeSessionId,
        };
      }),

    bindSessionTarget: (sessionId, targetId) =>
      set((state) => ({
        sessions: state.sessions.map((s) =>
          s.id === sessionId ? { ...s, bound_target_id: targetId } : s,
        ),
      })),

    sendMessage: (content, opts = {}) => {
      const trimmed = content.trim();
      if (!trimmed) return;
      const state = get();
      const session = state.sessions.find((s) => s.id === state.activeSessionId);
      if (!session) return;
      const agent = state.agents.find((a) => a.id === session.agent_id);
      const target = state.targets.find(
        (t) => t.id === (state.embeddedTargetId ?? session.bound_target_id),
      );
      const ts = nowHHMM();

      const userMsg: CueMessage = {
        id: nextId('msg_u'),
        session_id: session.id,
        role: 'user',
        author_name: 'Operator',
        content: trimmed,
        created_at: ts,
        context_badge: target
          ? {
              kind: target.kind,
              app: target.app,
              target_id: target.id,
              display_id: target.display_id,
              resource:
                target.dirty_state === 'unsaved'
                  ? `${target.resource_name ?? 'untitled'} (unsaved)`
                  : (target.resource_name ?? 'active'),
              selection: target.selection,
            }
          : undefined,
        attachment_label: opts.attachmentLabel,
      };

      const isHighStakesWrite =
        state.archetype !== 'chatbot' &&
        agent?.autonomy_mode === 'supervised_write' &&
        /导出|覆盖|烘焙|修改|重构|清理|发布|迁移|上线|bake|export|fix|apply|freeze|migrate/i.test(
          trimmed,
        );

      const proposalId = isHighStakesWrite ? nextId('prp') : undefined;
      const replyId = nextId('msg_a');

      const proposal: CueActionProposal | undefined =
        proposalId && target
          ? {
              proposal_id: proposalId,
              message_id: replyId,
              session_id: session.id,
              agent_id: session.agent_id,
              title: `${target.display_id} · 受控变更批次`,
              summary: `针对「${trimmed.slice(0, 38)}」生成的可逆变更提案；确认前处于零成本休眠态 (0 tok/hr)。`,
              captured_target_id: target.id,
              captured_target_label: `${target.display_id} · ${target.pid_or_ref}`,
              captured_resource: target.resource_name ?? 'workspace',
              status: 'pending',
              risk_reason:
                '当前角色启用了 Supervised Write 策略，写入或外发操作自动转化为 Deferred 提案等待人工确认。',
              mcp_app_uri: `mcp://${target.app}/apps/interactive-diff`,
              mcp_app_html: Object.values(state.proposalsById)[0]?.mcp_app_html,
              before_spec: `Target: ${target.selection.join(', ') || target.display_id} (baseline)`,
              after_spec: `Target: ${target.selection.join(', ') || target.display_id} (verified patch)`,
              created_at: ts,
              operations: [
                {
                  id: nextId('op'),
                  tool: `${target.app}__apply_atomic_changeset`,
                  summary: `对 ${target.resource_name ?? target.display_id} 执行可回滚参数更新`,
                  reversible: true,
                  diff_preview: `+ apply scoped patch on ${target.selection.join(', ') || 'active target'}`,
                },
              ],
            }
          : undefined;

      const mcpWidget = opts.attachInteractiveMcpApp
        ? {
            app_id: nextId('app'),
            server_id: agent?.mcp_servers[0] ?? 'cuemesh-mcp',
            tool_name: 'inspect_live_telemetry',
            allowed_tools: ['inspect_live_telemetry'] as readonly string[],
            title: 'MCP Apps 实时参数探针 (Opaque Origin)',
            resource_uri: 'ui://mcp-inspector/telemetry-card.html',
            html_source:
              Object.values(state.proposalsById)[0]?.mcp_app_html ??
              '<html><body style="background:#111;color:#eee;font-family:monospace;padding:8px">MCP App Ready</body></html>',
          }
        : undefined;

      const assistantMsg: CueMessage = {
        id: replyId,
        session_id: session.id,
        role: 'assistant',
        author_name: agent?.name ?? 'Assistant',
        content: proposal
          ? `已校验 \`${target?.display_id}\` 上下文并对齐分层记忆约束。涉及受保护资源变更，我已序列化执行计划并进入 **Deferred (0 tok/hr)** 挂起态：`
          : `已完成单轮推理（模型：\`${agent?.model}\` · 档位：\`${agent?.effort}\`）${target ? `，目标上下文 \`${target.display_id}\` 指标正常` : ''}。${state.archetype === 'chatbot' ? '' : '当前会话已自动归入 **Sleeping (0 tok/hr)**。'}`,
        created_at: ts,
        tool_calls: target
          ? [
              {
                id: nextId('tc'),
                tool_name: 'context.resolved',
                target_label: `${target.display_id} (${target.pid_or_ref})`,
                duration_ms: 31,
                status: 'completed',
                command_preview: `CueMesh Context Check -> ${target.id}`,
                result_summary: `Healthy ${target.mode_badge.toUpperCase()} · ${target.resource_name}`,
              },
            ]
          : undefined,
        proposal_id: proposal?.proposal_id,
        mcp_app: mcpWidget,
      };

      const updatedTitle =
        (state.messagesBySession[session.id]?.length ?? 0) === 0
          ? trimmed.replace(/\s+/g, ' ').slice(0, 28)
          : session.title;

      set((prev) => ({
        sessions: prev.sessions.map((s) =>
          s.id === session.id ? { ...s, title: updatedTitle, updated_at: ts } : s,
        ),
        messagesBySession: {
          ...prev.messagesBySession,
          [session.id]: [...(prev.messagesBySession[session.id] ?? []), userMsg, assistantMsg],
        },
        proposalsById: proposal
          ? { ...prev.proposalsById, [proposal.proposal_id]: proposal }
          : prev.proposalsById,
        agents: prev.agents.map((a) =>
          a.id === session.agent_id
            ? {
                ...a,
                sleep_state: proposal ? 'deferred' : 'sleeping',
                tokens_today: a.tokens_today + 620,
              }
            : a,
        ),
        outboxItems: proposal
          ? [
              {
                id: `out_${proposal.proposal_id}`,
                etag: `"ob-${idSeq}"`,
                kind: 'approval',
                agent_id: session.agent_id,
                agent_name: agent?.name ?? session.agent_id,
                source: 'studio',
                title: `待放行：${proposal.title}`,
                preview: proposal.summary,
                updated_at: ts,
                activity_revision: Date.now() + idSeq,
                unread: true,
                pinned: true,
                archived: false,
                pending_decision: true,
                target: {
                  session_id: session.id,
                  proposal_id: proposal.proposal_id,
                  target_id: proposal.captured_target_id,
                  target_label: target?.display_id,
                },
              },
              ...prev.outboxItems,
            ]
          : prev.outboxItems,
      }));
    },

    callMcpAppTool: async (sessionId, appId, toolName, args, descriptor) => {
      const resolvedDescriptor =
        descriptor ??
        get()
          .messagesBySession[sessionId]?.find((m) => m.mcp_app?.app_id === appId)
          ?.mcp_app;
      const auth = evaluatePanelToolCall(resolvedDescriptor, toolName);
      if (!auth.allowed) {
        const reasonMsg = auth.message ?? `Tool "${toolName}" is not permitted.`;
        set({ operationError: reasonMsg });
        throw new Error(reasonMsg);
      }
      if (get().endpointStatus.status !== 'ok') {
        throw new Error('CueMesh runtime is offline');
      }
      return defaultCueMeshClient.callMcpAppTool(sessionId, appId, {
        name: toolName,
        arguments: args,
      });
    },

    exportSessionTranscript: (sessionId) => {
      const session = get().sessions.find((s) => s.id === sessionId);
      const msgs = get().messagesBySession[sessionId] ?? [];
      const safeTitle = (session?.title ?? '').replace(/[\r\n]+/g, ' ');
      const header = `# CueMesh Session Export\n# session_id: ${sessionId}\n# title: ${safeTitle}\n`;
      const body = msgs
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => `[${m.role.toUpperCase()}] (${m.created_at})\n${m.content}`)
        .join('\n\n');
      return `${header}\n${body}`;
    },

    importSessionTranscript: (agentId, title, rawText) => {
      const bodyWithoutHeader = rawText
        .replace(/^(?:#[^\n]*(?:\n|$))+\s*/, '')
        .trim();
      const hasRoleMarkers = /^\[(?:USER|ASSISTANT)\]/im.test(bodyWithoutHeader);
      const rawBlocks = hasRoleMarkers
        ? bodyWithoutHeader.split(/(?:\r?\n)+(?=\[(?:USER|ASSISTANT)\])/i)
        : bodyWithoutHeader.split(/\n{2,}/);
      const blocks = rawBlocks.map((b) => b.trim()).filter(Boolean);
      const sessionId = nextId('ses_imp');
      const ts = nowHHMM();
      const parsedMessages: CueMessage[] = blocks.map((block) => {
        const markerMatch = block.match(/^\[(USER|ASSISTANT)\](?:\s*\(([^)]+)\))?\s*\n?/i);
        const isAssistant = markerMatch
          ? markerMatch[1].toLowerCase() === 'assistant'
          : /^(?:assistant|ai):/i.test(block);
        const createdAt = markerMatch?.[2]?.trim() || ts;
        const cleaned = markerMatch
          ? block.slice(markerMatch[0].length).trim()
          : block.replace(/^(?:user|assistant|ai):\s*/i, '').trim();
        return {
          id: nextId('msg_imp'),
          session_id: sessionId,
          role: isAssistant ? 'assistant' : 'user',
          author_name: isAssistant ? 'Imported Assistant' : 'Imported User',
          content: cleaned,
          created_at: createdAt,
        };
      });

      const importedSession: CueSession = {
        id: sessionId,
        agent_id: agentId,
        title: title.trim() || `导入会话 ${sessionId.slice(-4)}`,
        updated_at: ts,
        bound_target_id: null,
        event_cursor: parsedMessages.length,
      };

      set((state) => ({
        selectedAgentId: agentId,
        sessions: [importedSession, ...state.sessions],
        activeSessionId: sessionId,
        messagesBySession: {
          ...state.messagesBySession,
          [sessionId]: parsedMessages,
        },
      }));
    },

    selectOutboxItem: (itemId) =>
      set((state) => ({
        selectedOutboxId: itemId,
        outboxItems: state.outboxItems.map((i) =>
          i.id === itemId ? { ...i, unread: false } : i,
        ),
      })),

    toggleOutboxPin: (itemId) =>
      set((state) => ({
        outboxItems: state.outboxItems.map((i) =>
          i.id === itemId ? { ...i, pinned: !i.pinned } : i,
        ),
      })),

    archiveOutboxItem: (itemId) =>
      set((state) => ({
        outboxItems: state.outboxItems.map((i) =>
          i.id === itemId ? { ...i, archived: true, unread: false } : i,
        ),
      })),

    retryOutboxDelivery: (itemId) =>
      set((state) => ({
        outboxItems: state.outboxItems.map((i) =>
          i.id === itemId
            ? {
                ...i,
                kind: 'run_outcome',
                unread: false,
                title: i.title.replace('投递延迟：', '已重推达：'),
                preview: 'Outbox 调度器重试成功 (200 OK)，外部通道回执已落库。',
              }
            : i,
        ),
      })),

    decideProposal: (proposalId, decision, fromSync = false) => {
      const proposal = get().proposalsById[proposalId];
      if (!proposal || proposal.status !== 'pending') return;

      if (!fromSync && syncChannel) {
        syncChannel.postMessage({ type: 'proposal-decision', proposalId, decision });
      }

      const ts = nowHHMM();
      const receiptMsg: CueMessage = {
        id: nextId('msg_rcpt'),
        session_id: proposal.session_id,
        role: 'system',
        author_name: 'CueMesh Deferred Permission Broker',
        content:
          decision === 'approved'
            ? `已放行提案 #${proposal.proposal_id} -> 唤醒角色在 ${proposal.captured_target_label} 上原子执行完 ${proposal.operations.length} 项操作，已释放锁并恢复 Sleeping (0 tok/hr)。`
            : `已驳回提案 #${proposal.proposal_id} -> 目标环境未发生任何变更，保持 Sleeping (0 tok/hr)。`,
        created_at: ts,
      };

      set((state) => {
        const stillHasPending = Object.values(state.proposalsById).some(
          (p) =>
            p.proposal_id !== proposalId &&
            p.agent_id === proposal.agent_id &&
            p.status === 'pending',
        );
        return {
          proposalsById: {
            ...state.proposalsById,
            [proposalId]: { ...proposal, status: decision },
          },
          messagesBySession: {
            ...state.messagesBySession,
            [proposal.session_id]: [
              ...(state.messagesBySession[proposal.session_id] ?? []),
              receiptMsg,
            ],
          },
          agents: state.agents.map((a) =>
            a.id === proposal.agent_id
              ? {
                  ...a,
                  sleep_state: stillHasPending ? 'deferred' : 'sleeping',
                  next_wakeup_label: stillHasPending
                    ? a.next_wakeup_label
                    : '休眠待命 · 0 tok/hr',
                }
              : a,
          ),
          targets: state.targets.map((t) =>
            t.id === proposal.captured_target_id
              ? {
                  ...t,
                  lease_owner: null,
                  dirty_state: decision === 'approved' ? 'clean' : t.dirty_state,
                }
              : t,
          ),
          outboxItems: state.outboxItems.map((i) =>
            i.target.proposal_id === proposalId
              ? {
                  ...i,
                  pending_decision: false,
                  unread: false,
                  title:
                    decision === 'approved'
                      ? `已放行执行：${proposal.title}`
                      : `已驳回提案：${proposal.title}`,
                }
              : i,
          ),
        };
      });
    },

    toggleQuietHours: () =>
      set((state) => ({
        outboxPolicy: {
          ...state.outboxPolicy,
          quiet_hours_enabled: !state.outboxPolicy.quiet_hours_enabled,
        },
      })),

    addMemoryNote: (scope, scopeTarget, title, content) => {
      if (!title.trim() || !content.trim()) return;
      const note: ScopedMemoryNote = {
        id: nextId('mem'),
        agent_id: get().selectedAgentId,
        scope,
        scope_target: scopeTarget.trim() || 'Workspace',
        title: title.trim(),
        content: content.trim(),
        updated_at: nowHHMM(),
        pinned: false,
      };
      set((state) => ({ memoryNotes: [note, ...state.memoryNotes] }));
    },

    deleteMemoryNote: (noteId) =>
      set((state) => ({ memoryNotes: state.memoryNotes.filter((n) => n.id !== noteId) })),

    togglePinMemoryNote: (noteId) =>
      set((state) => ({
        memoryNotes: state.memoryNotes.map((n) =>
          n.id === noteId ? { ...n, pinned: !n.pinned } : n,
        ),
      })),

    selectWorkItem: (selectedWorkItemId) =>
      set({ selectedWorkItemId, workGateWarning: null }),

    createWorkItem: ({
      title,
      description,
      moduleTag,
      priority,
      assigneeAgentId,
      boundTargetId,
      linkedSessionId = null,
    }) => {
      if (!title.trim()) return;
      const prefix = get().domainId === 'dcc-studio' ? 'AET' : 'OPS';
      const code = `${prefix}-${105 + get().workItems.length}`;
      const ts = nowHHMM();
      const item: CueWorkItem = {
        id: nextId('wi'),
        code,
        workspace_id: 'studio-main',
        module_tag: moduleTag.trim() || 'General',
        title: title.trim(),
        description: description.trim() || '新建协同任务单',
        status: assigneeAgentId ? 'ready' : 'triage',
        priority,
        revision: 1,
        assignee_agent_id: assigneeAgentId,
        bound_target_id: boundTargetId,
        lease_owner: null,
        linked_session_id: linkedSessionId,
        updated_at: ts,
        artifacts: [],
        events: [
          {
            seq: 1,
            actor: 'Operator',
            actor_kind: 'human',
            summary: `创建任务单并置入 ${assigneeAgentId ? 'ready' : 'triage'}`,
            timestamp: ts,
          },
        ],
      };
      set((state) => ({
        workItems: [item, ...state.workItems],
        selectedWorkItemId: item.id,
      }));
    },

    promoteSessionToWorkItem: (sessionId) => {
      const session = get().sessions.find((s) => s.id === sessionId);
      if (!session) return;
      get().createWorkItem({
        title: session.title,
        description: '从对话线程一键升级的团队协同任务，保留原上下文追踪链接。',
        moduleTag: 'Session Escalation',
        priority: 'high',
        assigneeAgentId: session.agent_id,
        boundTargetId: session.bound_target_id,
        linkedSessionId: session.id,
      });
      set({ activeSection: 'teams', teamsSubTab: 'board' });
    },

    assignWorkItem: (itemId, agentId) => {
      bumpWorkItemGen(itemId);
      set((state) => ({
        workItems: state.workItems.map((w) =>
          w.id === itemId
            ? {
                ...w,
                assignee_agent_id: agentId,
                revision: w.revision + 1,
                status: w.status === 'triage' && agentId ? 'ready' : w.status,
              }
            : w,
        ),
      }));
    },

    dispatchBotOnWorkItem: (itemId) => {
      const item = get().workItems.find((w) => w.id === itemId);
      if (!item) return;
      const gen = bumpWorkItemGen(itemId);
      const agentId = item.assignee_agent_id ?? get().agents[0]?.id ?? 'bot';
      const agent = get().agents.find((a) => a.id === agentId);
      const ts = nowHHMM();

      set((state) => ({
        workGateWarning: null,
        workItems: state.workItems.map((w) =>
          w.id === itemId
            ? {
                ...w,
                assignee_agent_id: agentId,
                status: 'in_progress',
                lease_owner: `lease:worker-01 (${agentId})`,
                revision: w.revision + 1,
                events: [
                  ...w.events,
                  {
                    seq: w.events.length + 1,
                    actor: agent?.name ?? agentId,
                    actor_kind: 'agent',
                    summary: '认领工单并锁定目标环境租约，开始自动执行…',
                    timestamp: ts,
                  },
                ],
              }
            : w,
        ),
      }));

      globalThis.setTimeout(() => {
        if (workItemDispatchGen.get(itemId) !== gen) return;
        const doneTs = nowHHMM();
        const ext = get().domainId === 'dcc-studio' ? 'glb' : 'json';
        const artName = `${item.code.toLowerCase()}_output.${ext}`;
        set((state) => ({
          workItems: state.workItems.map((w) => {
            if (w.id !== itemId || w.status !== 'in_progress') return w;
            return {
              ...w,
              status: 'in_review',
              lease_owner: null,
              revision: w.revision + 1,
              updated_at: doneTs,
              artifacts: [
                ...w.artifacts,
                {
                  id: nextId('art'),
                  name: artName,
                  producer_label: agent?.name ?? agentId,
                  versions: [
                    {
                      version: 1,
                      filename: `${item.code.toLowerCase()}_v1.${ext}`,
                      format: ext === 'glb' ? 'glTF 2.0 Binary' : 'Verified Report',
                      size_label: ext === 'glb' ? '12.4 MB' : '38 KB',
                      sha256: `${Math.random().toString(16).slice(2, 10)}...a91c`,
                      spec_summary:
                        ext === 'glb'
                          ? '16,200 Tris · 0% UV Overlap · Studio Spec Passed'
                          : 'All automated checks green · Ready for sign-off',
                      uploaded_at: doneTs,
                      uploaded_by: agentId,
                      review_status: 'pending',
                    },
                  ],
                },
              ],
              events: [
                ...w.events,
                {
                  seq: w.events.length + 1,
                  actor: agent?.name ?? agentId,
                  actor_kind: 'agent',
                  summary: `已完成执行并上传版本化产物 ${artName} (v1)，移交人工 In Review 门禁`,
                  timestamp: doneTs,
                },
              ],
            };
          }),
        }));
      }, 1100);
    },

    uploadArtifactVersion: (itemId, artifactName, specSummary) => {
      if (!artifactName.trim()) return;
      bumpWorkItemGen(itemId);
      const ts = nowHHMM();
      set((state) => ({
        workGateWarning: null,
        workItems: state.workItems.map((w) => {
          if (w.id !== itemId) return w;
          const existing = w.artifacts.find((a) => a.name === artifactName.trim());
          const nextVer = existing ? existing.versions.length + 1 : 1;
          const versionEntry = {
            version: nextVer,
            filename: `${artifactName.trim().replace(/\.[^.]+$/, '')}_v${nextVer}`,
            format: 'Binary Artifact',
            size_label: '9.6 MB',
            sha256: `${Math.random().toString(16).slice(2, 10)}...f04d`,
            spec_summary: specSummary.trim() || `v${nextVer} incremental revision`,
            uploaded_at: ts,
            uploaded_by: 'operator',
            review_status: 'pending' as const,
          };
          const artifacts = existing
            ? w.artifacts.map((a) =>
                a.id === existing.id
                  ? { ...a, versions: [...a.versions, versionEntry] }
                  : a,
              )
            : [
                ...w.artifacts,
                {
                  id: nextId('art'),
                  name: artifactName.trim(),
                  producer_label: 'Manual / Agent Upload',
                  versions: [versionEntry],
                },
              ];
          return {
            ...w,
            revision: w.revision + 1,
            status: w.status === 'done' ? 'in_review' : w.status,
            artifacts,
          };
        }),
      }));
    },

    reviewArtifact: (itemId, artifactId, version, decision, note) =>
      set((state) => ({
        workGateWarning: null,
        workItems: state.workItems.map((item) => {
          if (item.id !== itemId) return item;
          const reopenFromDone = decision === 'changes_requested' && item.status === 'done';
          return {
            ...item,
            status: reopenFromDone ? 'in_review' : item.status,
            revision: item.revision + 1,
            updated_at: nowHHMM(),
            artifacts: item.artifacts.map((art) =>
              art.id === artifactId
                ? {
                    ...art,
                    versions: art.versions.map((ver) =>
                      ver.version === version
                        ? { ...ver, review_status: decision, reviewer_note: note ?? ver.reviewer_note }
                        : ver,
                    ),
                  }
                : art,
            ),
            events: [
              ...item.events,
              {
                seq: item.events.length + 1,
                actor: 'Reviewer',
                actor_kind: 'human',
                summary: `产物 v${version} 审核结果: ${
                  decision === 'approved'
                    ? 'Approved'
                    : reopenFromDone
                      ? 'Changes Requested (reopened to in_review)'
                      : 'Changes Requested'
                }`,
                timestamp: nowHHMM(),
              },
            ],
          };
        }),
      })),

    moveWorkItem: (itemId, nextStatus) => {
      const item = get().workItems.find((w) => w.id === itemId);
      if (!item) return;

      if (nextStatus === 'done' && item.artifacts.length > 0) {
        const unapproved = item.artifacts.filter(
          (art) => art.versions[art.versions.length - 1]?.review_status !== 'approved',
        );
        if (unapproved.length > 0) {
          set({
            workGateWarning: `CueMesh HTTP 412 门禁拦截：产物 ${unapproved.map((a) => a.name).join(', ')} 的最新版本尚未 Approved，禁止归档至 Done。`,
          });
          return;
        }
      }

      bumpWorkItemGen(itemId);
      set((state) => ({
        workGateWarning: null,
        workItems: state.workItems.map((w) =>
          w.id === itemId
            ? {
                ...w,
                status: nextStatus,
                revision: w.revision + 1,
                lease_owner:
                  nextStatus === 'in_progress'
                    ? `worker:local-01 (${w.assignee_agent_id ?? 'agent'})`
                    : null,
                updated_at: nowHHMM(),
                events: [
                  ...w.events,
                  {
                    seq: w.events.length + 1,
                    actor: 'Operator',
                    actor_kind: 'human',
                    summary: `流转状态 ${w.status} -> ${nextStatus} (rev ${w.revision + 1})`,
                    timestamp: nowHHMM(),
                  },
                ],
              }
            : w,
        ),
      }));
    },

    clearWorkGateWarning: () => set({ workGateWarning: null }),

    triggerWorkflowRun: (workflowId, targetId, inputValues) => {
      const wf = get().workflows.find((w) => w.id === workflowId);
      const target = get().targets.find((t) => t.id === targetId);
      if (!wf) return;
      const runId = nextId('trun');
      const newRun: CueTeamRun = {
        id: runId,
        workflow_id: wf.id,
        workflow_name: wf.name,
        target_id: targetId,
        target_label: target?.display_id ?? targetId,
        status: 'running',
        started_at: `${nowHHMM()}:00`,
        lease_owner: `lease:${runId} (${target?.display_id ?? targetId})`,
        current_step_index: 0,
        input_values: inputValues,
        steps: wf.steps.map((s, idx) => ({
          ...s,
          status: idx === 0 ? 'running' : 'queued',
        })),
      };

      set((state) => ({ teamRuns: [newRun, ...state.teamRuns] }));

      wf.steps.forEach((_, stepIdx) => {
        globalThis.setTimeout(() => {
          set((state) => ({
            teamRuns: state.teamRuns.map((run) => {
              if (run.id !== runId || run.status === 'cancelled') return run;
              const isLast = stepIdx === wf.steps.length - 1;
              return {
                ...run,
                status: isLast ? 'completed' : 'running',
                lease_owner: isLast ? 'released (completed)' : run.lease_owner,
                current_step_index: stepIdx,
                steps: run.steps.map((st, idx) => {
                  if (idx <= stepIdx) {
                    return { ...st, status: 'completed', duration_ms: wf.steps[idx].duration_ms ?? 520 };
                  }
                  if (idx === stepIdx + 1) {
                    return { ...st, status: 'running' };
                  }
                  return st;
                }),
              };
            }),
          }));
        }, (stepIdx + 1) * 900);
      });
    },

    cancelTeamRun: (runId) =>
      set((state) => ({
        teamRuns: state.teamRuns.map((r) =>
          r.id === runId
            ? { ...r, status: 'cancelled', lease_owner: 'released (cancelled)' }
            : r,
        ),
      })),

    toggleScheduledBot: (botId) =>
      set((state) => ({
        scheduledBots: state.scheduledBots.map((b) =>
          b.id === botId ? { ...b, enabled: !b.enabled, revision: b.revision + 1 } : b,
        ),
      })),

    issueGrant: (label, role, kind) => {
      if (!label.trim()) return;
      const code = `CM-${Math.random().toString(36).slice(2, 6).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      const grant: CueWorkspaceGrant = {
        id: nextId('gr'),
        label: label.trim(),
        role,
        kind,
        one_time_code: code,
        created_at: nowHHMM(),
        active: true,
      };
      set((state) => ({ grants: [grant, ...state.grants] }));
    },

    revokeGrant: (grantId) =>
      set((state) => ({ grants: state.grants.filter((g) => g.id !== grantId) })),

    createTrigger: (name, eventFilter, secretEnv, dispatchBotId) => {
      if (!name.trim()) return;
      const id = nextId('trg');
      const trigger: CueWebhookTrigger = {
        id,
        name: name.trim(),
        event_type_filter: eventFilter.trim() || 'task.created',
        secret_env: secretEnv.trim() || 'CUEMESH_WEBHOOK_CUSTOM',
        ingress_path: `/api/v1/work/ingress/${id}`,
        dispatch_bot_id: dispatchBotId || null,
        deliveries_count: 0,
      };
      set((state) => ({ triggers: [trigger, ...state.triggers] }));
    },

    probeProvider: (providerId) => {
      set((state) => ({
        providers: state.providers.map((p) =>
          p.id === providerId
            ? { ...p, last_probe_state: 'probing', last_probe_note: 'Running durable probe operation (202)…' }
            : p,
        ),
      }));
      globalThis.setTimeout(() => {
        set((state) => ({
          providers: state.providers.map((p) =>
            p.id === providerId
              ? {
                  ...p,
                  last_probe_state: 'succeeded',
                  last_probe_note: `Probe OK at ${nowHHMM()} · Zero latency spikes`,
                }
              : p,
          ),
        }));
      }, 650);
    },

    createSnapshotBackup: async () => {
      if (get().endpointStatus.status === 'ok') {
        try {
          const created = await defaultCueMeshClient.createBackup();
          const sizeMb = (created.bytes / (1024 * 1024)).toFixed(1);
          const snapshot: CueBackupSnapshot = {
            id: created.id,
            filename: created.id.endsWith('.sqlite')
              ? created.id
              : `${created.id}.cuemesh.sqlite`,
            created_at: created.created_at,
            size_label: `${sizeMb} MB`,
            includes_manifests: true,
          };
          set((state) => ({
            operationError: null,
            backups: [snapshot, ...state.backups],
          }));
        } catch (err) {
          set({
            operationError:
              err instanceof Error ? err.message : 'Failed to create CueMesh backup snapshot',
          });
        }
        return;
      }
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const id = nextId('bkp');
      const snapshot: CueBackupSnapshot = {
        id,
        filename: `workspace_${stamp}_${id.slice(-4)}.cuemesh.sqlite`,
        created_at: `刚刚 (${nowHHMM()})`,
        size_label: '4.9 MB',
        includes_manifests: true,
      };
      set((state) => ({ operationError: null, backups: [snapshot, ...state.backups] }));
    },

    restoreSnapshotBackup: async (backupId) => {
      const snap = get().backups.find((b) => b.id === backupId);
      if (!snap) return;
      if (get().endpointStatus.status === 'ok') {
        try {
          const res = await defaultCueMeshClient.restoreBackup(backupId);
          set({
            operationError: null,
            restoredNotice: `已验证并恢复快照 ${snap.filename} (${res.restore_id}) 至 ${res.location}`,
          });
        } catch (err) {
          set({
            restoredNotice: null,
            operationError:
              err instanceof Error ? err.message : 'Failed to restore CueMesh backup snapshot',
          });
        }
        return;
      }
      set({
        operationError: null,
        restoredNotice: `预览演练：已模拟恢复快照 ${snap.filename} 至隔离目录 CUEMESH_HOME/backups/restores/res_${backupId.slice(-4)}`,
      });
    },
  };
});
