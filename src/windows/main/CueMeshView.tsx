import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { MessageNotSentError } from '@assistant-ui/react';
import { AgentWorkspace } from '@auroraview/agent-ui';
import { PlanStepsIcon } from '@auroraview/icons/ui';
import { Blocks, Bot, ChevronDown, Circle, Settings2, UsersRound, Waypoints } from 'lucide-react';
import { DockRightIcon } from '@auroraview/icons/ui/dock-right';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CueMeshReports from './cuemesh/Reports';
import { approvalKey, confirmApprovalReceipt, pendingDecision } from '../../lib/approvalDecision';
import { bindCommandReview, confirmReviewTarget, workspaceLink, type WorkspaceLink } from './remote/workspaceClient';
import type { ReviewRequest } from '../../lib/workspaceReceipts';
import AgentAvatar from './cuemesh/Avatar';
import { useTranslation } from 'react-i18next';
import { agentSkin, buddyName } from '../../lib/buddyIdentity';
import { readCompanionSkin } from '../../lib/companionPreferences';
import type { PersonaState } from '../../vendor/conversation/Persona';
import CueMeshSettings from './cuemesh/Settings';
import CueMeshInstances from './cuemesh/Instances';
import CueMeshBots from './cuemesh/Bots';
import { readReference, ReferencePicker, ReferencePreview } from './cuemesh/ReferenceImage';
import TeamWorkflows from './cuemesh/TeamWorkflows';
import StudioPanel from './cuemesh/StudioPanel';
import WorkspaceSidebar from './cuemesh/WorkspaceSidebar';
import AgentExtensions from './cuemesh/AgentExtensions';
import AgentOverview from './cuemesh/AgentOverview';
import type { AgentIntegrationsData, GatewayConnectionChannel } from './cuemesh/AgentIntegrations';
import SkillReview from './cuemesh/SkillReview';
import SubagentActivity from './cuemesh/SubagentActivity';
import StructuredApproval from './cuemesh/StructuredApproval.tsx';
import TurnSkillPicker, { MAX_TURN_SKILLS } from './cuemesh/TurnSkillPicker';
import { useTurnSkills } from './cuemesh/useTurnSkills';
import { DccSkillPicker } from './cuemesh/DccSkillPicker';
import { confirmDccSkill, liveSkillTargets, resolveDccChoice, sameTarget, type DccChoice } from './cuemesh/dccTurnSkills';
import { ForkRetries } from './cuemesh/forkRetries';
import CueMeshThread, { type PendingTurn } from './cuemesh/Thread';
import { sessionImageIds } from '../../lib/conversationMedia';
import { advanceReply, sessionMessages } from '../../lib/chatTranscript';
import { applyApprovalEvents } from './cuemesh/approvalEvents';
import i18n from '../../i18n';
import { createApprovalToolContext } from '../../lib/approvalDescription';
import { uncertainAssignmentOutcome } from './cuemesh/assignmentOutcome';
import { watchRun } from './cuemesh/watchRun';
import { eventPageLimit, isEventCursorError } from './cuemesh/eventCursor';
import { activeSessionRuns, projectSubagentRun, stopDisplayedSubagent, type RecoveredRun } from './cuemesh/recoverRun';
import HandoffControls from './cuemesh/HandoffControls';
import { prepareSessionReplayPage, type ReplayState } from './cuemesh/sessionReplay';
import type { StructuredApprovalDecision } from './cuemesh/structuredApproval.ts';
import { createSpecialistDraft, delegateDraft, hasRuntimeProvider, isRemoteRuntimeProvider, isWorkBuddyLocalRuntime, preferredChatAgent, readAgentProposal, readHandoff, readSkillDraft, skillGenerationDraft, supportsCueMeshConversation, supportsRunOptionsCatalog, supportsRuntimeProviderFeature, supportsSessionOptionCategory, supportsSessionOptions, type AgentProposal, type ChatDraft, type CueMeshRequest, type SkillDraft } from './cuemesh/chatRequests';
import { dccAssignmentConfirmationKey, dccSourceMatchesInventory, errorMessage, field, forkSession, mapDccInventory, mergeSubagentChildren, primary, read, readDccAssignmentSource, resolveRuntimeProvider, subagentAssignmentErrorMessage, subagentAssignmentKey, supportsDccReadAssignment, unsupportedSessionFork, unsupportedSubagentAssignment, type AcpOption, type Agent, type AgentResourceList, type AgentRuntime, type AgentSkill, type Connection, type DccAssignmentSource, type DccInstance, type Message, type MessageHistory, type Run, type RunApproval, type RunOptions, type RunOptionsCatalog, type Session, type SessionEventPage, type SubagentAssignmentOptions, type SubagentAssignmentResult, type SubagentRecipient, type SubagentState } from './cuemesh/client';
import { loadInstances, loadMainAgent, localDefaultAddress, localInstanceId, storeInstances, storeMainAgent, type RemoteInstance } from './cuemesh/instanceProfiles';
import { boundedAcpPermission, boundedWorkBuddyMode, connectionPolicyReader, isLocalWorkBuddy, policyProviderForRuntime } from './cuemesh/client';
import {
  nativePolicyIssue, resolveBoundSessionPolicy, scopedExecutionSandbox, SessionPolicyError, type SessionPolicy, type SessionPolicyReader,
} from '../../api/sessionPolicy';
import {
  flattenPermissionOptionValues, resolvePermissionModeNegotiation, selectNativePermissionMode, type PermissionAcpOption,
} from './cuemesh/permissionModes';
import { permissionModeSyncBlocksDispatch, syncPermissionMode } from './cuemesh/permissionModeSync';
import { loadWorkbenchPermissionMode, subscribeWorkbenchPermissionMode, WORKBENCH_PERMISSION_MODE_EVENT, type ComposerPermissionMode } from '../../stores/workbenchPermissionMode';
import {
  QUICK_PANEL_SNAPSHOT_EVENT,
  QUICK_PANEL_SNAPSHOT_REQUEST_EVENT,
  parseCueMeshOpenLocation,
  type CueMeshOpenLocation,
  type QuickPanelAgentState,
  type QuickPanelRecentSession,
  type QuickPanelSessionState,
  type QuickPanelSnapshotV1,
} from '../tray/quickPanelContract';
import './cuemesh/workbench.css';
import '../../vendor/conversation/conversation.css';
import '../../vendor/conversation/transcript.css';
import '../../vendor/conversation/dialog.css';

type Tab = 'chat' | 'overview' | 'reports' | 'settings' | 'team' | 'skill-review';
const settingsSections = [
  ['instances', 'CueMesh 网关'], ['agents', 'Agent 配置'], ['extensions', '技能与插件'], ['connectors', '连接器'],
  ['bots', 'Bot 自动化'], ['appearance', '外观'],
] as const;
type SettingsSection = typeof settingsSections[number][0];
const effortNames: Record<string, string> = { low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' };
const tierNames: Record<string, string> = { standard: '标准', fast: '快速' };
const instanceNames = { gui: 'GUI', standalone: 'Standalone' };
const emptyCatalog: RunOptionsCatalog = { models: [], efforts: [], tiers: [] };

interface LocalEndpoint { base_url: string; token_required: boolean; managed_preview?: boolean }
type ComposerDraft = ChatDraft & { review?: ReviewRequest };
interface UncertainSend {
  key: string;
  scope: string;
  sessionId: string;
  agentId: string;
  draft: ComposerDraft;
  hadReference: boolean;
  dccSkill?: DccChoice;
}

interface SendFlight {
  key: string;
  connection: Connection;
  instanceId?: string;
  agentId: string;
  sessionId: string;
}

interface PolicyObservation {
  reader: SessionPolicyReader;
  sessionId: string;
  agentId: string;
  policy: SessionPolicy | null;
  status: SessionPolicy['sync_state'] | SessionPolicyError['code'];
}

function observedMode(policy?: SessionPolicy | null) {
  if (!policy || policy.revoked || nativePolicyIssue(policy)) return;
  const scoped = scopedExecutionSandbox(policy);
  if (scoped) return scoped === 'read-only' ? 'plan' : 'scoped';
  const values = policy.sync_state === 'effective' ? policy.effective : policy.configured;
  if (policy.provider === 'codex-app-server') {
    if (values?.approval_policy !== 'on-request') return;
    if (values.sandbox === 'workspace-write') return 'approval';
  }
  switch (values?.sandbox ?? values?.permission_mode) {
    case 'read-only': case 'plan': return 'plan';
    case 'default': return 'approval';
    case 'workspace-write': case 'acceptEdits': case 'accept-edits': return 'workspace-write';
    case 'auto': return 'native-auto';
    case 'dontAsk': return 'preapproved';
  }
}

interface QueuedDraft {
  key: string;
  cueMeshId: string;
  baseUrl?: string;
  agentId?: string;
  sessionId?: string;
  connectionScope?: string;
  draft: ComposerDraft;
  hadReference?: boolean;
  dccSkill?: DccChoice;
}

interface DraftRestoreWarning {
  key: string;
  cueMeshId: string;
  baseUrl?: string;
  agentId?: string;
  sessionId?: string;
  connectionScope?: string;
}

interface AuthScopeState {
  revisions: Map<string, number>;
  nextRevision: number;
}

interface HandoffAssignment {
  scope: string;
  connection: Connection;
  sessionId: string;
  messageId: string;
  recipient: SubagentRecipient;
  sourceRunId?: string;
  dccSource?: DccAssignmentSource;
  confirmationKey?: string;
  options?: SubagentAssignmentOptions;
}

interface HandoffOperation extends HandoffAssignment {
  id: number;
  key?: string;
}

interface UncertainHandoff extends HandoffAssignment {
  key: string;
}

interface AcpOptionMutation {
  id: number;
  connection: Connection;
  agentId: string;
  sessionId: string;
  epoch: number;
}

const staleConversation = Symbol('stale-conversation');

function quickPanelSessionState(runs: readonly Run[], waiting = false, failed = false): QuickPanelSessionState {
  if (failed) return 'error';
  if (waiting || runs.some(({ status }) => ['waiting', 'awaiting_approval', 'pending_approval'].includes(status))) {
    return 'waiting';
  }
  if (runs.some(({ status }) => ['queued', 'running', 'retry_wait', 'cancel_requested'].includes(status))) {
    return 'running';
  }
  if (runs.some(({ status }) => status === 'completed')) return 'completed';
  if (runs.some(({ status }) => ['failed', 'error', 'cancelled'].includes(status))) return 'error';
  return 'idle';
}

function quickPanelAgentState(sessions: readonly QuickPanelRecentSession[], runStatusError: boolean): QuickPanelAgentState {
  if (runStatusError) return 'error';
  if (sessions.some(({ state }) => state === 'waiting')) return 'waiting';
  if (sessions.some(({ state }) => state === 'running')) return 'running';
  return 'idle';
}

type QuickPanelSnapshotData = Omit<QuickPanelSnapshotV1, 'revision' | 'published_at'>;
const emptySubagentSessionIds = new Set<string>();

function matchesSendConversation(flight: SendFlight, connection: Connection | null,
  instanceId: string | undefined, agentId: string, sessionId: string) {
  return flight.connection === connection && flight.instanceId === instanceId
    && flight.agentId === agentId && flight.sessionId === sessionId;
}

function matchesAcpOptionMutation(mutation: AcpOptionMutation, connection: Connection | null,
  agentId: string, sessionId: string) {
  return mutation.connection === connection && mutation.agentId === agentId && mutation.sessionId === sessionId;
}

const singleReviewNotice = '请先处理当前命令草稿，每次只能审查一条命令。';

const quotedString = /"(?:[^"\\\r\n]|\\.)*"/.source;
const reviewFields = new RegExp('[{}]|(' + quotedString + ')\\s*:\\s*(' + quotedString + ')?', 'g');

function reviewString(token?: string): string | undefined {
  if (!token) return;
  try {
    return JSON.parse(token);
  } catch {
    // An ordinary note may contain non-JSON quoted text.
    return;
  }
}

function hasExtraCommandReview(text: string) {
  // Recognize fields within one object, even across lines. Never treat pasted JSON as authority.
  const scopes = [new Set<string>()];
  for (const [token, rawKey, rawValue] of text.matchAll(reviewFields)) {
    if (token === '{') scopes.push(new Set());
    else if (token === '}') {
      if (scopes.length > 1) scopes.pop();
    } else {
      const key = reviewString(rawKey);
      if (key === 'action') {
        const action = reviewString(rawValue);
        if (action !== 'diagnose' && action !== 'retry') continue;
      } else if (key !== 'command_id' && key !== 'run_id' && key !== 'session_id') continue;
      const fields = scopes[scopes.length - 1];
      fields.add(key);
      if (fields.size === 4) return true;
    }
  }
  return false;
}

function commandReviewForSend(content: string, staged?: ReviewRequest) {
  if (!staged?.origin) return;
  const identity = JSON.stringify(staged.origin);
  const intent = staged.prompt?.split('\n')[0];
  const included = content.includes(identity);
  // The transport has one command_review slot. Never infer another binding from pasted text.
  const extra = hasExtraCommandReview(content.replace(identity, ''));
  if (extra || (!included && intent && content.includes(intent))) {
    throw new Error('请只保留原命令的审查信息，或从工作区重新选择命令。');
  }
  return included ? staged : undefined;
}

function queuedDraftScore(draft: QueuedDraft) {
  return (draft.baseUrl ? 1 : 0) + (draft.agentId ? 2 : 0) + (draft.sessionId ? 4 : 0)
    + (draft.connectionScope ? 8 : 0);
}

function authConnectionScope(contexts: Map<string, AuthScopeState>, instanceId: string, connection: Connection) {
  const contextKey = `${instanceId}\n${connection.baseUrl}`;
  let context = contexts.get(contextKey);
  if (!context) {
    context = { revisions: new Map(), nextRevision: 0 };
    contexts.set(contextKey, context);
  }
  let revision = context.revisions.get(connection.token);
  if (revision === undefined) {
    revision = ++context.nextRevision;
    context.revisions.set(connection.token, revision);
  }
  return `${instanceId}\u0000${connection.baseUrl}\u0000${revision}`;
}

function mainAgentPreferenceKey(id: string, baseUrl: string, managedPreview?: boolean) {
  return id === localInstanceId && managedPreview ? 'local:desktop-preview' : `${id}:${baseUrl}`;
}

function assignmentOptions(options?: SubagentAssignmentOptions): SubagentAssignmentOptions | undefined {
  const model = options?.model?.trim();
  const effort = options?.effort?.trim();
  return model || effort ? { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } : undefined;
}

function copyRecipient(recipient: SubagentRecipient): SubagentRecipient {
  return { ...recipient, skill_ids: [...recipient.skill_ids] };
}

function copyDccSource(source?: DccAssignmentSource): DccAssignmentSource | undefined {
  return source ? { ...source } : undefined;
}

function sameDccSource(left: DccAssignmentSource | null | undefined, right?: DccAssignmentSource) {
  return !!left && !!right && left.run_id === right.run_id && left.app === right.app
    && left.instance_id === right.instance_id && left.gateway_id === right.gateway_id;
}

export interface CueMeshModelControlState {
  status: 'loading' | 'ready' | 'unavailable' | 'error';
  agentName?: string;
  models: Array<{ value: string; label: string; provider?: string }>;
  value: string;
  disabled: boolean;
  detail?: string;
  error?: string;
  onSelect: (value: string) => Promise<void>;
  onRetry?: () => void;
}

export default function CueMeshView({ onManageLocal, onDesktopNavigate, visible, modelControlsActive = false, chatRequest,
  quickPanelLocation, onQuickPanelLocationHandled, onModelStateChange, onWorkspaceChange }: {
  onWorkspaceChange?: (link?: WorkspaceLink) => void;
  onManageLocal: (section: 'agents' | 'connectors') => void;
  onDesktopNavigate?: (route: 'dcc' | 'plugins' | 'artifacts' | 'daemon') => void;
  visible: boolean;
  modelControlsActive?: boolean;
  chatRequest?: CueMeshRequest;
  quickPanelLocation?: { id: number; location: CueMeshOpenLocation };
  onQuickPanelLocationHandled?: (id: number) => void;
  onModelStateChange?: (state: CueMeshModelControlState) => void;
}) {
  const { t } = useTranslation();
  const [remoteInstances, setRemoteInstances] = useState(loadInstances);
  const [activeInstance, setActiveInstance] = useState<Pick<RemoteInstance, 'id' | 'name'>>();
  const [connectingId, setConnectingId] = useState<string>();
  const [localEndpoint, setLocalEndpoint] = useState<LocalEndpoint>();
  const [connection, setConnection] = useState<Connection | null>(null);
  const [connectionScopeKey, setConnectionScopeKey] = useState('');
  const [quickPanelContext, setQuickPanelContext] = useState<{ id: string; name: string }>();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [runtimes, setRuntimes] = useState<AgentRuntime[]>([]);
  const [templateIds, setTemplateIds] = useState<string[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [agentId, setAgentId] = useState('');
  const [preferredAgentId, setPreferredAgentId] = useState<string | null>(null);
  const [queuedDrafts, setQueuedDrafts] = useState<QueuedDraft[]>([]);
  const [draftRestoreWarnings, setDraftRestoreWarnings] = useState<DraftRestoreWarning[]>([]);
  const [uncertainSends, setUncertainSends] = useState<UncertainSend[]>([]);
  const [agentProposal, setAgentProposal] = useState<{ scope: string; profile: AgentProposal }>();
  const [skillReview, setSkillReview] = useState<SkillDraft>();
  const [configurationAgentId, setConfigurationAgentId] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [conversationRevision, setConversationRevision] = useState(0);
  const [messages, setMessages] = useState<Message[]>([]);
  const [pending, setPending] = useState<PendingTurn>();
  const [activity, setActivity] = useState<PersonaState>('idle');
  const selectedSkin = useMemo(readCompanionSkin, []);
  const [activeRun, setActiveRun] = useState<string>();
  const [reconnectingRun, setReconnectingRun] = useState(false);
  const [runApproval, setRunApproval] = useState<RunApproval>();
  const activeApproval = useRef('');
  const activeApprovalKey = runApproval ? approvalKey({ ...runApproval, session_id: sessionId }) : '';
  activeApproval.current = activeApprovalKey;
  const [approvalPending, setApprovalPending] = useState(false);
  useEffect(() => setApprovalPending(false), [activeApprovalKey]);
  const [runningAgents, setRunningAgents] = useState<string[]>([]);
  const [liveRuns, setLiveRuns] = useState<Run[]>([]);
  const [runsLoaded, setRunsLoaded] = useState(false);
  const [runStatusError, setRunStatusError] = useState(false);
  const [replayCursorError, setReplayCursorError] = useState<{ connection: Connection; sessionId: string }>();
  const [recoveredRun, setRecoveredRun] = useState<RecoveredRun>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [studioRunning, setStudioRunning] = useState(false);
  const [tab, setTab] = useState<Tab>('chat');
  const [overviewSkills, setOverviewSkills] = useState<{ connection: Connection; agentId: string;
    status: 'loading' | 'ready' | 'error'; data?: AgentResourceList<AgentSkill>; error?: string }>();
  const [overviewIntegrations, setOverviewIntegrations] = useState<{ connection: Connection; data: AgentIntegrationsData }>();
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('instances');
  const [openedTeamRun, setOpenedTeamRun] = useState<{ scope: string; id: string }>();
  const [panel, setPanel] = useState<'history' | 'conversation' | 'preview'>('conversation');
  const [inspector, setInspector] = useState(false);
  const [subagentRailOpen, setSubagentRailOpen] = useState(false);
  const [approvalSlot, setApprovalSlot] = useState<HTMLDivElement | null>(null);
  const [query, setQuery] = useState('');
  const [catalog, setCatalog] = useState(emptyCatalog);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState('');
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [options, setOptions] = useState<RunOptions>({});
  const [forkState, setForkState] = useState<{ scope: string; availability: 'unknown' | 'available' | 'unavailable'; pending: boolean }>();
  const forkRetries = useRef(new ForkRetries());
  const forkInFlight = useRef(false);
  const [acpOptions, setAcpOptions] = useState<AcpOption[]>([]);
  const [permissionMode, setPermissionMode] = useState<ComposerPermissionMode>(loadWorkbenchPermissionMode);
  const [permissionNotice, setPermissionNotice] = useState<string | null>(null);
  const [acpOptionsLoading, setAcpOptionsLoading] = useState(false);
  const [acpOptionsSlow, setAcpOptionsSlow] = useState(false);
  const [acpOptionsStale, setAcpOptionsStale] = useState(false);
  const [acpOptionsLoaded, setAcpOptionsLoaded] = useState(false);
  const [acpOptionsRevision, setAcpOptionsRevision] = useState(0);
  const [acpMutationRevision, setAcpMutationRevision] = useState(0);
  const [instances, setInstances] = useState<DccInstance[]>([]);
  const [instancesLoaded, setInstancesLoaded] = useState(false);
  const [instanceId, setInstanceId] = useState<string>();
  const [selectedDccSkill, setSelectedDccSkill] = useState<DccChoice>();
  const restoredDraftKey = useRef<string | undefined>(undefined);
  useEffect(() => { setSelectedDccSkill(undefined); }, [connection, agentId]);
  const [externalDccSelection, setExternalDccSelection] = useState<string>();
  const [referenceFile, setReferenceFile] = useState<File>();
  const [subagentSnapshot, setSubagentSnapshot] = useState<{ connection: Connection; sessionId: string; data?: SubagentState; error?: string }>();
  const [parentSubagents, setParentSubagents] = useState<{ connection: Connection; mainAgentId: string; sessionId: string; data: SubagentState }>();
  const [subagentResults, setSubagentResults] = useState<{ connection: Connection; sessionId: string; children: ReadonlySet<string> }>();
  const [knownSubagentSessions, setKnownSubagentSessions] = useState<{
    connection: Connection; mainAgentId?: string; ids: ReadonlySet<string>;
  }>();
  const [subagentRevision, setSubagentRevision] = useState(0);
  const [handoffOperations, setHandoffOperations] = useState<HandoffOperation[]>([]);
  const [uncertainHandoffs, setUncertainHandoffs] = useState<UncertainHandoff[]>([]);
  const [confirmedDccHandoffKey, setConfirmedDccHandoffKey] = useState<string | null>(null);
  const [sendFlights, setSendFlights] = useState<SendFlight[]>([]);
  const sendFlightsRef = useRef<SendFlight[]>([]);
  const acpMutations = useRef(new Map<number, AcpOptionMutation>());
  const acpRefreshDeferred = useRef(new Set<number>());
  const nextAcpMutationId = useRef(0);
  const runMonitor = useRef<AbortController | null>(null);
  const cancellingRun = useRef<string | undefined>(undefined);
  const stoppingChildren = useRef(new Set<string>());
  const runControllers = useRef(new Set<AbortController>());
  const retainedRuns = useRef(new Map<string, Run[]>());
  const conversationEpoch = useRef(0);
  const liveApprovalGeneration = useRef(0);
  const appliedChatRequest = useRef<CueMeshRequest | undefined>(undefined);
  const reviewDraft = useRef<ReviewRequest | undefined>(undefined);
  // Send flights end at acceptance. A review stays owned until its monitor settles.
  const submittingReviews = useRef(new Set<ReviewRequest>());
  const viewVisible = useRef(visible);
  viewVisible.current = visible;
  const connectionAttempt = useRef(0);
  const currentConnection = useRef<Connection | null>(null);
  const currentScopeKey = useRef('');
  const quickPanelContextRef = useRef<{ id: string; name: string } | undefined>(undefined);
  const quickPanelRevision = useRef(Date.now());
  const quickPanelSnapshot = useRef<QuickPanelSnapshotV1 | null>(null);
  const appliedQuickPanelLocation = useRef<number | undefined>(undefined);
  const authScopes = useRef(new Map<string, AuthScopeState>());
  const referenceFileRef = useRef<File | undefined>(undefined);
  const tokens = useRef(new Map<string, string>());
  const indexRevision = useRef(0);
  const runIndexRevision = useRef(0);
  const handoffOperationsRef = useRef(new Map<number, HandoffOperation>());
  const uncertainHandoffsRef = useRef<UncertainHandoff[]>([]);
  const nextHandoffOperationId = useRef(0);
  const messagesRef = useRef<Message[]>(messages);
  const runtimesRef = useRef<AgentRuntime[]>(runtimes);
  const instancesRef = useRef<DccInstance[]>(instances);
  const confirmedDccHandoffKeyRef = useRef<string | null>(confirmedDccHandoffKey);
  const activeOperations = useRef(0);

  messagesRef.current = messages;
  runtimesRef.current = runtimes;
  instancesRef.current = instances;
  confirmedDccHandoffKeyRef.current = confirmedDccHandoffKey;
  quickPanelContextRef.current = quickPanelContext;

  useEffect(() => () => { for (const controller of runControllers.current) controller.abort(); }, []);

  const agent = agents.find((item) => item.id === agentId);
  const agentRuntime = runtimes.find((item) => item.agent_id === agentId);
  const runtime = agentRuntime?.entrypoints.acp;
  const provider = resolveRuntimeProvider(agentRuntime);
  const providerManaged = hasRuntimeProvider(agentRuntime);
  const providerChatReady = supportsCueMeshConversation(agent, agentRuntime);
  const remoteProvider = isRemoteRuntimeProvider(agentRuntime);
  const workbuddyLocalAgentIds = useMemo(() => new Set(runtimes
    .filter((item) => !hasRuntimeProvider(item) && isWorkBuddyLocalRuntime(item.entrypoints.acp))
    .map(({ agent_id }) => agent_id)), [runtimes]);
  const workbuddyLocal = !providerManaged && isWorkBuddyLocalRuntime(runtime);
  const subagentCapabilities = runtimes.find((item) => item.agent_id === agentId)?.subagents;
  const subagentParentEnabled = providerManaged
    ? supportsRuntimeProviderFeature(agentRuntime, 'subagent_parent')
    : subagentCapabilities?.parent === true;
  const subagentTargetEnabled = providerManaged
    ? supportsRuntimeProviderFeature(agentRuntime, 'subagent_target')
    : subagentCapabilities?.target === true;
  const subagentEnabled = subagentParentEnabled || subagentTargetEnabled;
  const subagentSnapshotCurrent = subagentSnapshot?.connection === connection && subagentSnapshot.sessionId === sessionId ? subagentSnapshot : undefined;
  const subagentMessageIds = useMemo(() => new Set([
    ...(subagentSnapshotCurrent?.data?.proposal ? [subagentSnapshotCurrent.data.proposal.id] : []),
    ...(subagentSnapshotCurrent?.data?.children.map((child) => child.proposal_id) ?? []),
  ]), [subagentSnapshotCurrent]);
  const enterprise = !providerManaged && (runtime?.transport === 'workbuddy-enterprise-acp' || agentId === 'workbuddy-enterprise');
  const imageCapability = providerManaged
    ? providerChatReady && supportsRuntimeProviderFeature(agentRuntime, 'reference_images') ? 'supported' : 'unsupported'
    : runtime?.image_input ?? 'unknown';
  // Older gateways may not expose delegation context until the subagent snapshot loads.
  const subagentContextUnknown = !!sessionId && subagentEnabled && !subagentSnapshotCurrent?.data;
  const isSubagentSession = !!subagentSnapshotCurrent?.data?.parent;
  const handoffSessionBlocked = !subagentParentEnabled || isSubagentSession || (subagentEnabled && subagentContextUnknown);
  const canContinueSession = !subagentContextUnknown && (!isSubagentSession ||
    (subagentSnapshotCurrent?.data?.parent?.mode === 'cuemesh-managed' && subagentSnapshotCurrent.data.parent.can_continue === true));
  const supportsDcc = providerManaged
    ? providerChatReady && supportsRuntimeProviderFeature(agentRuntime, 'dcc_context')
      && !isSubagentSession && !subagentContextUnknown
    : agent?.type !== 'monica' && !enterprise && !workbuddyLocal && !isSubagentSession && !subagentContextUnknown;
  const enterpriseReady = !enterprise || runtime?.available === true;
  const runOptionsAvailable = !enterprise && supportsRunOptionsCatalog(agentRuntime, agent);
  const turnSkills = useTurnSkills(connection, agentId, sessionId,
    agentRuntime?.runtime_contract?.capabilities.per_run_skills === true && !isSubagentSession && !subagentContextUnknown);
  const sessionOptionsAvailable = !enterprise && supportsSessionOptions(agent, agentRuntime);
  const currentAcpMutation = [...acpMutations.current.values()].find((mutation) =>
    matchesAcpOptionMutation(mutation, connection, agentId, sessionId));
  const acpOptionsBusy = !!currentAcpMutation;
  const nativePermissionModeSupported = !enterprise && !remoteProvider && !isSubagentSession &&
    !workbuddyLocal && policyProviderForRuntime(agent, agentRuntime) === 'generic-acp' &&
    isLocalWorkBuddy(agent, agentRuntime);
  const policyReader = useMemo(() => connection && connectionPolicyReader(connection, () =>
    currentConnection.current === connection && currentScopeKey.current === connectionScopeKey),
  [connection, connectionScopeKey]);
  const [observation, observePolicy] = useState<PolicyObservation>();
  const observed = observation?.reader === policyReader && observation?.sessionId === sessionId &&
    observation?.agentId === agentId ? observation : undefined;
  const mode = observed && (observed.status === 'configured' || observed.status === 'effective')
    ? observedMode(observed.policy) : undefined;
  const policyProvider = policyProviderForRuntime(agent, agentRuntime);
  const permissionSelection = useMemo(() => ({
    permissionMode, policyProvider, nativePermissionModeSupported, enterprise, remoteProvider, workbuddyLocal,
  }), [permissionMode, policyProvider, nativePermissionModeSupported, enterprise, remoteProvider, workbuddyLocal]);
  const selectedPermission = useRef(permissionSelection);
  selectedPermission.current = permissionSelection;

  useEffect(() => {
    const syncMode = (mode: ComposerPermissionMode) => setPermissionMode(mode);
    const unsubscribe = subscribeWorkbenchPermissionMode(syncMode);
    const onStorage = () => setPermissionMode(loadWorkbenchPermissionMode());
    const onModeEvent = (event: Event) => {
      const mode = (event as CustomEvent<ComposerPermissionMode>).detail;
      if (mode === 'auto' || mode === 'approval') setPermissionMode(mode);
    };
    window.addEventListener(WORKBENCH_PERMISSION_MODE_EVENT, onModeEvent);
    window.addEventListener('storage', onStorage);
    return () => {
      unsubscribe();
      window.removeEventListener(WORKBENCH_PERMISSION_MODE_EVENT, onModeEvent);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  const filterSessionOptions = useCallback((configOptions: AcpOption[]) => configOptions.filter((option) =>
    nativePermissionModeSupported && option.id === 'mode' && option.category === 'mode'
    || option.id !== 'mode' && option.category !== 'mode'
      && supportsSessionOptionCategory(agentRuntime, option.category, agent, 'session')).map(option =>
    option.category !== 'mode' ? option : { ...option, options: option.options.flatMap(item =>
      'options' in item ? item.options : [item]).filter(item => boundedAcpPermission(item.value)) }),
  [agent, agentRuntime, nativePermissionModeSupported]);
  const selected = sessions.find((item) => item.id === sessionId);
  const available = agents.filter((item) => supportsCueMeshConversation(item,
    runtimes.find((candidate) => candidate.agent_id === item.id)));
  const mainAgent = preferredChatAgent(agents, preferredAgentId, runtimes);
  const knownSubagentSessionIds = knownSubagentSessions?.connection === connection
    && knownSubagentSessions.mainAgentId === mainAgent?.id ? knownSubagentSessions.ids : emptySubagentSessionIds;
  const workspace = useMemo(() => {
    if (!onWorkspaceChange || !connection || !activeInstance || !quickPanelContext || connectingId) return;
    const scope = quickPanelContext.id;
    const link = workspaceLink((operation) => read(connection, operation), scope, activeInstance.name, sessionId,
      () => currentConnection.current === connection && quickPanelContextRef.current?.id === scope);
    link.canReview = (task) => {
      const owner = agents.find((item) => item.id === task.agent);
      const runtime = runtimes.find((item) => item.agent_id === task.agent);
      return !task.execution && task.node.isLocal && !isRemoteRuntimeProvider(runtime) &&
        (!task.dcc || !hasRuntimeProvider(runtime) || supportsRuntimeProviderFeature(runtime, 'dcc_context')) &&
        !workbuddyLocalAgentIds.has(task.agent) && !knownSubagentSessionIds.has(task.session) &&
        supportsCueMeshConversation(owner, runtime) &&
        sessions.some((item) => item.id === task.session && item.agent_id === task.agent);
    };
    return link;
  }, [connection, activeInstance, quickPanelContext, connectingId, sessionId, onWorkspaceChange,
    agents, runtimes, sessions, knownSubagentSessionIds, workbuddyLocalAgentIds]);

  useEffect(() => {
    onWorkspaceChange?.(workspace);
    return () => onWorkspaceChange?.(undefined);
  }, [onWorkspaceChange, workspace]);

  const configurationAgent = agents.find(({ id }) => id === configurationAgentId) ?? agent ?? mainAgent ?? agents[0];
  const isMainAgent = !!mainAgent && agentId === mainAgent.id;
  const specialists = available.filter(({ id }) => id !== mainAgent?.id);
  const filtered = sessions.filter((item) =>
    item.agent_id === mainAgent?.id && !workbuddyLocalAgentIds.has(item.agent_id)
    && !knownSubagentSessionIds.has(item.id)
    && ([item.title, item.id, agents.find((candidate) => candidate.id === item.agent_id)?.name]
      .some((value) => value?.toLowerCase().includes(query.trim().toLowerCase())) || !query.trim()));
  const sessionRuns = activeSessionRuns(liveRuns, sessionId);
  const subagentData = subagentSnapshotCurrent?.data;
  const personaState = runApproval ? 'waiting' : reconnectingRun ? 'idle' : activity;
  useEffect(() => {
    if (pending || (activity !== 'success' && activity !== 'failed')) return;
    const timer = window.setTimeout(() => setActivity('idle'), activity === 'success' ? 2400 : 5000);
    return () => window.clearTimeout(timer);
  }, [pending, activity]);
  const quickPanelData = useMemo<QuickPanelSnapshotData | null>(() => {
    if (!quickPanelContext) return null;
    const contextState = connection ? runStatusError ? 'reconnecting' : 'connected' : 'offline';
    if (!connection || !mainAgent) {
      return {
        schema_version: 1,
        context: { context_id: quickPanelContext.id, display_name: quickPanelContext.name, state: contextState },
        main_agent: null,
        recent_sessions: [],
      };
    }
    const recentSessions = sessions
      .filter((item) => item.agent_id === mainAgent.id
        && !workbuddyLocalAgentIds.has(item.agent_id)
        && !knownSubagentSessionIds.has(item.id))
      .sort((left, right) => {
        const leftTime = Date.parse(left.updated_at);
        const rightTime = Date.parse(right.updated_at);
        return (Number.isFinite(rightTime) ? rightTime : 0) - (Number.isFinite(leftTime) ? leftTime : 0);
      })
      .slice(0, 8)
      .map((item): QuickPanelRecentSession => {
        const current = item.id === sessionId;
        const runs = activeSessionRuns(liveRuns, item.id);
        let state = quickPanelSessionState(runs, current && !!runApproval, current && runStatusError);
        if (current && pending && !runApproval) state = 'running';
        const verifiedParent = parentSubagents?.connection === connection
          && parentSubagents.mainAgentId === mainAgent.id
          && parentSubagents.sessionId === item.id ? parentSubagents : undefined;
        const subagentCount = current
          ? subagentData?.children.length ?? 0
          : verifiedParent?.data.children.length ?? 0;
        return {
          id: item.id,
          agent_id: mainAgent.id,
          title: item.title?.trim() || item.id,
          updated_at: item.updated_at,
          state,
          subagent_count: subagentCount,
        };
      });
    const activeSessionId = isMainAgent && !isSubagentSession && sessionId
      && !knownSubagentSessionIds.has(sessionId)
      && recentSessions.some(({ id }) => id === sessionId) ? sessionId : undefined;
    return {
      schema_version: 1,
      context: { context_id: quickPanelContext.id, display_name: quickPanelContext.name, state: contextState },
      main_agent: {
        id: mainAgent.id,
        name: mainAgent.name?.trim() || mainAgent.id,
        avatar: mainAgent.avatar?.trim() || undefined,
        skin: agentSkin(mainAgent, selectedSkin),
        activity: activeSessionId ? personaState : 'idle',
        state: activeSessionId && personaState === 'failed' ? 'error' : quickPanelAgentState(recentSessions, runStatusError),
        ...(activeSessionId ? { active_session_id: activeSessionId } : {}),
      },
      recent_sessions: recentSessions,
    };
  }, [connection, isMainAgent, isSubagentSession, knownSubagentSessionIds, liveRuns, mainAgent,
    parentSubagents, pending, quickPanelContext, runApproval, runStatusError, sessionId, sessions,
    subagentData, workbuddyLocalAgentIds, personaState, selectedSkin]);

  useEffect(() => {
    if (!quickPanelData) return;
    const snapshot: QuickPanelSnapshotV1 = {
      ...quickPanelData,
      revision: ++quickPanelRevision.current,
      published_at: new Date().toISOString(),
    };
    quickPanelSnapshot.current = snapshot;
    void emitTo('tray', QUICK_PANEL_SNAPSHOT_EVENT, snapshot).catch(() => undefined);
  }, [quickPanelData]);

  useEffect(() => {
    let disposed = false;
    let retryTimer: number | undefined;
    let unlisten: (() => void) | undefined;
    const register = () => {
      void listen<unknown>(QUICK_PANEL_SNAPSHOT_REQUEST_EVENT, ({ payload }) => {
        if (disposed || !payload || typeof payload !== 'object'
          || typeof (payload as { request_id?: unknown }).request_id !== 'string') return;
        const current = quickPanelSnapshot.current;
        if (current) void emitTo('tray', QUICK_PANEL_SNAPSHOT_EVENT, current).catch(() => undefined);
      }).then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      }).catch(() => {
        if (!disposed) retryTimer = window.setTimeout(register, 1000);
      });
    };
    register();
    return () => {
      disposed = true;
      window.clearTimeout(retryTimer);
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!quickPanelLocation || appliedQuickPanelLocation.current === quickPanelLocation.id) return;
    appliedQuickPanelLocation.current = quickPanelLocation.id;
    const location = parseCueMeshOpenLocation(quickPanelLocation.location);
    const finish = () => onQuickPanelLocationHandled?.(quickPanelLocation.id);
    if (!location) {
      setError('桌面快速面板发送了无效的定位请求。');
      finish();
      return;
    }
    if (location.context_id && location.context_id !== quickPanelContextRef.current?.id) {
      setError('定位请求对应的 CueMesh 网关已变化，为避免混开会话，本次请求已取消。');
      finish();
      return;
    }
    if (location.kind === 'settings') {
      if (connection) openSettings(location.section ?? 'agents');
      else openInstanceSettings();
      finish();
      return;
    }
    if (!connection || !mainAgent || location.main_agent_id !== mainAgent.id) {
      setError('定位请求对应的主 Agent 已变化，本次请求已取消。');
      finish();
      return;
    }
    if (location.kind === 'agent') {
      startConversation(mainAgent.id);
      finish();
      return;
    }
    const target = sessions.find((session) => session.id === location.session_id);
    if (!target || target.agent_id !== mainAgent.id || knownSubagentSessionIds.has(target.id)) {
      setError('该会话不属于当前主 Agent 或已不再是主会话，本次请求已取消。');
      finish();
      return;
    }
    void (async () => {
      try {
        await openSession(location.session_id);
        if (quickPanelContextRef.current?.id !== location.context_id) {
          setError('打开会话期间 CueMesh 网关已变化，未切换会话上下文。');
        }
      } catch (cause) {
        setError(`无法打开最近会话：${errorMessage(cause)}`);
      } finally {
        finish();
      }
    })();
  }, [connection, knownSubagentSessionIds, mainAgent, onQuickPanelLocationHandled,
    quickPanelLocation, sessions]);
  const scopeKey = connectionScopeKey;
  const overviewAgentId = mainAgent?.id;
  useEffect(() => {
    if (tab !== 'overview' || !connection || !overviewAgentId) return;
    let active = true;
    setOverviewSkills({ connection, agentId: overviewAgentId, status: 'loading' });
    void read<{ skills: AgentResourceList<AgentSkill> }>(connection, { kind: 'agent_skills', id: overviewAgentId })
      .then(({ skills }) => { if (active) setOverviewSkills({ connection, agentId: overviewAgentId, status: 'ready', data: skills }); })
      .catch((cause: unknown) => { if (active) setOverviewSkills({ connection, agentId: overviewAgentId, status: 'error', error: errorMessage(cause) }); });
    return () => { active = false; };
  }, [connection, overviewAgentId, tab]);
  const currentOverviewSkills = overviewSkills?.connection === connection && overviewSkills.agentId === overviewAgentId
    ? overviewSkills : undefined;
  useEffect(() => {
    if (tab !== 'overview' || !connection || !overviewAgentId) return;
    let active = true;
    setOverviewIntegrations({ connection, data: { state: 'loading' } });
    void read<{ channels?: GatewayConnectionChannel[] }>(connection, { kind: 'connections' })
      .then((result) => {
        if (!Array.isArray(result.channels) || result.channels.some((channel) =>
          !channel || typeof channel.id !== 'string' || typeof channel.type !== 'string'
          || !channel.status || typeof channel.status.configured !== 'boolean'
          || typeof channel.status.connected !== 'boolean' || typeof channel.status.transport !== 'string')) {
          throw new Error('Invalid channel response');
        }
        if (active) setOverviewIntegrations({ connection, data: { state: 'ready', channels: result.channels } });
      })
      .catch(() => { if (active) setOverviewIntegrations({ connection, data: { state: 'error' } }); });
    return () => { active = false; };
  }, [connection, overviewAgentId, tab]);
  const overviewSessions = sessions.filter((item) => item.agent_id === overviewAgentId && !knownSubagentSessionIds.has(item.id));
  const visibleSendInFlight = sendFlights.some((flight) => matchesSendConversation(
    flight, connection, activeInstance?.id, agentId, sessionId));
  const sessionRunning = !!pending || sessionRuns.length > 0;
  useEffect(() => {
    if (!visible || tab !== 'chat' || !policyReader || !sessionId || !agentId || sessionRunning || connectingId) return;
    let active = true;
    const scope = { sessionId, agentId, connectionRevision: policyReader.getConnectionRevision() };
    const owner = { reader: policyReader, sessionId, agentId };
    void policyReader.getSessionPolicy(scope).then(policy => {
      const status = policy.revoked ? 'revoked' :
        policy.sync_state === 'configured' || policy.sync_state === 'effective'
          ? nativePolicyIssue(policy) ?? policy.sync_state : policy.sync_state;
      if (active) observePolicy({ ...owner, policy, status });
    }, cause => {
      if (active) observePolicy(previous => ({
        ...owner, status: cause instanceof SessionPolicyError ? cause.code : 'unavailable',
        policy: previous?.reader === policyReader && previous.sessionId === sessionId && previous.agentId === agentId
          ? previous.policy : null,
      }));
    });
    return () => { active = false; };
  }, [visible, tab, policyReader, sessionId, agentId, sessionRunning, connectingId]);
  const sessionHasModelOption = !!sessionId && acpOptions.some((option) => option.category === 'model');
  const sessionHasEffortOption = !!sessionId && acpOptions.some((option) => option.category === 'thought_level');
  const sessionModelUnconfirmed = !!sessionId && acpOptionsStale && sessionOptionsAvailable
    && supportsSessionOptionCategory(agentRuntime, 'model', agent, 'session');
  const sessionEffortUnconfirmed = !!sessionId && acpOptionsStale && sessionOptionsAvailable
    && supportsSessionOptionCategory(agentRuntime, 'thought_level', agent, 'session');
  const restoredRunId = !pending && sessionRuns.length === 1 ? sessionRuns[0].id : undefined;
  const restoredUser = restoredRunId && recoveredRun?.runId === restoredRunId
    ? messages.find((message) => message.id === recoveredRun.userMessageId && message.role === 'user'
      && (!message.run_id || message.run_id === restoredRunId)) : undefined;
  const restoredPending: PendingTurn | undefined = restoredUser && recoveredRun
    ? { key: `recovered-${restoredRunId}`, input: restoredUser.content, text: recoveredRun.text,
        source: restoredUser.context?.app, inputMessage: restoredUser,
        images: recoveredRun.images, replySource: recoveredRun.replySource } : undefined;
  // A live turn is rendered optimistically; replay can concurrently load the
  // same persisted messages. Reconcile by the backend run identity, never by
  // text, so a previous identical user message remains visible.
  const optimisticRunId = pending && activeRun ? activeRun : undefined;
  const displayedMessages = messages.filter((message) => message.id !== restoredUser?.id
    && message.id !== restoredPending?.replySource?.assistantMessageId
    && message.id !== restoredPending?.replySource?.supersededMessageId
    && !(optimisticRunId && message.run_id === optimisticRunId
      && (message.role === 'user' || message.role === 'assistant')));
  const visibleUncertainSends = uncertainSends.filter((item) => item.scope === scopeKey
    && item.sessionId === sessionId && item.agentId === agentId);
  const selectedInstance = supportsDcc ? instances.find((item) => item.id === instanceId) : undefined;
  const latestMessage = messages.at(-1);
  const mainReply = isMainAgent && latestMessage?.role === 'assistant' ? latestMessage.content : '';
  const latestAgentProposal = mainReply && readAgentProposal(mainReply);
  const handoff = mainReply && readHandoff(mainReply, specialists);
  const handoffTargetRuntime = handoff && runtimes.find((item) => item.agent_id === handoff.specialist.id);
  const handoffDccReadSupported = supportsDccReadAssignment(handoffTargetRuntime);
  const handoffDccSource = readDccAssignmentSource(latestMessage);
  const handoffDccInventoryMatch = dccSourceMatchesInventory(handoffDccSource, instances);
  const handoffDccGrantAvailable = handoffDccReadSupported && handoffDccInventoryMatch;
  const handoffRecipient: SubagentRecipient | undefined = handoff ? {
    agent_id: handoff.specialist.id, label: handoff.specialist.id, task: handoff.task,
    instructions: '', skill_ids: [],
  } : undefined;
  const handoffDccConfirmationKey = connection && sessionId && latestMessage && handoffRecipient
    && handoffDccSource && handoffDccGrantAvailable
    ? dccAssignmentConfirmationKey(connection, sessionId, latestMessage.id, handoffRecipient, handoffDccSource)
    : undefined;
  const currentUncertainHandoff = connection && sessionId && latestMessage && handoffRecipient
    ? uncertainHandoffs.find((item) => item.scope === scopeKey && item.sessionId === sessionId
      && item.messageId === latestMessage.id && item.recipient.agent_id === handoffRecipient.agent_id)
    : undefined;
  const handoffPending = !!connection && !!sessionId && !!latestMessage && !!handoffRecipient
    && handoffOperations.some((item) => item.scope === scopeKey && item.sessionId === sessionId
      && item.messageId === latestMessage.id && item.recipient.agent_id === handoffRecipient.agent_id);
  const handoffDccDisplaySource = currentUncertainHandoff?.dccSource ?? handoffDccSource;
  const dccHandoffConfirmed = currentUncertainHandoff
    ? !!currentUncertainHandoff.dccSource
    : !!handoffDccConfirmationKey && confirmedDccHandoffKey === handoffDccConfirmationKey;
  const handoffFrozenOptions = currentUncertainHandoff
    ? currentUncertainHandoff.options ?? null
    : undefined;
  const inputLocked = busy || !!pending || visibleSendInFlight || !!runApproval || studioRunning || handoffPending
    || !!connectingId || (!!sessionId && (!runsLoaded || runStatusError))
    || sessionRuns.length > 0;
  const locked = inputLocked || acpOptionsBusy;
  const workingAgents = useMemo(() => new Set([
    ...runningAgents,
    ...((pending || studioRunning) && agentId ? [agentId] : []),
  ]), [runningAgents, pending, studioRunning, agentId]);
  const generatedSkills = useMemo(() => new Map(messages.flatMap((message) => {
    const skill = message.role === 'assistant' ? readSkillDraft(message.content) : undefined;
    return skill ? [[message.id, skill] as const] : [];
  })), [messages]);
  const lastReference = messages.filter((message) => message.role === 'user'
    && typeof message.context?.attrs?.reference_image_id === 'string').at(-1)?.context?.attrs?.reference_image_id;
  const proposalId = latestMessage?.role === 'assistant' && latestMessage.content.includes('```dcc-plan')
    ? latestMessage.id : undefined;

  useEffect(() => {
    if (!runApproval) return;
    const remaining = Date.parse(runApproval.expires_at) - Date.now();
    const timer = window.setTimeout(() => { setRunApproval(undefined); setApprovalPending(false); }, Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, [runApproval]);

  useEffect(() => { setRunApproval(undefined); setApprovalPending(false); }, [connection, sessionId]);

  useEffect(() => {
    setConfirmedDccHandoffKey((confirmed) => confirmed === handoffDccConfirmationKey ? confirmed : null);
  }, [handoffDccConfirmationKey]);

  useEffect(() => {
    if (!visible || !connection || !sessionId || !subagentEnabled) return;
    const request = connection;
    const id = sessionId;
    let active = true;
    let timer: number;
    async function refresh() {
      try {
        const data = await read<SubagentState>(request, { kind: 'subagents', session_id: id });
        if (active && currentConnection.current === request) setSubagentSnapshot({ connection: request, sessionId: id, data });
      } catch {
        if (active && currentConnection.current === request) setSubagentSnapshot((previous) => ({
          connection: request, sessionId: id,
          data: previous?.connection === request && previous.sessionId === id ? previous.data : undefined,
          error: '无法刷新子任务状态，正在重试。',
        }));
      } finally {
        if (active) timer = window.setTimeout(refresh, 1500);
      }
    }
    void refresh();
    return () => { active = false; window.clearTimeout(timer); };
  }, [connection, sessionId, subagentEnabled, subagentRevision, visible]);

  useEffect(() => {
    const childIds = [
      ...(subagentSnapshotCurrent?.data?.children.map(({ session_id }) => session_id).filter(Boolean) ?? []),
      ...(subagentSnapshotCurrent?.data?.parent && sessionId ? [sessionId] : []),
    ];
    if (!connection || !mainAgent?.id || !childIds.length) return;
    setKnownSubagentSessions((previous) => ({
      connection,
      mainAgentId: mainAgent.id,
      ids: new Set([
        ...(previous?.connection === connection && previous.mainAgentId === mainAgent.id ? previous.ids : []),
        ...childIds,
      ]),
    }));
  }, [connection, mainAgent?.id, subagentSnapshotCurrent]);

  useEffect(() => {
    if (!connection || !mainAgent?.id || !subagentSnapshotCurrent?.data || subagentSnapshotCurrent.data.parent
      || !sessions.some((item) => item.id === subagentSnapshotCurrent.sessionId && item.agent_id === mainAgent.id)) return;
    setParentSubagents({ connection, mainAgentId: mainAgent.id, sessionId: subagentSnapshotCurrent.sessionId,
      data: subagentSnapshotCurrent.data });
  }, [connection, mainAgent?.id, sessions, subagentSnapshotCurrent]);

  const parentSessionId = subagentSnapshotCurrent?.data?.parent?.session_id;
  const ownedParentSession = !!parentSessionId && sessions.some((item) => item.id === parentSessionId && item.agent_id === mainAgent?.id);
  useEffect(() => {
    if (!visible || !subagentRailOpen || !connection || !mainAgent?.id || !parentSessionId || !ownedParentSession) return;
    const request = connection;
    const owner = mainAgent.id;
    let active = true;
    let timer: number;
    async function refreshParent() {
      try {
        const data = await read<SubagentState>(request, { kind: 'subagents', session_id: parentSessionId! });
        if (active && currentConnection.current === request && !data.parent) {
          setParentSubagents({ connection: request, mainAgentId: owner, sessionId: parentSessionId!, data });
        }
      } catch { /* Keep the last verified parent snapshot until a fresh read succeeds. */ }
      finally { if (active) timer = window.setTimeout(refreshParent, 1500); }
    }
    void refreshParent();
    return () => { active = false; window.clearTimeout(timer); };
  }, [visible, subagentRailOpen, connection, mainAgent?.id, parentSessionId, ownedParentSession]);

  useEffect(() => {
    if (proposalId) setInspector(true);
  }, [proposalId]);

  useEffect(() => {
    void connectInstance(localInstanceId);
    return () => { connectionAttempt.current += 1; };
  }, []);

  useEffect(() => {
    let active = true;
    setCatalog(emptyCatalog);
    setCatalogError('');
    setOptions({});
    if (connection && agentId && runOptionsAvailable) {
      setCatalogLoading(true);
      void read<RunOptionsCatalog>(connection, { kind: 'options', id: agentId })
        .then((value) => { if (active) setCatalog(value); })
        .catch((cause: unknown) => {
          if (active && !String(cause).includes('404')) {
            const message = errorMessage(cause);
            setCatalogError(message);
            setError(message);
          }
        })
        .finally(() => { if (active) setCatalogLoading(false); });
    } else {
      setCatalogLoading(false);
    }
    return () => { active = false; };
  }, [connection, agentId, runOptionsAvailable, catalogRevision]);

  useEffect(() => {
    setAcpOptions([]);
    setAcpOptionsSlow(false);
    setAcpOptionsStale(false);
    setAcpOptionsLoaded(false);
    setPermissionNotice(null);
  }, [connection, sessionId, sessionOptionsAvailable, nativePermissionModeSupported]);

  useEffect(() => {
    if (!acpOptionsLoading) {
      setAcpOptionsSlow(false);
      return;
    }
    const timer = window.setTimeout(() => setAcpOptionsSlow(true), 2500);
    return () => window.clearTimeout(timer);
  }, [acpOptionsLoading, sessionId, connection]);

  useEffect(() => {
    let active = true;
    if (connection && sessionId && (sessionOptionsAvailable || nativePermissionModeSupported)
      && runsLoaded && !runStatusError && !sessionRunning && !currentAcpMutation) {
      setAcpOptionsLoading(true);
      void read<{ configOptions: AcpOption[] }>(connection, { kind: 'session_acp_options', session_id: sessionId })
        .then(({ configOptions }) => {
          if (!active) return;
          const filtered = filterSessionOptions(configOptions);
          setAcpOptions(filtered);
          setAcpOptionsStale(false);
          setAcpOptionsLoaded(true);
          if (nativePermissionModeSupported) {
            const negotiation = resolvePermissionModeNegotiation({
              desired: permissionMode,
              options: filtered as PermissionAcpOption[],
            });
            setPermissionNotice(negotiation.notice);
          } else setPermissionNotice(null);
        })
        .catch((cause: unknown) => {
          if (active) {
            setAcpOptionsStale(true);
            if (!String(cause).includes('404')) setError(errorMessage(cause));
          }
        })
        .finally(() => { if (active) setAcpOptionsLoading(false); });
    } else {
      setAcpOptionsLoading(false);
      if (currentAcpMutation) acpRefreshDeferred.current.add(currentAcpMutation.id);
    }
    return () => { active = false; };
  }, [connection, sessionId, sessionOptionsAvailable, nativePermissionModeSupported, permissionMode,
    runsLoaded, runStatusError, sessionRunning, acpOptionsRevision, filterSessionOptions]);

  useEffect(() => {
    if (!connection) {
      setInstancesLoaded(false);
      return;
    }
    let active = true;
    setInstancesLoaded(false);
    const refreshInstances = () => {
      void read<unknown>(connection, { kind: 'dcc_instances' })
        .then((payload) => { if (active) { setInstances(mapDccInventory(payload)); setInstancesLoaded(true); } })
        .catch(() => { if (active) { setInstances([]); setInstancesLoaded(true); } });
    };
    refreshInstances();
    window.addEventListener('focus', refreshInstances);
    return () => {
      active = false;
      window.removeEventListener('focus', refreshInstances);
    };
  }, [connection]);

  useEffect(() => {
    if ((!visible && !modelControlsActive) || !connection) {
      setRunningAgents([]);
      setRunsLoaded(false);
      return;
    }
    const request = connection;
    const scope = scopeKey;
    let live = true;
    let timer: number;
    async function refreshRuns() {
      const revision = runIndexRevision.current;
      try {
        const result = await read<{ runs: Run[] }>(request, { kind: 'runs' });
        if (live && currentConnection.current === request && revision === runIndexRevision.current) {
          retainedRuns.current.set(scope, result.runs);
          setLiveRuns(result.runs);
          setRunsLoaded(true);
          setRunStatusError(false);
          setRunningAgents([...new Set(result.runs
            .filter((run) => ['queued', 'running', 'retry_wait', 'cancel_requested'].includes(run.status))
            .flatMap((run) => run.agent_id ? [run.agent_id] : []))]);
        }
      } catch {
        // Keep the last known active runs until the service can be reached again.
        if (live && currentConnection.current === request) setRunStatusError(true);
      } finally {
        if (live) timer = window.setTimeout(refreshRuns, 3000);
      }
    }
    void refreshRuns();
    return () => { live = false; window.clearTimeout(timer); };
  }, [connection, visible, modelControlsActive, scopeKey]);

  useEffect(() => {
    if (!visible || !connection || !sessionId) return;
    const request = connection;
    const id = sessionId;
    let active = true;
    let timer: number;
    let replay: ReplayState = { cursor: -1, initialized: false, restoring: true,
      recovered: restoredRunId ? { runId: restoredRunId, text: '' } : undefined };
    const hasCurrentSend = () => sendFlightsRef.current.some((flight) => matchesSendConversation(
      flight, request, activeInstance?.id, agentId, id));
    setRecoveredRun(undefined);
    setReplayCursorError(undefined);

    async function synchronize() {
      let delay = 600;
      const approvalGenerationAtStart = liveApprovalGeneration.current;
      try {
        if (hasCurrentSend()) return;
        const page = await read<SessionEventPage>(request, { kind: 'events', session_id: id, after: replay.cursor });
        if (!active || hasCurrentSend()) return;
        const prepared = await prepareSessionReplayPage(replay, id, page,
          (runId) => read<Run>(request, { kind: 'run', id: runId }),
          () => read<MessageHistory>(request, { kind: 'messages', session_id: id }),
          undefined,
          (key, fallback) => i18n.t(key, fallback));
        if (!active || currentConnection.current !== request || hasCurrentSend()) return;
        // Live approval events may have arrived while dependent reads were in flight.
        // Discard this stale replay write and re-read the same cursor next cycle.
        if (liveApprovalGeneration.current !== approvalGenerationAtStart) return;
        replay = prepared.state;
        setReplayCursorError((current) => current?.connection === request && current.sessionId === id ? undefined : current);
        const resultSessions = page.events.flatMap((event) =>
          event.event_type === 'subagent.result' && event.data.session_id ? [event.data.session_id] : []);
        if (resultSessions.length) setSubagentResults((previous) => ({
          connection: request, sessionId: id,
          children: new Set([...(previous?.connection === request && previous.sessionId === id ? previous.children : []), ...resultSessions]),
        }));
        if (replay.recovered && page.events.length) setRecoveredRun(replay.recovered);
        if (prepared.history) {
          const history = prepared.history;
          setMessages((current) => current.length > history.messages.length ? current : history.messages);
        }
        if (prepared.restoreComplete) setRunApproval(replay.approval);
        if (prepared.approvalEvents.length) {
          setRunApproval(prepared.approvalEvents[prepared.approvalEvents.length - 1].approval);
          if (prepared.approvalEvents.some(({ event }) => event.event_type === 'prompt.approval.resolved')) setApprovalPending(false);
        }
        if (page.events.length >= eventPageLimit) delay = 0;
      } catch (cause) {
        if (active && currentConnection.current === request && isEventCursorError(cause)) {
          setReplayCursorError({ connection: request, sessionId: id });
        }
        delay = 2000;
      } finally {
        if (active) timer = window.setTimeout(synchronize, delay);
      }
    }

    void synchronize();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [connection, sessionId, visible, restoredRunId, activeInstance?.id, agentId]);

  useEffect(() => {
    if (!visible || !connection) return;
    const request = connection;
    let active = true;
    let timer: number;
    async function refreshIndex() {
      const revision = indexRevision.current;
      try {
        const { sessions: latest } = await read<{ sessions: Session[] }>(request, { kind: 'sessions' });
        if (active && revision === indexRevision.current) setSessions(latest);
      } catch {
        // A transient connection failure leaves the current history visible.
      } finally {
        if (active) timer = window.setTimeout(refreshIndex, 5000);
      }
    }
    timer = window.setTimeout(refreshIndex, 5000);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [connection, visible]);

  useEffect(() => {
    if (!visible || !chatRequest || locked || appliedChatRequest.current === chatRequest) return;
    appliedChatRequest.current = chatRequest;
    if (chatRequest.kind === 'commandReview') {
      const { task, scope, prompt } = chatRequest;
      if (!connection || !activeInstance || scope !== workspace?.scope || !workspace?.canReview?.(task)) {
        setError('原会话或连接已变化，未创建草稿。');
        return;
      }
      if (prompt && (!chatRequest.origin || hasReviewDraft(chatRequest))) {
        setError(chatRequest.origin ? singleReviewNotice : '缺少原命令信息，未创建草稿。');
        return;
      }
      const current = () => viewVisible.current && currentConnection.current === connection && quickPanelContextRef.current?.id === scope
        && appliedChatRequest.current === chatRequest;
      void perform(async () => {
        const epoch = conversationEpoch.current;
        await confirmReviewTarget(workspace, task);
        if (!current() || epoch !== conversationEpoch.current) return;
        await openSession(task.session, { current, onOpened() {
          setInstanceId(task.dcc?.instance);
          if (prompt) {
            queueDraft({ cueMeshId: activeInstance.id, baseUrl: connection.baseUrl, connectionScope: scopeKey,
              agentId: task.agent, sessionId: task.session, draft: { prompt, review: chatRequest }, dccSkill: undefined });
          }
        } });
      });
      return;
    }
    if (chatRequest.kind === 'skill' || chatRequest.kind === 'extensions') {
      if (chatRequest.kind === 'skill' && activeInstance && mainAgent) openDraft(mainAgent.id, skillGenerationDraft);
      else if (connection) openSettings('extensions');
      else openInstanceSettings();
      return;
    }
    if (chatRequest.kind === 'installation') {
      queueDraft({ cueMeshId: localInstanceId, draft: chatRequest });
      if (activeInstance?.id === localInstanceId) startConversation(mainAgent?.id ?? '');
      else void connectInstance(localInstanceId);
      return;
    }
    void (async () => {
      try {
        const local = activeInstance?.id === localInstanceId
          ? currentConnection.current : await connectInstance(localInstanceId);
        if (!local || currentConnection.current !== local || appliedChatRequest.current !== chatRequest) return;
        setInstanceId(undefined);
        setExternalDccSelection(chatRequest.id);
        navigate('chat');
      } catch (cause) {
        if (appliedChatRequest.current === chatRequest) setError(errorMessage(cause));
      }
    })();
  }, [chatRequest, visible, locked, connection, activeInstance?.id, mainAgent?.id]);

  useEffect(() => {
    if (tab !== 'chat' || !connection || workbuddyLocal) reviewDraft.current = undefined;
  }, [tab, connection, workbuddyLocal]);

  function hasReviewDraft(review: ReviewRequest) {
    const sameTarget = (other?: ReviewRequest) => other?.scope === review.scope &&
      other.task.session === review.task.session && other.task.agent === review.task.agent;
    return sameTarget(reviewDraft.current) || queuedDrafts.some(item => sameTarget(item.draft.review));
  }

  const markDraftApplied = useCallback((draft: ComposerDraft) => {
    if (draft.review) reviewDraft.current = draft.review;
    setUncertainSends((current) => current.filter((item) => item.draft !== draft));
    setQueuedDrafts((current) => current.filter((item) => item.draft !== draft));
  }, []);

  function queueDraft(entry: Omit<QueuedDraft, 'key'> & { key?: string }) {
    const sameScope = (!entry.connectionScope || entry.connectionScope === scopeKey)
      && (!entry.agentId || entry.agentId === agentId)
      && (entry.sessionId === undefined || entry.sessionId === sessionId);
    const queued: QueuedDraft = { ...entry,
      dccSkill: 'dccSkill' in entry ? entry.dccSkill : (sameScope ? selectedDccSkill : undefined),
      key: entry.key ?? crypto.randomUUID() };
    setQueuedDrafts((current) => current.some((item) => item.key === queued.key) ? current : [...current, queued]);
    if (queued.hadReference) {
      const warning: DraftRestoreWarning = queued;
      setDraftRestoreWarnings((current) => current.some((item) => item.key === warning.key)
        ? current : [...current, warning]);
    }
  }

  function replaceSendFlights(next: SendFlight[]) {
    sendFlightsRef.current = next;
    setSendFlights(next);
  }

  function addSendFlight(flight: SendFlight) {
    replaceSendFlights([...sendFlightsRef.current, flight]);
  }

  function updateSendFlight(key: string, patch: Partial<Pick<SendFlight, 'sessionId'>>) {
    replaceSendFlights(sendFlightsRef.current.map((flight) => flight.key === key ? { ...flight, ...patch } : flight));
  }

  function removeSendFlight(key: string) {
    replaceSendFlights(sendFlightsRef.current.filter((flight) => flight.key !== key));
  }

  function rememberScopedRun(scope: string, run: Run) {
    const current = retainedRuns.current.get(scope) ?? [];
    retainedRuns.current.set(scope, [...current.filter(({ id }) => id !== run.id), run]);
  }

  function forgetScopedRun(scope: string, runId: string) {
    const next = (retainedRuns.current.get(scope) ?? []).filter(({ id }) => id !== runId);
    if (next.length) retainedRuns.current.set(scope, next);
    else retainedRuns.current.delete(scope);
  }

  function updateReferenceFile(file?: File) {
    referenceFileRef.current = file;
    setReferenceFile(file);
    if (file) {
      setDraftRestoreWarnings((current) => current.filter((warning) => !(
        warning.cueMeshId === activeInstance?.id
        && (!warning.connectionScope || warning.connectionScope === scopeKey)
        && (!warning.baseUrl || warning.baseUrl === connection?.baseUrl)
        && (!warning.agentId || warning.agentId === agentId)
        && (!warning.sessionId || warning.sessionId === sessionId)
      )));
    }
  }

  async function perform(operation: () => Promise<void>) {
    activeOperations.current += 1;
    setBusy(true);
    setError('');
    try { await operation(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally {
      activeOperations.current = Math.max(0, activeOperations.current - 1);
      if (!activeOperations.current) setBusy(false);
    }
  }

  function replaceHandoffOperations(next: Map<number, HandoffOperation>) {
    handoffOperationsRef.current = next;
    setHandoffOperations([...next.values()]);
  }

  function addHandoffOperation(operation: HandoffOperation) {
    const duplicate = [...handoffOperationsRef.current.values()].some((existing) =>
      existing.scope === operation.scope && existing.sessionId === operation.sessionId
      && existing.messageId === operation.messageId
      && existing.recipient.agent_id === operation.recipient.agent_id);
    if (duplicate) return false;
    const next = new Map(handoffOperationsRef.current);
    next.set(operation.id, operation);
    replaceHandoffOperations(next);
    return true;
  }

  function removeHandoffOperation(id: number) {
    if (!handoffOperationsRef.current.has(id)) return;
    const next = new Map(handoffOperationsRef.current);
    next.delete(id);
    replaceHandoffOperations(next);
  }

  function rememberUncertainHandoff(assignment: UncertainHandoff) {
    const current = uncertainHandoffsRef.current;
    const existing = current.find((item) => item.scope === assignment.scope
      && item.sessionId === assignment.sessionId && item.messageId === assignment.messageId
      && item.recipient.agent_id === assignment.recipient.agent_id);
    if (existing && existing.key !== assignment.key) return;
    const next = existing ? current.map((item) => item === existing ? assignment : item) : [...current, assignment];
    uncertainHandoffsRef.current = next;
    setUncertainHandoffs(next);
  }

  function clearUncertainHandoff(assignment: HandoffAssignment, key: string) {
    const next = uncertainHandoffsRef.current.filter((item) => !(item.scope === assignment.scope
      && item.sessionId === assignment.sessionId && item.messageId === assignment.messageId
      && item.recipient.agent_id === assignment.recipient.agent_id && item.key === key));
    if (next.length === uncertainHandoffsRef.current.length) return;
    uncertainHandoffsRef.current = next;
    setUncertainHandoffs(next);
  }

  function validateHandoffDccGrant(assignment: HandoffAssignment, requireLiveConfirmation: boolean) {
    if (!assignment.sourceRunId) return true;
    const requestConnection = currentConnection.current;
    if (!requestConnection || currentScopeKey.current !== assignment.scope) return false;
    const sourceMessage = messagesRef.current.find((message) => message.id === assignment.messageId);
    const source = readDccAssignmentSource(sourceMessage);
    const targetSupportsDcc = supportsDccReadAssignment(
      runtimesRef.current.find((item) => item.agent_id === assignment.recipient.agent_id),
    );
    const currentConfirmationKey = source
      ? dccAssignmentConfirmationKey(requestConnection, assignment.sessionId, assignment.messageId,
        assignment.recipient, source)
      : undefined;
    return sameDccSource(source, assignment.dccSource) && !!currentConfirmationKey
      && currentConfirmationKey === assignment.confirmationKey
      && (!requireLiveConfirmation || confirmedDccHandoffKeyRef.current === currentConfirmationKey)
      && targetSupportsDcc && dccSourceMatchesInventory(source, instancesRef.current);
  }

  function selectCueMeshInstance(id?: string) {
    if (id && !instances.some((instance) => instance.id === id)) {
      setError('该实例不在当前 CueMesh 实例目录中，请刷新后重新选择。');
      return;
    }
    conversationEpoch.current += 1;
    setActivity('idle');
    setInstanceId(id);
    setExternalDccSelection(undefined);
  }

  function startConversation(id = agentId) {
    conversationEpoch.current += 1;
    reviewDraft.current = undefined;
    setSelectedDccSkill(undefined);
    runMonitor.current = null;
    updateReferenceFile(undefined);
    setPanel('conversation');
    setSubagentRailOpen(false);
    setAgentId(id);
    setSessionId('');
    setConversationRevision((revision) => revision + 1);
    setInstanceId(undefined);
    setExternalDccSelection(undefined);
    setMessages([]);
    setPending(undefined);
    setActivity('idle');
    setActiveRun(undefined);
    setRunApproval(undefined);
    setApprovalPending(false);
    setReconnectingRun(false);
    setError('');
    setTab('chat');
  }

  function openDraft(id: string, draft: ChatDraft, targetId?: string) {
    if (!activeInstance || !connection) return;
    startConversation(id);
    setInstanceId(targetId);
    queueDraft({ cueMeshId: activeInstance.id, baseUrl: connection.baseUrl,
      connectionScope: scopeKey, agentId: id, draft, dccSkill: undefined });
  }

  function askMainAgentForSpecialist() {
    if (!activeInstance || !mainAgent) return;
    openDraft(mainAgent.id, createSpecialistDraft);
  }

  function setMainAgent(id: string) {
    if (!activeInstance || !connection) return;
    try {
      storeMainAgent(mainAgentPreferenceKey(activeInstance.id, connection.baseUrl, localEndpoint?.managed_preview), id);
      setPreferredAgentId(id);
    } catch (cause) { setError(errorMessage(cause)); }
  }

  function chooseMainAgent(target: Agent) {
    const targetRuntime = runtimes.find((item) => item.agent_id === target.id);
    if (workbuddyLocalAgentIds.has(target.id) || !supportsCueMeshConversation(target, targetRuntime)) {
      openSettings('agents', target.id);
      return;
    }
    setMainAgent(target.id);
    setSubagentRailOpen(false);
    startConversation(target.id);
  }

  async function forkToAgent(target: Agent) {
    if (!connection || !sessionId || !mainAgent || agentId !== mainAgent.id || isSubagentSession
      || subagentContextUnknown || knownSubagentSessionIds.has(sessionId) || locked || forkInFlight.current
      || forkState?.scope === scopeKey && forkState.pending) return;
    const request = connection;
    const source = sessionId;
    const operationScope = scopeKey;
    const epoch = conversationEpoch.current;
    const key = forkRetries.current.key(operationScope, source, target.id);
    const current = () => currentConnection.current === request && currentScopeKey.current === operationScope
      && conversationEpoch.current === epoch;
    forkInFlight.current = true;
    setForkState({ scope: operationScope, availability: forkState?.scope === operationScope ? forkState.availability : 'unknown', pending: true });
    setError('');
    try {
      const result = await forkSession(request, { source_session_id: source, target_agent_id: target.id, key });
      if (result.source_session_id !== source || result.session.agent_id !== target.id || !result.session.id) {
        throw new Error('CueMesh returned a mismatched fork session');
      }
      forkRetries.current.complete(operationScope, source, target.id);
      if (!current()) return;
      setForkState({ scope: operationScope, availability: 'available', pending: false });
      setMainAgent(target.id);
      try { await openSession(result.session.id); }
      catch (cause) {
        if (currentConnection.current === request && currentScopeKey.current === operationScope) {
          setError(`新会话已创建，但无法打开：${errorMessage(cause)}。请从会话列表打开。`);
        }
      }
    } catch (cause) {
      if (!current()) return;
      const unsupported = unsupportedSessionFork(cause);
      setForkState({ scope: operationScope, availability: unsupported ? 'unavailable'
        : forkState?.scope === operationScope ? forkState.availability : 'unknown', pending: false });
      setError(unsupported ? '当前 CueMesh 未提供会话分支接口，原会话已保留。'
        : `复制会话未完成：${errorMessage(cause)}。如结果未知，重试会使用同一个请求标识。`);
    } finally {
      forkInFlight.current = false;
      setForkState((state) => state?.scope === operationScope ? { ...state, pending: false } : state);
    }
  }

  async function connectInstance(id: string, suppliedToken?: string) {
    const remote = remoteInstances.find((item) => item.id === id);
    if (id !== localInstanceId && !remote) return;
    conversationEpoch.current += 1;
    setActivity('idle');
    runMonitor.current = null;
    updateReferenceFile(undefined);
    const attempt = ++connectionAttempt.current;
    const name = remote?.name ?? '本机';
    const isCurrent = () => attempt === connectionAttempt.current;
    setConnectingId(id);
    setError('');
    try {
      let baseUrl = remote?.baseUrl ?? localDefaultAddress;
      let tokenRequired = false;
      let managedPreview = false;
      if (!remote) {
        const endpoint = await invoke<LocalEndpoint | null>('cuemesh_discover');
        if (!isCurrent()) return;
        setLocalEndpoint(endpoint ?? undefined);
        baseUrl = endpoint?.base_url ?? localDefaultAddress;
        tokenRequired = !!endpoint?.token_required;
        managedPreview = !!endpoint?.managed_preview;
        if (!endpoint && !suppliedToken) throw new Error('未发现正在运行的本机 CueMesh 实例。');
      }
      const key = `${id}\n${baseUrl}`;
      if (suppliedToken !== undefined) tokens.current.set(key, suppliedToken.trim());
      const token = tokens.current.get(key) ?? '';
      if (tokenRequired && !token) throw new Error('请在设置里输入本机访问令牌。');
      const next = { baseUrl, token };
      const [directory, history, runtimeDirectory] = await Promise.all([
        read<{ agents: Agent[]; templates?: string[] }>(next, { kind: 'agents' }),
        read<{ sessions: Session[] }>(next, { kind: 'sessions' }),
        read<{ runtimes: AgentRuntime[] }>(next, { kind: 'runtimes' }).catch(() => undefined),
      ]);
      if (!isCurrent()) return;
      const nextScope = authConnectionScope(authScopes.current, id, next);
      currentConnection.current = next;
      currentScopeKey.current = nextScope;
      setConnection(next);
      setConnectionScopeKey(nextScope);
      setActiveInstance({ id, name });
      setQuickPanelContext({
        id: `cuemesh:${crypto.randomUUID()}`,
        name: id === localInstanceId ? '本机 CueMesh' : '远程 CueMesh',
      });
      setAgents(directory.agents.map((item) => item.id === 'voxy-lead'
        ? { ...item, name: buddyName(item.name) } : item));
      runIndexRevision.current += 1;
      setLiveRuns(retainedRuns.current.get(nextScope) ?? []);
      setRunsLoaded(false);
      setRunStatusError(false);
      setRuntimes(runtimeDirectory?.runtimes ?? []);
      const preferred = loadMainAgent(mainAgentPreferenceKey(id, baseUrl, managedPreview));
      setPreferredAgentId(preferred);
      setTemplateIds(directory.templates ?? []);
      setConfigurationAgentId('');
      indexRevision.current += 1;
      setSessions(history.sessions);
      setInstances([]);
      setExternalDccSelection(undefined);
      setQuery('');
      startConversation(preferredChatAgent(directory.agents, preferred, runtimeDirectory?.runtimes)?.id ?? '');
      return next;
    } catch (cause) {
      if (isCurrent()) {
        setError(`${name} · ${errorMessage(cause)}`);
        if (!currentConnection.current || /令牌|401|403/.test(errorMessage(cause))) {
          setSettingsSection('instances');
          setTab('settings');
        }
      }
    } finally {
      if (isCurrent()) setConnectingId(undefined);
    }
  }

  function saveInstance(instance: RemoteInstance, token: string) {
    const previous = remoteInstances.find(({ id }) => id === instance.id);
    const next = previous ? remoteInstances.map((item) => item.id === instance.id ? instance : item)
      : [...remoteInstances, instance];
    storeInstances(next);
    if (previous && previous.baseUrl !== instance.baseUrl) tokens.current.delete(`${previous.id}\n${previous.baseUrl}`);
    if (token) tokens.current.set(`${instance.id}\n${instance.baseUrl}`, token);
    setRemoteInstances(next);
    if (activeInstance?.id !== instance.id) return;
    if (previous?.baseUrl !== instance.baseUrl) disconnectInstance();
    else setActiveInstance({ id: instance.id, name: instance.name });
  }

  function removeInstance(id: string) {
    const previous = remoteInstances.find((item) => item.id === id);
    if (!previous) return;
    const next = remoteInstances.filter((item) => item.id !== id);
    storeInstances(next);
    tokens.current.delete(`${id}\n${previous.baseUrl}`);
    setRemoteInstances(next);
    if (activeInstance?.id !== id) return;
    disconnectInstance();
    void connectInstance(localInstanceId);
  }

  function disconnectInstance() {
    indexRevision.current += 1;
    currentConnection.current = null;
    currentScopeKey.current = '';
    setQuickPanelContext((current) => current
      ? { id: `cuemesh:${crypto.randomUUID()}`, name: current.name }
      : undefined);
    setConnection(null);
    setConnectionScopeKey('');
    setActiveInstance(undefined);
    setAgents([]);
    runIndexRevision.current += 1;
    setLiveRuns([]);
    setRunsLoaded(false);
    setRunStatusError(false);
    setRuntimes([]);
    setPreferredAgentId(null);
    setTemplateIds([]);
    setConfigurationAgentId('');
    setSessions([]);
    setInstances([]);
    setExternalDccSelection(undefined);
    startConversation('');
    setSettingsSection('instances');
    setTab('settings');
  }

  async function openSession(id: string, review?: { current: () => boolean; onOpened: () => void }) {
    if (!connection) return;
    const request = connection;
    if (id === sessionId && pending) {
      // Reselecting the live conversation must keep its watcher and approval controls.
      setTab('chat');
      setPanel('conversation');
      return;
    }
    const previousSessionId = sessionId;
    if (id !== previousSessionId) setSelectedDccSkill(undefined);
    setActivity('idle');
    const epoch = ++conversationEpoch.current;
    const isCurrent = () => epoch === conversationEpoch.current && currentConnection.current === request &&
      (!review || review.current());
    const history = sessions.some((session) => session.id === id)
      ? sessions : (await read<{ sessions: Session[] }>(request, { kind: 'sessions' })).sessions;
    if (!isCurrent()) return;
    const target = history.find((session) => session.id === id);
    if (!target) throw new Error('该会话暂时不可用，请刷新记录。');
    if (workbuddyLocalAgentIds.has(target.agent_id)) {
      openSettings('agents', target.agent_id);
      return;
    }
    const result = await read<MessageHistory & { session_id?: string }>(request, { kind: 'messages', session_id: id });
    if (!isCurrent()) return;
    if (review && result.session_id != null && result.session_id !== id) throw new Error('原会话已变化，未创建草稿。');
    if (id !== previousSessionId) {
      reviewDraft.current = undefined;
      runMonitor.current = null;
      setPending(undefined);
      setActiveRun(undefined);
      setRunApproval(undefined);
      setApprovalPending(false);
      setReconnectingRun(false);
    }
    updateReferenceFile(undefined);
    if (id !== previousSessionId) {
      setInstanceId(undefined);
    }
    setExternalDccSelection(undefined);
    if (!sessions.some((session) => session.id === id)) {
      indexRevision.current += 1;
      setSessions((current) => current.some((session) => session.id === id) ? current : [target, ...current]);
    }
    setAgentId(target.agent_id);
    if (id !== previousSessionId) setConversationRevision((revision) => revision + 1);
    setSessionId(id);
    setMessages(sessionMessages(result.messages, id));
    setTab('chat');
    setPanel('conversation');
    review?.onOpened();
  }

  async function send(content: string) {
    if (!content) return;
    if (instanceId && supportsDcc && !instances.some((instance) => instance.id === instanceId)) {
      setError('所选 DCC 实例已离线，请重新选择实例后发送。');
      throw new MessageNotSentError();
    }
    const flightInProgress = sendFlightsRef.current.some((flight) => matchesSendConversation(
      flight, connection, activeInstance?.id, agentId, sessionId));
    const optionWriteInProgress = [...acpMutations.current.values()].some((mutation) =>
      matchesAcpOptionMutation(mutation, connection, agentId, sessionId));
    if (!connection || !policyReader || !agentId || flightInProgress || optionWriteInProgress || locked || acpOptionsLoading || !enterpriseReady || !canContinueSession
      || !supportsCueMeshConversation(agent, agentRuntime)) {
      setError('当前无法发送，请检查连接和任务状态后重试。');
      throw new MessageNotSentError();
    }
    const stagedReview = reviewDraft.current ?? composerDraft?.review;
    if (stagedReview && submittingReviews.current.has(stagedReview)) throw new MessageNotSentError();
    let review: ReviewRequest | undefined;
    let requestedDccSkill: DccChoice | undefined;
    try {
      review = commandReviewForSend(content, stagedReview);
      requestedDccSkill = resolveDccChoice(content, selectedDccSkill,
        supportsDcc ? liveSkillTargets(instances) : [], instanceId);
    } catch (error) {
      setError(error instanceof Error ? error.message : '请重新选择 DCC 技能。');
      throw new MessageNotSentError();
    }
    const boundId = requestedDccSkill?.target.id ?? instanceId;
    const reference = referenceFile;
    if (reference && (enterprise || imageCapability === 'unsupported')) {
      setError('当前 Agent 不支持参考图，请移除图片后重试。');
      throw new MessageNotSentError();
    }
    const desiredPermissionMode = permissionMode;
    const negotiatePermissions = nativePermissionModeSupported;
    const key = crypto.randomUUID();
    const runOptions: RunOptions = { ...options,
      ...(turnSkills.catalog && turnSkills.selection !== undefined ? { skill_ids: [...turnSkills.selection] } : {}) };
    // A negotiated session option owns that setting. A legacy per-run catalog
    // choice must not silently override it after the session has been opened.
    if (sessionHasModelOption || sessionModelUnconfirmed) delete runOptions.model;
    if (sessionModelUnconfirmed) delete runOptions.tier;
    if (sessionHasEffortOption || sessionEffortUnconfirmed) delete runOptions.effort;
    const request = connection;
    const requestInstanceId = activeInstance?.id;
    const requestAgentId = agentId;
    const requestScope = scopeKey;
    let id = sessionId;
    const flight: SendFlight = { key, connection: request, instanceId: requestInstanceId,
      agentId: requestAgentId, sessionId: id };
    addSendFlight(flight);
    const epoch = conversationEpoch.current;
    const inConversation = () => conversationEpoch.current === epoch && currentConnection.current === request;
    const policyCurrent = () => inConversation() && currentScopeKey.current === requestScope &&
      selectedPermission.current === permissionSelection && referenceFileRef.current === reference;
    const assertCurrent = () => {
      if (!inConversation() || referenceFileRef.current !== reference) throw staleConversation;
    };
    let ownMonitor: AbortController | undefined;
    let acceptedRunId: string | undefined;
    const liveToolContext = createApprovalToolContext();
    let terminalRunObserved = false;
    setError('');
    setRunApproval(undefined);
    const target = supportsDcc ? instances.find(({ id }) => id === boundId) : undefined;
    const childReadScope = isSubagentSession ? subagentSnapshotCurrent?.data?.parent?.dcc_read_scope : undefined;
    setActivity('thinking');
    setPending({ key, input: content, text: '',
      source: childReadScope?.app ?? target?.label ?? (instanceId && supportsDcc ? undefined : 'dcc-mcp-desktop') });
    let serverRunMayContinue = false;
    let createRunStarted = false;
    let uncertainRemembered = false;
    const draft: ComposerDraft = { prompt: content, review };
    if (stagedReview) submittingReviews.current.add(stagedReview);
    const releaseReview = () => {
      if (reviewDraft.current === stagedReview) reviewDraft.current = undefined;
    };
    const preserveDraft = () => {
      releaseReview();
      queueDraft({
        key: `send:${key}`,
        cueMeshId: requestInstanceId ?? '', baseUrl: request.baseUrl, connectionScope: requestScope,
        agentId: requestAgentId,
        ...(id ? { sessionId: id } : {}), draft, hadReference: !!reference,
        dccSkill: requestedDccSkill,
      });
    };
    const rememberUncertainSend = () => {
      if (!id || uncertainRemembered) return;
      uncertainRemembered = true;
      releaseReview();
      const uncertain: UncertainSend = { key, scope: requestScope, sessionId: id, agentId: requestAgentId,
        draft, hadReference: !!reference, dccSkill: requestedDccSkill };
      setUncertainSends((current) => current.some((item) => item.key === key) ? current : [...current, uncertain]);
    };
    try {
      if (isSubagentSession && reference) {
        setError('子 Agent 会沿用服务端锁定的 DCC 只读范围，请移除参考图后再发送。');
        throw new MessageNotSentError();
      }
      const context: Message['context'] = isSubagentSession
        ? undefined
        : boundId && supportsDcc
          ? await read<NonNullable<Message['context']>>(request, { kind: 'dcc_context', instance_id: boundId })
          : { kind: 'runtime', app: 'dcc-mcp-desktop', captured_at: new Date().toISOString() };
      assertCurrent();
      // A modified or stale review must not fall through to a fresh, unbound chat.
      if (review) {
        if (!workspace?.canReview?.(review.task) || !viewVisible.current) {
          throw new Error('原命令或执行目标已变化，请从工作区重新选择命令。');
        }
        await bindCommandReview(review, workspace, id, requestAgentId, context);
        assertCurrent();
        if (!viewVisible.current || (reviewDraft.current ?? composerDraft?.review) !== review) {
          throw new Error('原命令的会话已变化，未发送。');
        }
      }
      if (requestedDccSkill) {
        const {target, name} = requestedDccSkill;
        if (context?.kind !== 'dcc' || context.app !== target.app
          || context.attrs?.gateway_session !== target.id || context.attrs?.dcc_lock !== target.id
          || (context.attrs.pid !== undefined && context.attrs.pid !== target.host_pid)) {
          throw new Error('技能和会话不在同一个实例，本轮未发送。');
        }
        await confirmDccSkill(request, requestedDccSkill, assertCurrent);
        assertCurrent();
        context.attrs = { ...context.attrs, pid: target.host_pid, requested_dcc_skill: name };
      }
      if (!id) {
        const session = await read<Session>(request, { kind: 'create_session', agent_id: requestAgentId });
        if (session.agent_id !== requestAgentId || !session.id || session.id.startsWith('draft:')) {
          throw new SessionPolicyError('stale');
        }
        id = session.id;
        updateSendFlight(key, { sessionId: id });
        if (currentConnection.current === request) {
          indexRevision.current += 1;
          setSessions((current) => current.some((item) => item.id === id)
            ? current : [{ ...session, title: content }, ...current]);
        }
        assertCurrent();
        setSessionId(id);
      }
      const verifyRecipient = async (previous?: SessionPolicy | null) => {
        const proof = await resolveBoundSessionPolicy({
          client: policyReader, sessionId: id, agentId: requestAgentId, permissionMode: desiredPermissionMode,
          provider: policyProvider, observed: previous, isCurrent: policyCurrent,
        });
        if (!policyCurrent() || proof.source === 'local') throw new SessionPolicyError('stale');
        return proof;
      };
      let previousPolicy = observed?.policy;
      if (reference && !enterprise) {
        if (!context) throw new Error('DCC context is unavailable');
        previousPolicy = (await verifyRecipient(previousPolicy)).policy;
        const { name, mimeType, base64Data } = await readReference(reference);
        if (!policyCurrent()) throw new SessionPolicyError('stale');
        const image = await read<{ id: string }>(request, {
          kind: 'upload_image', session_id: id, name, mime_type: mimeType, data: base64Data,
        });
        assertCurrent();
        if (!sessionImageIds({ reference_image_id: image?.id }).length) {
          throw new Error(i18n.t('chat.attachments.uploadFailed'));
        }
        context.attrs = { ...context.attrs, reference_image_id: image.id };
        const inputMessage = { context: { ...context, attrs: { reference_image_id: image.id } } };
        setPending(current => current?.key === key ? { ...current, inputMessage } : current);
      }
      const origin = await read<MessageHistory>(request, { kind: 'messages', session_id: id });
      assertCurrent();
      const proof = await verifyRecipient(previousPolicy);
      if (!policyCurrent()) throw new SessionPolicyError('stale');
      delete runOptions.permission_mode;
      if (proof.permission_mode && !enterprise && !remoteProvider && !workbuddyLocal && !isSubagentSession) {
        runOptions.permission_mode = proof.permission_mode;
      }
      if (negotiatePermissions && proof.source !== 'session') {
        const options = id === sessionId && acpOptionsLoaded && !acpOptionsStale && acpOptions.length > 0
          ? acpOptions : (await read<{ configOptions: AcpOption[] }>(request, { kind: 'session_acp_options', session_id: id })).configOptions;
        if (!policyCurrent()) throw new SessionPolicyError('stale');
        const bounded = boundedWorkBuddyMode(options, desiredPermissionMode);
        if (!bounded) throw new SessionPolicyError('unverified');
        const expected = selectNativePermissionMode(bounded, desiredPermissionMode);
        const result = await syncPermissionMode({
          connection: request, sessionId: id, desired: desiredPermissionMode, options: [bounded],
          readOptions: (conn, operation) => {
            if (!policyCurrent() || conn !== request) throw new SessionPolicyError('stale');
            return read(conn, operation);
          },
        });
        if (!policyCurrent()) throw new SessionPolicyError('stale');
        setAcpOptions((current) => current.map((item) =>
          item.id === 'mode' && item.category === 'mode'
            ? { ...item, currentValue: result.negotiation.effectiveMode } : item));
        setPermissionNotice(result.negotiation.notice);
        if (permissionModeSyncBlocksDispatch(result, desiredPermissionMode) || result.failed || !expected ||
            result.negotiation.effectiveMode !== expected || !flattenPermissionOptionValues(bounded).includes(expected)) {
          throw new SessionPolicyError('unverified');
        }
      }
      serverRunMayContinue = true;
      createRunStarted = true;
      const queued = await read<Run>(request, {
        kind: 'create_run', session_id: id, content, key, options: enterprise ? {} : runOptions,
        ...(context ? { context } : {}),
      });
      acceptedRunId = queued.id;
      serverRunMayContinue = false;
      runIndexRevision.current += 1;
      rememberScopedRun(requestScope, queued);
      if (currentConnection.current === request) {
        setLiveRuns((current) => [...current.filter((run) => run.id !== queued.id), queued]);
      }
      removeSendFlight(key);
      if (inConversation()) {
        updateReferenceFile(undefined);
        turnSkills.select(undefined);
        setSelectedDccSkill(undefined);
        setActiveRun(queued.id);
      }
      const controller = new AbortController();
      ownMonitor = controller;
      runControllers.current.add(controller);
      if (inConversation()) runMonitor.current = controller;
      const run = await watchRun({
        runId: queued.id, sessionId: id, cursor: origin.event_cursor ?? -1, signal: controller.signal,
        onActivity: (state) => {
          if (inConversation() && runMonitor.current === controller && cancellingRun.current !== queued.id) setActivity(state);
        },
        load: (cursor) => Promise.all([
          read<Run>(request, { kind: 'run', id: queued.id }),
          read<SessionEventPage>(request, { kind: 'events', session_id: id, after: cursor }),
        ]),
        readHistory: () => read<MessageHistory>(request, { kind: 'messages', session_id: id }),
        onDisconnect: () => { if (inConversation()) { setReconnectingRun(true); setError('连接暂时中断，正在恢复当前会话…'); } },
        onReconnect: () => { if (inConversation()) { setReconnectingRun(false); setError(''); } },
        onEvents: (events, snapshots) => {
          if (!inConversation()) return;
          if (events.some(({ event_type }) => event_type.startsWith('prompt.approval.'))) {
            liveApprovalGeneration.current += 1;
          }
          if (events.length) setRunApproval((current) => applyApprovalEvents(current, events, queued.id, undefined,
            liveToolContext, (key, fallback) => i18n.t(key, fallback), id));
          if (events.some(({ event_type }) => event_type === 'prompt.approval.resolved')) setApprovalPending(false);
          if (events.length) setPending((current) => {
            if (!current || current.key !== key) return current;
            const reply = advanceReply({
              text: current.text, source: current.replySource, images: current.images,
            }, events, snapshots);
            return { ...current, text: reply.text, images: reply.images, replySource: reply.source };
          });
        },
      });
      if (!run) {
        if (controller.signal.aborted) rememberUncertainSend();
        return;
      }
      terminalRunObserved = true;
      releaseReview();
      if (inConversation()) setActivity(run.status === 'completed' ? 'success' : run.status === 'failed' ? 'failed' : 'idle');
      runIndexRevision.current += 1;
      forgetScopedRun(requestScope, queued.id);
      if (currentConnection.current === request) {
        setLiveRuns((current) => current.filter((item) => item.id !== queued.id));
      }
      if (run.status === 'completed') {
        if (inConversation()) setAcpOptionsRevision((revision) => revision + 1);
        if (inConversation()) {
          const result = await read<{ messages: Message[] }>(request, { kind: 'messages', session_id: id });
          if (inConversation()) setMessages(sessionMessages(result.messages, id));
        }
        const next = inConversation()
          ? await read<{ sessions: Session[] }>(request, { kind: 'sessions' }).catch(() => undefined) : undefined;
        if (next && inConversation()) {
          indexRevision.current += 1;
          setSessions(next.sessions);
        }
        return;
      }
      throw new Error(run.error || (run.status === 'failed' ? '运行失败' : '运行已取消'));
    } catch (cause) {
      const stillCurrent = inConversation();
      if (stillCurrent && cause instanceof SessionPolicyError && id) {
        observePolicy({ reader: policyReader, sessionId: id, agentId: requestAgentId,
          policy: observed?.policy ?? null, status: cause.code });
      }
      if (stillCurrent && !terminalRunObserved) setActivity('failed');
      if (!createRunStarted && (cause === staleConversation || !stillCurrent)) {
        preserveDraft();
        throw new MessageNotSentError();
      }
      if (id && stillCurrent) {
        const result = await read<{ messages: Message[] }>(request, { kind: 'messages', session_id: id }).catch(() => undefined);
        if (result && inConversation()) setMessages(sessionMessages(result.messages, id));
      }
      const runMayContinue = serverRunMayContinue || (!!acceptedRunId && !terminalRunObserved);
      if (runMayContinue) rememberUncertainSend();
      if (inConversation()) setError(cause instanceof SessionPolicyError
        ? t('executionPolicy.status.' + cause.code)
        : `${errorMessage(cause)}${runMayContinue ? '。任务可能仍在 CueMesh 服务端运行，请先检查会话状态。' : ''}`);
      if (!createRunStarted) throw new MessageNotSentError();
    } finally {
      if (inConversation()) {
        setRunApproval(undefined);
        setApprovalPending(false);
        setReconnectingRun(false);
      }
      setActiveRun((current) => current === acceptedRunId ? undefined : current);
      setPending((current) => current?.key === key ? undefined : current);
      if (acceptedRunId) liveToolContext.forgetRun(acceptedRunId);
      if (ownMonitor) runControllers.current.delete(ownMonitor);
      if (runMonitor.current === ownMonitor) runMonitor.current = null;
      if (cancellingRun.current === acceptedRunId) cancellingRun.current = undefined;
      if (stagedReview) submittingReviews.current.delete(stagedReview);
      removeSendFlight(key);
    }
  }

  async function cancel(id = activeRun ?? restoredRunId) {
    if (!connection || !id) return;
    if (id === activeRun) {
      cancellingRun.current = id;
      setActivity('idle');
    }
    const epoch = conversationEpoch.current;
    await read(connection, { kind: 'cancel_run', id }).catch((cause: unknown) => {
      if (cancellingRun.current === id) cancellingRun.current = undefined;
      if (epoch === conversationEpoch.current) setError(errorMessage(cause));
    });
  }

  async function startSubagents(proposalId: string) {
    if (!connection || !sessionId || locked) return;
    await perform(async () => {
      await read(connection, { kind: 'start_subagents', session_id: sessionId, proposal_id: proposalId });
      setSubagentRevision((revision) => revision + 1);
    });
  }

  async function assignHandoff(messageId: string, recipient: SubagentRecipient,
    dccSourceRunId?: string, options?: SubagentAssignmentOptions) {
    const requestConnection = connection;
    if (!requestConnection || !sessionId || locked || currentScopeKey.current !== scopeKey) return;
    if (handoffSessionBlocked) {
      setError('当前 Agent 会话不能继续分派任务，请检查父 Agent 能力后重试。');
      return;
    }
    const uncertain = uncertainHandoffsRef.current.find((item) => item.scope === scopeKey
      && item.sessionId === sessionId && item.messageId === messageId
      && item.recipient.agent_id === recipient.agent_id);
    const effectiveRecipient = copyRecipient(uncertain?.recipient ?? recipient);
    const sourceRunId = uncertain?.sourceRunId ?? (dccSourceRunId?.trim() || undefined);
    const currentSource = sourceRunId
      ? readDccAssignmentSource(messagesRef.current.find((message) => message.id === messageId))
      : undefined;
    const dccSource = uncertain ? copyDccSource(uncertain.dccSource) : copyDccSource(currentSource ?? undefined);
    const confirmationKey = uncertain?.confirmationKey ?? (currentSource
      ? dccAssignmentConfirmationKey(requestConnection, sessionId, messageId, effectiveRecipient, currentSource)
      : undefined);
    const effectiveOptions = assignmentOptions(uncertain?.options ?? options);
    const assignment: HandoffAssignment = {
      scope: scopeKey,
      connection: requestConnection,
      sessionId,
      messageId,
      recipient: effectiveRecipient,
      ...(sourceRunId ? { sourceRunId } : {}),
      ...(dccSource ? { dccSource } : {}),
      ...(confirmationKey ? { confirmationKey } : {}),
      ...(effectiveOptions ? { options: effectiveOptions } : {}),
    };
    if (!validateHandoffDccGrant(assignment, !uncertain)) {
      setError('DCC 来源、当前 CueMesh 实例目录或接收方能力已变化。本次未发送只读授权，请重新确认。');
      return;
    }
    const operation: HandoffOperation = {
      ...assignment,
      id: ++nextHandoffOperationId.current,
      ...(uncertain ? { key: uncertain.key } : {}),
    };
    if (!addHandoffOperation(operation)) return;
    const epoch = conversationEpoch.current;
    const isCurrent = () => conversationEpoch.current === epoch
      && currentConnection.current === requestConnection && currentScopeKey.current === operation.scope;
    setError('');
    let requestStarted = false;
    let key = operation.key;
    try {
      key ??= await subagentAssignmentKey(operation.sessionId, operation.messageId, operation.recipient,
        operation.sourceRunId, operation.options);
      if (!isCurrent()) return;
      if (!validateHandoffDccGrant(operation, !uncertain)) {
        setError('DCC 来源、当前 CueMesh 实例目录或接收方能力已变化。本次未发送只读授权，请重新确认。');
        return;
      }
      requestStarted = true;
      const result = await read<SubagentAssignmentResult>(requestConnection, {
        kind: 'assign_subagent', session_id: operation.sessionId, key, recipient: operation.recipient,
        ...(operation.sourceRunId ? { dcc_source_run_id: operation.sourceRunId } : {}),
        ...(operation.options ? { options: operation.options } : {}),
      });
      if (!result || !Array.isArray(result.children) || result.children.length === 0
        || result.children.some((child) => !child.session_id || !child.run_id || !child.agent_id)) {
        throw new Error('CueMesh returned an invalid subagent assignment response');
      }
      clearUncertainHandoff(operation, key);
      if (!isCurrent()) return;
      setSubagentSnapshot((previous) => {
        const state = previous?.connection === requestConnection && previous.sessionId === operation.sessionId && previous.data
          ? previous.data : { proposal: null, children: [], parent: null };
        return {
          connection: requestConnection, sessionId: operation.sessionId,
          data: {
            ...state,
            children: mergeSubagentChildren(state.children, result.children),
          },
        };
      });
      setSubagentRevision((revision) => revision + 1);
    } catch (cause) {
      const uncertainResult = requestStarted && !!key && uncertainAssignmentOutcome(cause);
      if (uncertainResult && key) {
        rememberUncertainHandoff({
          scope: operation.scope,
          connection: operation.connection,
          sessionId: operation.sessionId,
          messageId: operation.messageId,
          recipient: copyRecipient(operation.recipient),
          ...(operation.sourceRunId ? { sourceRunId: operation.sourceRunId } : {}),
          ...(operation.dccSource ? { dccSource: copyDccSource(operation.dccSource) } : {}),
          ...(operation.confirmationKey ? { confirmationKey: operation.confirmationKey } : {}),
          ...(operation.options ? { options: { ...operation.options } } : {}),
          key,
        });
      }
      if (!isCurrent()) return;
      if (unsupportedSubagentAssignment(cause)) {
        if (key) clearUncertainHandoff(operation, key);
        openDraft(operation.recipient.agent_id, { prompt: operation.recipient.task },
          operation.sourceRunId ? undefined : selectedInstance?.id);
        setError(operation.sourceRunId
          ? '当前 CueMesh 网关不支持只读 DCC 子会话，已打开不授予 DCC 访问的旧版草稿交接；任务尚未提交。'
          : '当前 CueMesh 网关不支持直接创建子会话，已打开旧版草稿交接；任务尚未提交。');
        return;
      }
      setSubagentRevision((revision) => revision + 1);
      setError(uncertainResult
        ? '尚未确认交接是否完成。请等待子任务状态刷新；如需重试，点击同一按钮会复用本次幂等键。'
        : subagentAssignmentErrorMessage(cause));
    } finally {
      removeHandoffOperation(operation.id);
    }
  }

  async function decideApproval(decision: StructuredApprovalDecision) {
    const approval = runApproval;
    const choice = { ...decision, session_id: sessionId };
    const current = () => currentConnection.current === connection && currentScopeKey.current === connectionScopeKey &&
      activeApproval.current === activeApprovalKey;
    if (!connection || !sessionId || !approval || approvalPending || !current() || decision.kind !== 'decide_run_approval' ||
        !pendingDecision([{ ...approval, session_id: sessionId }], choice)) {
      throw new Error(t('approval.failedToast'));
    }
    setApprovalPending(true);
    setError('');
    try {
      const receipt = await read(connection, choice);
      const confirmed = await confirmApprovalReceipt(receipt, choice, approval.requested_seq ?? -1, current,
        after => read<SessionEventPage>(connection, { kind: 'events', session_id: sessionId, after }));
      if (!current()) return;
      if (!confirmed) throw new Error(t('approval.unconfirmed'));
      setRunApproval(undefined);
    } catch {
      if (!current()) return;
      setError(t('approval.unconfirmed'));
      throw new Error(t('approval.unconfirmed'));
    } finally {
      if (current()) setApprovalPending(false);
    }
  }

  function navigate(page: Tab) {
    setOpenedTeamRun(undefined);
    setAgentProposal(undefined);
    setSkillReview(undefined);
    setTab(page);
    setPanel('conversation');
    setError('');
  }

  function openInstanceSettings() {
    openSettings('instances');
  }

  function openSettings(section: SettingsSection, id = agentId) {
    navigate('settings');
    setSettingsSection(section);
    setConfigurationAgentId(id);
  }

  function openPrimaryAgent(target: Agent) {
    if (target.id !== mainAgent?.id) {
      chooseMainAgent(target);
      return;
    }
    if (sessionId && (agentId !== target.id || isSubagentSession)) {
      const parentId = subagentSnapshotCurrent?.data?.parent?.session_id;
      if (parentId && sessions.some((item) => item.id === parentId && item.agent_id === target.id)) {
        void perform(() => openSession(parentId));
      } else {
        setError('尚未确认当前子会话的主会话，请从侧栏选择主会话。');
      }
    } else if (sessionId) navigate('chat');
    else startConversation(target.id);
  }

  function openAgentProposal(profile: AgentProposal) {
    openSettings('agents');
    setAgentProposal({ scope: scopeKey, profile });
  }

  function openTeamRun(id: string) {
    navigate('team');
    setOpenedTeamRun({ scope: scopeKey, id });
  }

  async function prepareAcpOptions() {
    if (!connection || !agentId || !sessionOptionsAvailable || sessionId || locked
      || [...acpMutations.current.values()].some((mutation) =>
        matchesAcpOptionMutation(mutation, connection, agentId, sessionId))) return;
    const requestConnection = connection;
    const requestAgentId = agentId;
    const epoch = conversationEpoch.current;
    const mutation: AcpOptionMutation = {
      id: ++nextAcpMutationId.current,
      connection: requestConnection,
      agentId: requestAgentId,
      sessionId: '',
      epoch,
    };
    acpMutations.current.set(mutation.id, mutation);
    setAcpMutationRevision((revision) => revision + 1);
    setError('');
    try {
      const session = await read<Session>(requestConnection, { kind: 'create_session', agent_id: requestAgentId });
      if (!session || !session.id || session.agent_id !== requestAgentId) {
        throw new Error('CueMesh returned a session that does not match the selected Agent');
      }
      if (currentConnection.current !== requestConnection) return;
      indexRevision.current += 1;
      setSessions((current) => current.some((item) => item.id === session.id) ? current : [session, ...current]);
      if (conversationEpoch.current !== epoch) return;
      setSessionId(session.id);
    } catch (cause) {
      if (conversationEpoch.current === epoch && currentConnection.current === requestConnection) setError(errorMessage(cause));
    }
    finally {
      acpMutations.current.delete(mutation.id);
      const refreshDeferred = acpRefreshDeferred.current.delete(mutation.id);
      setAcpMutationRevision((revision) => revision + 1);
      if (refreshDeferred && currentConnection.current === requestConnection) {
        setAcpOptionsRevision((revision) => revision + 1);
      }
    }
  }

  async function setAcpOption(option: AcpOption, value: string) {
    const isNativeMode = nativePermissionModeSupported && option.id === 'mode' && option.category === 'mode';
    if (isNativeMode && (!boundedAcpPermission(value) || !flattenPermissionOptionValues(option).includes(value))) return;
    if (!connection || !sessionId || !(isNativeMode
      || option.category !== 'mode'
        && supportsSessionOptionCategory(agentRuntime, option.category, agent, 'session'))
      || locked || acpOptionsLoading || acpOptionsStale || value === option.currentValue
      || [...acpMutations.current.values()].some((mutation) =>
        matchesAcpOptionMutation(mutation, connection, agentId, sessionId))) return;
    const requestConnection = connection;
    const requestSessionId = sessionId;
    const epoch = conversationEpoch.current;
    const mutation: AcpOptionMutation = {
      id: ++nextAcpMutationId.current,
      connection: requestConnection,
      agentId,
      sessionId: requestSessionId,
      epoch,
    };
    acpMutations.current.set(mutation.id, mutation);
    setAcpMutationRevision((revision) => revision + 1);
    setError('');
    let confirmed = false;
    const isCurrent = () => conversationEpoch.current === epoch && currentConnection.current === requestConnection;
    try {
      if (isNativeMode) {
        if (!policyReader) throw new SessionPolicyError('stale');
        const currentMode = () => isCurrent() && selectedPermission.current === permissionSelection;
        const proof = await resolveBoundSessionPolicy({
          client: policyReader, sessionId: requestSessionId, agentId, permissionMode, provider: policyProvider,
          observed: observed?.policy, isCurrent: currentMode,
        });
        if (!currentMode() || (proof.source !== 'unsupported' && proof.source !== 'legacy')) {
          throw new SessionPolicyError('unverified');
        }
      }
      const result = await read<{ configOptions: AcpOption[] }>(requestConnection, {
        kind: 'set_session_acp_option', session_id: requestSessionId, config_id: option.id, value,
      });
      if (!isCurrent()) return;
      const filtered = filterSessionOptions(result.configOptions);
      setAcpOptions(filtered);
      setAcpOptionsStale(false);
      setAcpOptionsLoaded(true);
      if (isNativeMode && nativePermissionModeSupported) {
        setPermissionNotice(resolvePermissionModeNegotiation({
          desired: permissionMode, options: filtered as PermissionAcpOption[],
        }).notice);
      }
      confirmed = true;
    } catch {
      if (isCurrent()) {
        setAcpOptionsStale(true);
        setError('模型或思考强度更改未确认，请核对当前设置后重试。');
      }
    }
    finally {
      acpMutations.current.delete(mutation.id);
      const refreshDeferred = acpRefreshDeferred.current.delete(mutation.id);
      setAcpMutationRevision((revision) => revision + 1);
      if ((isCurrent() && !confirmed) || (refreshDeferred && currentConnection.current === requestConnection)) {
        setAcpOptionsRevision((revision) => revision + 1);
      }
    }
  }

  const onModelStateChangeRef = useRef(onModelStateChange);
  useEffect(() => {
    onModelStateChangeRef.current = onModelStateChange;
  }, [onModelStateChange]);
  const modelSelectHandlerRef = useRef<(value: string) => Promise<void>>(async () => undefined);
  const modelRetryHandlerRef = useRef<(() => void) | undefined>(undefined);
  const stableSelectModel = useCallback((value: string) => modelSelectHandlerRef.current(value), []);
  const stableRetryModel = useCallback(() => modelRetryHandlerRef.current?.(), []);

  useEffect(() => {
    if (!onModelStateChangeRef.current) return;
    const modelAcpOption = acpOptions.find((option) => option.category === 'model');
    const agentName = agent?.name ?? (agentId || undefined);
    const catalogAvailable = !enterprise && !sessionHasModelOption && !sessionModelUnconfirmed
      && supportsSessionOptionCategory(agentRuntime, 'model', agent) && catalog.models.length > 0;

    const preparingSessionOptions = sessionOptionsAvailable && !sessionId
      && [...acpMutations.current.values()].some((mutation) => mutation.sessionId === '');

    if (acpOptionsLoading || catalogLoading || preparingSessionOptions) {
      modelSelectHandlerRef.current = async () => undefined;
      modelRetryHandlerRef.current = undefined;
      onModelStateChangeRef.current({
        status: 'loading',
        agentName,
        models: [],
        value: '',
        disabled: true,
        detail: acpOptionsSlow ? '首次连接该 Agent 时上游初始化可能需要数秒，连接建立后切换会更快。' : '正在读取 CueMesh 模型选项…',
        onSelect: stableSelectModel,
      });
      return;
    }

    if (sessionOptionsAvailable && sessionId && acpOptionsStale) {
      modelSelectHandlerRef.current = async () => undefined;
      modelRetryHandlerRef.current = () => {
        setError('');
        setAcpOptionsRevision((revision) => revision + 1);
      };
      onModelStateChangeRef.current({
        status: 'error',
        agentName,
        models: [],
        value: '',
        disabled: true,
        error: error || '模型选项未确认，请核对当前设置后重试。',
        onSelect: stableSelectModel,
        onRetry: locked || acpOptionsBusy ? undefined : stableRetryModel,
      });
      return;
    }

    if (modelAcpOption) {
      const models = modelAcpOption.options.flatMap((item) => 'options' in item
        ? item.options.map((entry) => ({
            value: entry.value,
            label: entry.name,
            provider: item.name ?? item.group,
          }))
        : [{ value: item.value, label: item.name }]);
      modelSelectHandlerRef.current = (value: string) => setAcpOption(modelAcpOption, value);
      modelRetryHandlerRef.current = undefined;
      onModelStateChangeRef.current({
        status: 'ready',
        agentName,
        models,
        value: modelAcpOption.currentValue ?? '',
        disabled: locked || acpOptionsBusy,
        detail: currentAcpMutation ? '正在应用模型选项…' : '选择会同步到当前 CueMesh 会话。',
        error: error || undefined,
        onSelect: stableSelectModel,
      });
      return;
    }

    if (catalogAvailable) {
      const models = [
        { value: '', label: '默认' },
        ...catalog.models.map((value) => ({
          value,
          label: catalog.model_labels?.[value] ?? value,
        })),
      ];
      modelSelectHandlerRef.current = async (nextValue: string) => {
        const value = nextValue || undefined;
        setOptions((current) => ({
          ...current,
          model: value,
          ...(current.tier === 'fast' && (!value || !catalog.fast_models?.includes(value)) ? { tier: undefined } : {}),
        }));
      };
      modelRetryHandlerRef.current = undefined;
      onModelStateChangeRef.current({
        status: 'ready',
        agentName,
        models,
        value: options.model ?? '',
        disabled: locked,
        detail: '选择会同步到当前 CueMesh Agent 运行选项。',
        error: error || undefined,
        onSelect: stableSelectModel,
      });
      return;
    }

    if (connectingId || (!connection && !error)) {
      modelSelectHandlerRef.current = async () => undefined;
      modelRetryHandlerRef.current = undefined;
      onModelStateChangeRef.current({
        status: 'loading',
        agentName,
        models: [],
        value: '',
        disabled: true,
        detail: '正在连接 CueMesh…',
        onSelect: stableSelectModel,
      });
      return;
    }

    if (catalogError) {
      modelSelectHandlerRef.current = async () => undefined;
      modelRetryHandlerRef.current = () => {
        setError('');
        setCatalogError('');
        setCatalogRevision((revision) => revision + 1);
      };
      onModelStateChangeRef.current({
        status: 'error',
        agentName,
        models: [],
        value: '',
        disabled: true,
        error: catalogError,
        onSelect: stableSelectModel,
        onRetry: locked ? undefined : stableRetryModel,
      });
      return;
    }

    if (sessionOptionsAvailable && !sessionId) {
      modelSelectHandlerRef.current = async () => undefined;
      modelRetryHandlerRef.current = () => { void prepareAcpOptions(); };
      onModelStateChangeRef.current({
        status: 'unavailable',
        agentName,
        models: [],
        value: '',
        disabled: true,
        detail: '当前 Agent 需要活跃会话才能加载可选模型。',
        onSelect: stableSelectModel,
        onRetry: locked || acpOptionsBusy ? undefined : stableRetryModel,
      });
      return;
    }

    if (!connection && error) {
      modelSelectHandlerRef.current = async () => undefined;
      modelRetryHandlerRef.current = () => { void connectInstance(localInstanceId); };
      onModelStateChangeRef.current({
        status: 'error',
        agentName,
        models: [],
        value: '',
        disabled: true,
        error,
        onSelect: stableSelectModel,
        onRetry: stableRetryModel,
      });
      return;
    }

    modelSelectHandlerRef.current = async () => undefined;
    modelRetryHandlerRef.current = undefined;
    onModelStateChangeRef.current({
      status: 'unavailable',
      agentName,
      models: [],
      value: '',
      disabled: true,
      detail: agent ? '当前 Agent 未暴露可选模型。' : '未连接到可用 CueMesh Agent。',
      error: error || undefined,
      onSelect: stableSelectModel,
    });
  }, [
    acpOptions,
    acpOptionsBusy,
    acpOptionsLoading,
    acpOptionsSlow,
    acpOptionsStale,
    agent,
    agentId,
    agentRuntime,
    catalog,
    catalogError,
    catalogLoading,
    connectingId,
    connection,
    currentAcpMutation,
    acpMutationRevision,
    enterprise,
    error,
    locked,
    options.model,
    sessionHasModelOption,
    sessionId,
    sessionModelUnconfirmed,
    sessionOptionsAvailable,
    stableRetryModel,
    stableSelectModel,
  ]);

  const runControls = <div className="cm-run-controls">
    {observed && <span className="cm-run-option min-w-0 truncate" role="status" data-session-policy={observed.status}
      data-session-mode={mode} title={t('executionPolicy.status.' + observed.status)}>
      {mode && <>{t('executionPolicy.' + mode)} · </>}
      {t('executionPolicy.status.' + observed.status)}
    </span>}
    {permissionNotice && <span className="cm-run-option" role="status" data-permission-fallback="true" title={permissionNotice}>{permissionNotice}</span>}
    {acpOptionsLoading && <span className="cm-run-option" role="status">正在读取模型选项…</span>}
    {acpOptionsLoading && acpOptionsSlow && <span className="cm-run-option" role="status">
      首次连接该 Agent 时上游初始化可能需要数秒，连接建立后切换会更快。
    </span>}
    {!acpOptionsLoading && currentAcpMutation && <span className="cm-run-option" role="status">
      {currentAcpMutation.sessionId ? '正在应用模型选项…' : '正在准备模型选项…'}
    </span>}
    {turnSkills.catalog && <TurnSkillPicker allowedSkillIds={turnSkills.catalog.ids} skillLabels={turnSkills.catalog.labels}
      selection={turnSkills.selection} disabled={locked} onChange={turnSkills.select} />}
    {supportsDcc && connection && <DccSkillPicker connection={connection} current={instanceId}
      instances={instances} choice={selectedDccSkill} disabled={locked || acpOptionsLoading}
      onChoose={choice => {
        if (choice && choice.target.id !== instanceId) selectCueMeshInstance(choice.target.id);
        setSelectedDccSkill(choice);
      }} />}
    {((!enterprise && imageCapability !== 'unsupported') || referenceFile) && <ReferencePicker file={referenceFile}
      capability={providerManaged ? imageCapability
        : enterprise || agent?.capabilities.acp !== 'supported' ? 'unsupported' : imageCapability} locked={locked}
      onChange={updateReferenceFile} onError={setError} />}
    <span className="cm-run-option" title={selectedInstance?.label}>
      {remoteProvider ? (providerChatReady ? '远端 Provider · 已配置，可尝试发送（登录未确认）' : '远端 Provider · 未配置或不可提交')
        : providerManaged && provider ? `运行时 Provider · ${provider.kind || provider.id}`
        : enterprise ? 'WorkBuddy 远程会话' : agent?.type === 'monica' ? 'Monica 会话' : selectedInstance ? `${selectedInstance.label} · MCP` : instanceId ? '所选实例离线' : '全局上下文'}
    </span>
    {sessionOptionsAvailable && !sessionId && <button type="button" className="cm-run-option"
      disabled={locked || acpOptionsBusy} onClick={() => void prepareAcpOptions()}>选择模型和思考强度</button>}
    {sessionOptionsAvailable && sessionId && acpOptionsStale && <>
      <span className="cm-run-option" role="status">未确认的选项将沿用会话当前配置</span>
      <button type="button" className="cm-run-option"
        disabled={locked || acpOptionsBusy} onClick={() => { setError(''); setAcpOptionsRevision((revision) => revision + 1); }}>重试模型选项</button>
    </>}
    {acpOptions.map((option) => <label key={option.id} className="cm-run-option">
      <span>{option.category === 'mode' ? '权限模式' : option.category === 'model' ? '模型' : '思考强度'}</span>
      <select aria-label={option.category === 'mode' ? '权限模式' : option.category === 'model' ? '模型' : '思考强度'} value={option.currentValue ?? ''}
        disabled={locked || acpOptionsBusy || acpOptionsLoading || acpOptionsStale} onChange={(event) => void setAcpOption(option, event.target.value)}>
        {option.currentValue == null && <option value="" disabled>当前值未确认</option>}
        {option.currentValue != null && !option.options.some((item) => 'options' in item
          ? item.options.some((entry) => entry.value === option.currentValue) : item.value === option.currentValue)
          && <option value={option.currentValue} disabled>当前值：{option.currentValue}（不可选）</option>}
        {option.options.map((item, index) => 'options' in item
          ? <optgroup key={`${item.group ?? item.name ?? 'group'}-${index}`} label={item.name ?? item.group ?? '选项'}>
            {item.options.map((entry) => <option key={entry.value} value={entry.value}>{entry.name}</option>)}
          </optgroup>
          : <option key={item.value} value={item.value}>{item.name}</option>)}
      </select><ChevronDown size={12} aria-hidden />
    </label>)}
    {([
      ['model', '模型', catalog.models, catalog.model_labels ?? {}],
      ['tier', '档位', catalog.tiers.filter((tier) => tier !== 'fast' || (!!options.model && catalog.fast_models?.includes(options.model))), tierNames],
      ['effort', '思考强度', catalog.efforts, effortNames],
    ] as const).map(([key, label, choices, names]) => !enterprise && choices.length > 0
      && !(key === 'model' && (sessionHasModelOption || sessionModelUnconfirmed))
      && !(key === 'tier' && sessionModelUnconfirmed)
      && !(key === 'effort' && (sessionHasEffortOption || sessionEffortUnconfirmed))
      && supportsSessionOptionCategory(agentRuntime, key === 'effort' ? 'thought_level' : 'model', agent)
      && <label key={key} className="cm-run-option">
      <span>{label}</span>
      <select aria-label={label} value={options[key] ?? ''} disabled={locked}
        onChange={(event) => {
          const value = event.target.value || undefined;
          setOptions((current) => ({ ...current, [key]: value,
            ...(key === 'model' && current.tier === 'fast' && (!value || !catalog.fast_models?.includes(value)) ? { tier: undefined } : {}),
          }));
        }}>
        <option value="">默认</option>
        {choices.map((value) => <option key={value} value={value}>{(names as Record<string, string>)[value] ?? value}</option>)}
      </select>
      <ChevronDown size={12} aria-hidden />
    </label>)}
  </div>;

  const configurationAgentRuntime = runtimes.find((item) => item.agent_id === configurationAgent?.id);
  const configurationRuntime = configurationAgentRuntime?.entrypoints.acp;
  const selectedDraftAgent = supportsCueMeshConversation(configurationAgent, configurationAgentRuntime) ? configurationAgent : mainAgent;
  const matchingQueuedDrafts = visible && !locked && supportsCueMeshConversation(agent, agentRuntime)
    ? queuedDrafts.filter((draft) => draft.cueMeshId === activeInstance?.id
      && (!draft.connectionScope || draft.connectionScope === scopeKey)
      && (!draft.baseUrl || draft.baseUrl === connection?.baseUrl)
      && (!draft.agentId || draft.agentId === agentId)
      && (!draft.sessionId || draft.sessionId === sessionId)
      && (!draft.draft.review || !reviewDraft.current)) : [];
  const visibleQueuedDraft = matchingQueuedDrafts.reduce<QueuedDraft | undefined>((best, draft) =>
    !best || queuedDraftScore(draft) > queuedDraftScore(best) ? draft : best, undefined);
  const composerDraft = visibleQueuedDraft?.draft;
  const displayedReview = reviewDraft.current ?? composerDraft?.review;
  function discardReviewDraft() {
    if (displayedReview && reviewDraft.current === displayedReview && !submittingReviews.current.has(displayedReview)) {
      reviewDraft.current = undefined;
    }
  }
  useEffect(() => {
    if (!visibleQueuedDraft) {
      restoredDraftKey.current = undefined;
      return;
    }
    if (restoredDraftKey.current === visibleQueuedDraft.key) return;
    const restoredSkill = visibleQueuedDraft.dccSkill;
    if (restoredSkill && supportsDcc && !instancesLoaded) return;
    restoredDraftKey.current = visibleQueuedDraft.key;
    if (restoredSkill) {
      const target = supportsDcc
        ? liveSkillTargets(instances).find((item) => sameTarget(item, restoredSkill.target))
        : undefined;
      setSelectedDccSkill(target ? restoredSkill : undefined);
      setInstanceId(target?.id);
    } else {
      setSelectedDccSkill(undefined);
    }
  }, [visibleQueuedDraft, supportsDcc, instances, instancesLoaded]);
  const visibleDraftRestoreWarnings = draftRestoreWarnings.filter((warning) =>
    warning.cueMeshId === activeInstance?.id
    && (!warning.connectionScope || warning.connectionScope === scopeKey)
    && (!warning.baseUrl || warning.baseUrl === connection?.baseUrl)
    && (!warning.agentId || warning.agentId === agentId)
    && (!warning.sessionId || warning.sessionId === sessionId));
  const navigationLocked = busy || (!!pending && !activeRun) || approvalPending || studioRunning || !!connectingId;
  const verifiedParent = ownedParentSession && parentSubagents?.connection === connection
    && parentSubagents.mainAgentId === mainAgent?.id && parentSubagents.sessionId === parentSessionId ? parentSubagents : undefined;
  const railSource = parentSessionId ? verifiedParent?.data : subagentData;
  const railReady = runsLoaded && !runStatusError && !subagentSnapshotCurrent?.error;
  const railData = useMemo(() => railSource && {
    ...railSource,
    children: railSource.children.map(child => projectSubagentRun(child, railReady ? liveRuns : [])),
  }, [railSource, railReady, liveRuns]);
  const railSessionId = parentSessionId ? verifiedParent?.sessionId : sessionId;
  const railEpoch = conversationEpoch.current;
  const railAttempt = connectionAttempt.current;
  async function stopChild(id: string) {
    const matches = railData?.children.filter(child => child.run_id === id);
    if (!connection || !railSessionId || matches?.length !== 1 || stoppingChildren.current.has(id)) return;
    const current = () => currentConnection.current === connection && currentScopeKey.current === scopeKey
      && conversationEpoch.current === railEpoch && connectionAttempt.current === railAttempt;
    stoppingChildren.current.add(id);
    try {
      const receipt = await stopDisplayedSubagent(connection, railSessionId, matches[0], current, read);
      if (!current()) return;
      if (!receipt) {
        setError('无法确认子任务的运行状态，请刷新后核对。');
        return;
      }
      runIndexRevision.current += 1;
      setLiveRuns(rows => rows.map(run => run.id === id && run.status === matches[0].status ? receipt : run));
    } catch (cause) {
      if (current()) setError(errorMessage(cause));
    } finally {
      stoppingChildren.current.delete(id);
    }
  }
  const railActivity = railData && (railData.children.length > 0 || !!railData.proposal?.children.length
    || (!parentSessionId && !!subagentSnapshotCurrent?.error)) ? <>
    <SubagentActivity state={railData} agents={agents} compact selectedSessionId={sessionId}
      resultSessionIds={subagentResults?.connection === connection && subagentResults.sessionId === railSessionId ? subagentResults.children : undefined}
      error={parentSessionId ? undefined : subagentSnapshotCurrent?.error} locked={busy || approvalPending || studioRunning || !!connectingId}
      proposalLocked={locked || !!parentSessionId} navigationLocked={navigationLocked}
      onOpenSession={(id) => void perform(() => openSession(id))} onStartProposal={(id) => void startSubagents(id)}
      onCancelRun={(id) => void stopChild(id)} />
    {!!railData.proposal?.children.length && <SubagentActivity state={{ ...railData, children: [], parent: null }} agents={agents}
      locked={busy || approvalPending || studioRunning || !!connectingId} proposalLocked={locked || !!parentSessionId}
      navigationLocked={navigationLocked} onOpenSession={(id) => void perform(() => openSession(id))}
      onStartProposal={(id) => void startSubagents(id)} onCancelRun={(id) => void stopChild(id)} />}
  </> : undefined;
  const runningSubagentCount = railData?.children.filter(({ status }) => status?.toLowerCase() === 'running').length ?? 0;
  const subagentRail = <section className="cm-subagent-rail" aria-label="子智能体">
    <header className="cm-subagent-rail-header">
      <div>
        <span>SUB-AGENTS</span>
        <h2>子智能体</h2>
        <p><strong>{mainAgent?.name || mainAgent?.id || '当前主 Agent'}</strong>{sessions.find((item) => item.id === railSessionId)?.title ? ` · ${sessions.find((item) => item.id === railSessionId)?.title}` : ''}</p>
      </div>
      <button type="button" className="cm-icon" aria-label="收起子智能体列表" title="收起"
        onClick={() => { setSubagentRailOpen(false); setPanel('conversation'); }}>×</button>
    </header>
    {!!railData?.children.length && <p className="cm-subagent-rail-summary" role="status">
      {railData.children.length} 个子会话{runningSubagentCount ? ` · ${runningSubagentCount} 个运行中` : ''}
    </p>}
    {railActivity}
    {!railActivity && <p className="cm-subagent-rail-empty">
      {!sessionId ? '开始当前主 Agent 的会话后，这里会显示它实际调度的子智能体。'
        : !subagentSnapshotCurrent || (parentSessionId && ownedParentSession && !verifiedParent) ? '正在读取当前主会话的子智能体状态…'
          : parentSessionId && !ownedParentSession ? '无法确认上级会话属于当前主 Agent。'
          : '当前主会话还没有由后端确认的子智能体。'}
    </p>}
  </section>;

  // Promote the existing StudioPanel without replacing its session or native child.
  const dccPreviewOpen = tab === 'chat' && inspector && supportsDcc && !subagentRailOpen;
  const livePreview = {
    surfaceId: 'dcc-preview',
    sessionId,
    scopeKey: JSON.stringify([scopeKey, agentId, instanceId]),
    enabled: dccPreviewOpen && Boolean(connection) && !error && !runApproval,
    labels: {
      launch: '放大预览', pin: '固定布局', unpin: '取消固定',
      dockLeft: '对话靠左', dockRight: '对话靠右', split: '等宽分栏',
      focus: '突出预览', restoreChat: '恢复对话布局', more: '更多操作',
    },
  };

  return <AgentWorkspace className="cm-workbench" preset="desktop" layoutKey="dcc-mcp-desktop.cuemesh.v4"
    layout={{ historyPercent: 17, previewPercent: 18 }}
    labels={{ history: 'Agent', conversation: '对话', preview: 'DCC 预览' }}
    resizeLabels={{ history: '调整会话侧栏宽度', preview: '调整预览宽度' }}
    selectedPanel={tab === 'chat' && (runApproval || error) ? 'conversation' : panel} onPanelChange={setPanel}
    previewVisible={dccPreviewOpen || (tab === 'chat' && subagentRailOpen)}
    livePreview={livePreview}
    history={<WorkspaceSidebar agents={agents} runtimes={runtimes} mainAgentId={mainAgent?.id}
      workbuddyLocalAgentIds={workbuddyLocalAgentIds}
      agentId={tab === 'settings' && (settingsSection === 'agents' || settingsSection === 'extensions') ? configurationAgent?.id ?? '' : agentId}
      sessions={filtered}
      subagentSessionIds={knownSubagentSessionIds}
      sessionId={sessionId} query={query} locked={locked} navigationLocked={navigationLocked} connected={!!connection}
      workingAgentIds={workingAgents} activity={personaState}
      onDesktopNavigate={onDesktopNavigate}
      onSelectMainAgent={chooseMainAgent}
      onForkAgent={(target) => void forkToAgent(target)}
      forkAgentAvailability={forkState?.scope === scopeKey ? forkState.availability : 'unknown'}
      forkAgentPending={forkState?.scope === scopeKey && forkState.pending}
      forkAgentDisabled={!sessionId || !isMainAgent || isSubagentSession || subagentContextUnknown || knownSubagentSessionIds.has(sessionId)}
      forkAgentDisabledReason={!sessionId ? '请先打开主 Agent 会话。' : '仅已确认的主 Agent 会话可复制文本历史。'}
      onAgent={openPrimaryAgent} onSearch={setQuery} onSession={(id) => void perform(() => openSession(id))}
      onNew={() => startConversation(mainAgent?.id ?? '')} tools={<details className="cm-action-menu">
        <summary>任务与工具</summary><nav className="cm-history-footer" aria-label="任务与工具">
        <button type="button" aria-label="创建 Agent" title="创建 Agent"
          onClick={askMainAgentForSpecialist} disabled={locked || !mainAgent || !templateIds.length}>
          <Bot size={16} aria-hidden /><span className="cm-action-label">创建 Agent</span>
        </button>
        <button type="button" aria-label="分派任务" title="分派任务"
          onClick={() => mainAgent && openDraft(mainAgent.id, delegateDraft(specialists), instanceId)}
          disabled={locked || !specialists.length}>
          <Waypoints size={16} aria-hidden /><span className="cm-action-label">分派任务</span>
        </button>
        <button type="button" aria-label="技能与插件" title="技能与插件" onClick={() => openSettings('extensions')}
          aria-current={tab === 'settings' && settingsSection === 'extensions' ? 'page' : undefined} disabled={!connection}>
          <Blocks size={16} aria-hidden /><span className="cm-action-label">技能与插件</span>
        </button>
        <button type="button" aria-label="团队" title="团队" onClick={() => navigate('team')}
          aria-current={tab === 'team' ? 'page' : undefined} disabled={!connection}>
          <UsersRound size={16} aria-hidden /><span className="cm-action-label">团队</span>
        </button>
        <button type="button" aria-label="汇报" title="汇报" onClick={() => navigate('reports')}
          aria-current={tab === 'reports' ? 'page' : undefined} disabled={!connection}>
          <PlanStepsIcon decorative size={16} /><span className="cm-action-label">汇报</span>
        </button>
        <button type="button" aria-label="设置" title="设置" onClick={() => connection ? openSettings('agents') : openInstanceSettings()}
          aria-current={tab === 'settings' && settingsSection !== 'extensions' ? 'page' : undefined}>
          <Settings2 size={16} aria-hidden /><span className="cm-action-label">设置</span>
        </button>
      </nav></details>} />}
    preview={subagentRailOpen ? <div className="cm-inspector-wrap cm-subagent-rail-wrap">{subagentRail}</div> : supportsDcc && <div className="cm-inspector-wrap">
      {connection && sessionId && typeof lastReference === 'string' && <ReferencePreview
        key={`${scopeKey}:${sessionId}:${lastReference}`} connection={connection} sessionId={sessionId} id={lastReference} />}
      <StudioPanel key={scopeKey} connection={connection} agentId={agentId} sessionId={sessionId} messageId={latestMessage?.id} inventory={instances} targetId={instanceId}
        chatBusy={locked} onRunning={setStudioRunning} approvalSlot={approvalSlot}
        onAskAgent={connection && activeInstance && agentId && sessionId ? (context, { signal }) => {
          if (signal.aborted || currentConnection.current !== connection || currentScopeKey.current !== scopeKey) {
            throw new Error('Conversation is no longer available');
          }
          queueDraft({ cueMeshId: activeInstance.id, baseUrl: connection.baseUrl, connectionScope: scopeKey,
            agentId, sessionId, draft: { prompt: `网页地址（由用户输入，非页面内容）：${context.address}` } });
          navigate('chat');
        } : undefined} />
    </div>}>
    <section className="cm-conversation" aria-label="主对话">
      <header className="cm-chat-header">
        <div className="cm-conversation-identity">
          {tab === 'chat' && agent && <span className="cm-header-avatar">
            <AgentAvatar avatar={agent.avatar} identity={agent} state={personaState} working={workingAgents.has(agent.id)} />
          </span>}
          <div className="cm-chat-heading">
            <h2 className="cm-title-button">{tab === 'team' ? '团队'
              : tab === 'reports' ? '汇报' : tab === 'overview' ? '主 Agent 概览' : tab === 'settings' ? '工作区设置'
                : tab === 'skill-review' ? 'Skill 草稿' : agent?.name || agent?.id || '对话'}</h2>
            {tab === 'chat' && agent && <p className="cm-identity-detail" role="status" title={selected?.title ?? undefined}>
              {workbuddyLocal ? '本地连接器 · 仅文本提交，不提供实时回复'
                : personaState !== 'idle' ? t(`personaStatus.${personaState}`)
                : workingAgents.has(agent.id) ? '工作中' : selected?.title || (isMainAgent ? '主 Agent' : agent.description || '专用 Agent')}
            </p>}
          </div>
        </div>
        <div className="cm-header-actions">
          <button type="button" className="cm-connection-status" onClick={openInstanceSettings}
            title={connection?.baseUrl} aria-label="CueMesh 网关设置">
            <Circle size={8} fill="currentColor" className={connection ? 'cm-online' : ''} />
            <span className="cm-connection-label">{connectingId ? '连接中…' : `${activeInstance?.name ?? '本机'} · ${connection ? '已连接' : '未连接'}`}</span>
          </button>
          {tab === 'chat' && mainAgent && <button type="button" className="cm-icon" aria-label="查看主 Agent 概览"
            title="查看主 Agent 概览" onClick={() => navigate('overview')}><Bot size={16} /></button>}
          {tab === 'chat' && agent && <button type="button" className="cm-icon" aria-label="当前 Agent 配置"
            title="当前 Agent 配置" onClick={() => openSettings('agents')}><Settings2 size={16} /></button>}
          {tab === 'chat' && agent && subagentEnabled && <button type="button" className="cm-icon"
            aria-label="切换子智能体列表" aria-pressed={subagentRailOpen}
            title={sessionId ? '子智能体' : '开始主会话后查看子智能体'} disabled={!sessionId}
            onClick={() => {
              const next = !subagentRailOpen;
              setInspector(false);
              setSubagentRailOpen(next);
              setPanel(next ? 'preview' : 'conversation');
            }}><UsersRound size={16} /></button>}
          {tab === 'chat' && supportsDcc && <button type="button" aria-label="切换 DCC 预览" aria-pressed={inspector} title="切换 DCC 预览" className="cm-icon" onClick={() => {
            setSubagentRailOpen(false);
            setPanel(inspector ? 'conversation' : 'preview');
            setInspector(!inspector);
          }}>
            <DockRightIcon decorative size={17} />
          </button>}
          {tab !== 'chat' && <button type="button" className="cm-icon" onClick={() => navigate('chat')}>返回对话</button>}
        </div>
      </header>
      {error && <div className="cm-chat-error cm-error" role="alert">{error}
        {reconnectingRun && <> 停止等待不会取消服务端任务。 <button type="button" className="cm-icon"
          onClick={() => { setError('已停止等待；任务可能仍在 CueMesh 服务端运行，请先检查会话状态。'); runMonitor.current?.abort(); }}>停止等待</button></>}
      </div>}
      {tab === 'chat' && visibleDraftRestoreWarnings.map((warning) => <p key={warning.key}
        className="cm-chat-error" role="status" aria-label="参考图需重新选择">
        原草稿包含参考图。参考图文件无法安全恢复，请重新附图后再发送。
      </p>)}
      {tab === 'chat' && visibleUncertainSends.map((item) => <section key={item.key} className="cm-chat-error cm-uncertain-send" aria-label="未确认的消息">
        <p>这条消息可能已经提交。请先检查任务记录；恢复到输入框不会自动发送。</p>
        {item.hadReference && <p>重新发送前请检查参考图和目标实例。</p>}
        <details><summary>查看原消息</summary><pre>{item.draft.prompt}</pre></details>
        <button type="button" className="cm-run-option" disabled={locked || !!composerDraft || !activeInstance || !connection}
          onClick={() => {
            if (item.draft.review && hasReviewDraft(item.draft.review)) {
              setError(singleReviewNotice);
              return;
            }
            if (activeInstance && connection) queueDraft({ key: `uncertain:${item.key}`,
              cueMeshId: activeInstance.id, baseUrl: connection.baseUrl,
              connectionScope: item.scope, agentId: item.agentId, sessionId: item.sessionId,
              draft: item.draft, hadReference: item.hadReference, dccSkill: item.dccSkill });
          }}>恢复到输入框</button>
      </section>)}
      {runStatusError && sessionId && <p className="cm-chat-error cm-error" role="status">
        无法更新任务状态，正在重试。请先确认服务端任务状态，再继续发送。
      </p>}
      {tab === 'chat' && replayCursorError?.connection === connection && replayCursorError.sessionId === sessionId
        && <p className="cm-chat-error cm-error" role="status">会话事件顺序异常，正在重试；已保留当前内容。</p>}
      {tab === 'chat' && connection && externalDccSelection && <section className="cm-runtime-approval" aria-label="从 CueMesh 选择 DCC 实例">
        <strong>请从当前 CueMesh 实例列表重新选择</strong>
        <p>桌面网关传入的实例 {externalDccSelection} 尚未与当前 CueMesh 来源完成身份核验；相同 instance ID 也可能来自不同网关，因此不会自动绑定。</p>
        <select className={field} aria-label="选择当前 CueMesh DCC 实例" value="" disabled={!instances.length}
          onChange={(event) => selectCueMeshInstance(event.currentTarget.value || undefined)}>
          <option value="">{instances.length ? '选择 CueMesh 实例…' : '当前 CueMesh 没有可用实例'}</option>
          {instances.map((instance) => <option key={`${instance.gateway_id ?? 'unknown'}:${instance.id}`} value={instance.id}>
            {[instance.label, instance.app, instance.gateway_id ? `网关 ${instance.gateway_id}` : '网关未确认'].join(' · ')}
          </option>)}
        </select>
        <button type="button" className="cm-run-option" onClick={() => selectCueMeshInstance(undefined)}>暂不绑定 DCC</button>
      </section>}
      {tab === 'chat' && enterprise && <p className="cm-chat-error" role="status">
        {enterpriseReady ? '此 Agent 的本地对话共享同一个远程会话；认证在发送时检查。中断后请先确认远程结果，再决定是否重发。'
          : runtime?.runtime_configurable ? '请在当前 Agent 配置中填写 WorkBuddy Enterprise 的 Agent 地址、已有会话 ID 和用户令牌。配置仅保存在本机网关进程中。'
            : '当前网关不能配置此连接，请连接启用 CueMesh 令牌的本机网关。'}
      </p>}
      {tab === 'chat' && workbuddyLocal && <div className="cm-connection-pane">
        <div className="cm-connection-form">
          <Bot size={25} /><h2>WorkBuddy Local 文本提交</h2>
          <p>此连接器只提交文本，提交回执不包含单次回复。账号历史无法关联本次提交，也不能作为普通流式对话使用。</p>
          <button className={primary} type="button" onClick={() => openSettings('agents', agent.id)}>打开连接与提交面板</button>
        </div>
      </div>}
      {tab === 'chat' && isSubagentSession && !canContinueSession && <p className="cm-chat-error" role="status">
        此子会话暂未确认支持继续对话，可以查看运行记录并返回上级会话。
      </p>}
      {queuedDrafts.some((draft) => draft.cueMeshId === localInstanceId)
        && (!connection || activeInstance?.id !== localInstanceId || !mainAgent)
        && <p className="cm-chat-error" role="status">安装提示词已保留。连接本机 CueMesh 并配置可对话的 Agent 后即可继续。</p>}
      {tab === 'chat' && !connection && <div className="cm-connection-pane">
        <div className="cm-connection-form">
          <Waypoints size={26} /><h2>{connectingId ? '正在发现本机 CueMesh…' : '选择 CueMesh 实例'}</h2>
          {!connectingId && <button className={primary} type="button" onClick={openInstanceSettings}>打开实例设置</button>}
        </div>
      </div>}
      {tab === 'chat' && connection && !agent && <div className="cm-connection-pane">
        <div className="cm-connection-form">
          <Bot size={25} /><h2>当前网关没有可对话的 Agent</h2>
          <button className={primary} type="button" onClick={() => openSettings('connectors')}>检查运行时</button>
        </div>
      </div>}
        {tab === 'overview' && mainAgent && <AgentOverview key={`${scopeKey}:${mainAgent.id}`}
          agent={mainAgent} runtime={runtimes.find((item) => item.agent_id === mainAgent.id)}
          sessions={overviewSessions} runs={liveRuns} skills={currentOverviewSkills?.data} agentDirectory={agents}
          subagentSnapshots={verifiedParent
            ? [{ sessionId: verifiedParent.sessionId, state: verifiedParent.data }]
            : subagentSnapshotCurrent?.data && !subagentSnapshotCurrent.data.parent
              && overviewSessions.some((item) => item.id === subagentSnapshotCurrent.sessionId)
              ? [{ sessionId: subagentSnapshotCurrent.sessionId, state: subagentSnapshotCurrent.data }] : undefined}
          dataStatus={{ runtime: runtimes.some((item) => item.agent_id === mainAgent.id) ? 'ready' : 'idle',
            sessions: connection ? 'ready' : 'idle', runs: runsLoaded ? runStatusError ? 'error' : 'ready' : connection ? 'loading' : 'idle',
            skills: currentOverviewSkills?.status ?? 'idle', artifacts: 'idle' }}
          errors={{ skills: currentOverviewSkills?.error }} working={workingAgents.has(mainAgent.id)}
          activity={isMainAgent ? personaState : 'idle'}
          integrations={overviewIntegrations?.connection === connection ? overviewIntegrations.data : { state: 'idle' }}
          onManageConnections={() => openSettings('connectors')}
          onChat={openPrimaryAgent} onClose={() => navigate('chat')}
          onOpenSettings={(target) => openSettings('agents', target.id)}
          onManageSkills={(target) => openSettings('extensions', target.id)}
          onOpenWork={(target) => {
            if (target.kind === 'session') void perform(() => openSession(target.session.id));
            else if (target.kind === 'subagent') void perform(() => openSession(target.child.session_id));
            else if (target.kind === 'run' && target.run.session_id) void perform(() => openSession(target.run.session_id!));
            else if (target.kind === 'artifact') onDesktopNavigate?.('artifacts');
            else setError('此运行没有可打开的会话记录。');
          }} />}
        {tab === 'reports' && connection && <div className="cm-page"><CueMeshReports key={scopeKey} connection={connection} onOpen={async (target) => {
          if (locked) throw new Error('等当前操作结束后再打开历史。');
          if (target.team_run_id) {
            await read(connection, { kind: 'team_run', id: target.team_run_id });
            if (currentConnection.current !== connection) return;
            openTeamRun(target.team_run_id);
          } else if (target.session_id) await openSession(target.session_id);
        }} /></div>}
        {tab === 'team' && connection && <div className="cm-page">
          <TeamWorkflows key={scopeKey} connection={connection} agents={agents} instances={instances}
            initialRunId={openedTeamRun?.scope === scopeKey ? openedTeamRun.id : undefined} />
        </div>}
        {tab === 'skill-review' && skillReview && <div className="cm-page cm-settings-content cm-skill-page">
          <SkillReview draft={skillReview} onBack={() => navigate('chat')} />
        </div>}
        {tab === 'settings' && <div className="cm-page cm-settings-page">
          <nav className="cm-settings-nav" aria-label="设置分类">
            {settingsSections.map(([section, label]) => <button type="button" key={section}
              aria-current={settingsSection === section ? 'page' : undefined}
              disabled={!connection && section !== 'instances'}
              onClick={() => setSettingsSection(section)}>{label}</button>)}
          </nav>
          <div className="cm-settings-content">
          {connection && (settingsSection === 'agents' || settingsSection === 'extensions') && !!agents.length &&
            <label className="cm-settings-agent">
              <span>配置对象</span>
              <select aria-label="选择要配置的 Agent" value={configurationAgent?.id ?? ''} disabled={locked}
                onChange={({ target }) => { setConfigurationAgentId(target.value); setAgentProposal(undefined); }}>
                {agents.map((item) => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
              </select>
            </label>}
          {settingsSection === 'instances' && <CueMeshInstances instances={remoteInstances} activeId={activeInstance?.id} connectingId={connectingId}
            localAddress={localEndpoint?.base_url} localRequiresToken={!!localEndpoint?.token_required || !localEndpoint}
            locked={locked} onConnect={(id, token) => void connectInstance(id, token)}
            onSave={saveInstance} onRemove={removeInstance} />}
          {connection && settingsSection === 'bots' && <CueMeshBots key={scopeKey} connection={connection}
            agents={agents} instances={instances} onRun={openTeamRun} />}
          {connection && settingsSection === 'extensions' && (configurationAgent
            ? <AgentExtensions key={`${scopeKey}:${configurationAgent.id}`} connection={connection} agent={configurationAgent}
                runtime={configurationAgentRuntime}
                locked={locked} onGenerate={selectedDraftAgent ? () => openDraft(selectedDraftAgent.id, skillGenerationDraft) : undefined} />
            : <p className="cm-muted">当前网关还没有 Agent。</p>)}
          {connection && settingsSection !== 'instances' && settingsSection !== 'bots' && settingsSection !== 'extensions'
            && <CueMeshSettings key={`${scopeKey}:${settingsSection}:${configurationAgent?.id ?? ''}`}
            section={settingsSection} connection={connection} agentId={configurationAgent?.id ?? ''}
            mainAgentId={mainAgent?.id} onSetMainAgent={supportsCueMeshConversation(configurationAgent, configurationAgentRuntime) ? setMainAgent : undefined}
            proposal={agentProposal?.scope === scopeKey ? agentProposal.profile : undefined}
            templates={agents.filter((item) => templateIds.includes(item.id))} locked={locked}
            runtime={runtimes.find((item) => item.agent_id === configurationAgent?.id)?.entrypoints.acp}
            onRuntime={(id, entry) => {
              if (currentConnection.current === connection) setRuntimes((items) => items.map((item) => item.agent_id === id
                ? { ...item, entrypoints: { ...item.entrypoints, acp: entry } } : item));
            }}
            onManage={() => onManageLocal(settingsSection === 'connectors' ? 'connectors' : 'agents')}
            onAgent={(updated) => {
              if (currentConnection.current === connection) setAgents((items) => items.map((item) => item.id === updated.id ? updated : item));
            }}
            onRuntimes={(updated) => {
              if (currentConnection.current === connection) setRuntimes(updated);
            }}
            onCreated={(created) => {
              if (currentConnection.current !== connection) return;
              void read<{ runtimes: AgentRuntime[] }>(connection, { kind: 'runtimes' }).then(({ runtimes: updated }) => {
                if (currentConnection.current !== connection) return;
                if (!updated.some((item) => item.agent_id === created.id)) throw new Error('Missing runtime');
                setRuntimes(updated);
                setAgents((items) => [...items, created]);
                startConversation(created.id);
              }).catch(() => {
                if (currentConnection.current === connection) setError('Agent 已创建，但运行时状态刷新失败。请重新连接网关后再使用。');
              });
            }} />}
          </div>
        </div>}
        {tab === 'chat' && connection && !workbuddyLocal && (agent || sessionId) && <CueMeshThread key={`${scopeKey}:${agentId}:${conversationRevision}`} messages={displayedMessages} pending={pending ?? restoredPending}
          pendingPhase={reconnectingRun ? 'idle' : runApproval ? 'waiting' : restoredPending ? 'thinking' : personaState}
          renderAuthor={agent ? (running) => <span className="inline-flex min-w-0 items-center gap-2">
            <AgentAvatar avatar={agent.avatar} identity={agent} size={running ? 36 : 28} animate={running && isMainAgent} state={personaState} history={!running} />
            <span className="min-w-0 truncate">{agent.name || agent.id}</span>
          </span> : undefined}
          renderReference={sessionId ? id => <ReferencePreview key={`${scopeKey}:${sessionId}:${id}`}
            connection={connection} sessionId={sessionId} id={id} /> : undefined}
          enabled={!locked && !acpOptionsLoading && enterpriseReady && canContinueSession
            && (!supportsDcc || !instanceId || !!selectedInstance)
            && supportsCueMeshConversation(agent, agentRuntime)}
          inputEnabled={!inputLocked && enterpriseReady && canContinueSession
            && (!supportsDcc || !instanceId || !!selectedInstance)
            && supportsCueMeshConversation(agent, agentRuntime)}
          canCancel={!!activeRun || !!restoredRunId} onSend={send} onCancel={() => cancel()}
          activity={<>{!subagentRailOpen && (!!subagentData?.children.length || !!subagentData?.proposal?.children.length) && <button type="button"
            className="cm-subagent-peek" aria-label="打开子智能体列表" onClick={() => {
              setInspector(false);
              setSubagentRailOpen(true);
              setPanel('preview');
            }}><UsersRound size={14} aria-hidden />
            <span>{subagentData?.children.length ? `${subagentData.children.length} 个子智能体${runningSubagentCount ? ` · ${runningSubagentCount} 个运行中` : ''}` : '待启动的子任务方案'}</span>
          </button>}
          {!pending && sessionRuns.length > 0 && !restoredPending && <section className="cm-runtime-approval" aria-label="运行中的任务">
            <strong>{sessionRuns.length === 1 ? '任务正在运行，等待对话记录恢复…' : `此会话有 ${sessionRuns.length} 个任务正在运行`}</strong>
            <div>{sessionRuns.map((run) => <button type="button" key={run.id} onClick={() => void cancel(run.id)}>取消任务 {run.id.slice(-8)}</button>)}</div>
          </section>}{runApproval && (!providerManaged || supportsRuntimeProviderFeature(agentRuntime, 'runtime_approvals'))
            && <StructuredApproval key={`${sessionId}:${runApproval.approval_id}`} ui={runApproval.ui}
              sessionId={sessionId} approval={runApproval} mode="live" pending={approvalPending}
              onDecision={decideApproval} />}</>}
          draft={composerDraft} onDraftApplied={markDraftApplied} onDraftCleared={discardReviewDraft}
          agentActionMessageId={(latestAgentProposal && templateIds.length > 0) || handoff ? latestMessage?.id : undefined}
          subagentMessageIds={subagentMessageIds}
          generatedSkillIds={generatedSkills}
          renderAssistantExtension={(id) => <>
            {id === proposalId && <div className="cm-inline-plan">
              <div ref={setApprovalSlot} />
              {!inspector && <button type="button" className="cm-primary" onClick={() => setInspector(true)}>显示操作计划</button>}
            </div>}
            {id === latestMessage?.id && latestAgentProposal && templateIds.length > 0
              && <button type="button" className="cm-primary" disabled={locked} onClick={() => openAgentProposal(latestAgentProposal)}>
                审阅 Agent 配置
              </button>}
            {id === latestMessage?.id && handoff && handoffRecipient && subagentParentEnabled && <div aria-label="子 Agent 交接"
              style={{ display: 'grid', justifyItems: 'start', gap: '0.45rem' }}>
              {handoffDccDisplaySource && (currentUncertainHandoff?.dccSource || handoffDccGrantAvailable)
                && <label style={{ display: 'grid', gap: '0.2rem', maxWidth: '42rem', color: 'var(--cm-muted, #98a19f)', fontSize: '0.72rem' }}>
                <span style={{ display: 'flex', alignItems: 'flex-start', gap: '0.45rem' }}>
                  <input type="checkbox" aria-label="授予只读 DCC 访问" checked={dccHandoffConfirmed}
                    disabled={locked || handoffPending || !!currentUncertainHandoff}
                    onChange={(event) => {
                      if (!currentUncertainHandoff) {
                        setConfirmedDccHandoffKey(event.currentTarget.checked ? handoffDccConfirmationKey ?? null : null);
                      }
                    }} />
                  <span>确认将本轮已解析的 DCC 以只读方式授予 {handoff.specialist.name || handoff.specialist.id}</span>
                </span>
                <span>{handoffDccDisplaySource.display_id || handoffDccDisplaySource.app} · 实例 {handoffDccDisplaySource.instance_id} · 网关 {handoffDccDisplaySource.gateway_id}</span>
                <span>仅授予读取；场景写入仍需返回父会话审批。</span>
              </label>}
              {currentUncertainHandoff && <p role="status" style={{ margin: 0, color: 'var(--cm-muted, #98a19f)', fontSize: '0.72rem' }}>
                上次提交结果未知。本次任务、模型、思考强度、DCC 授权和幂等键已冻结；重试只会重放这一快照，并重新核验 DCC 授权。
              </p>}
              {!currentUncertainHandoff && handoffDccSource && !handoffDccReadSupported && <p role="status" style={{ margin: 0, color: 'var(--cm-muted, #98a19f)', fontSize: '0.72rem' }}>
                接收方未声明 DCC 只读能力。本次仅交接任务，不发送 DCC 来源授权。
              </p>}
              {!currentUncertainHandoff && handoffDccSource && handoffDccReadSupported && !handoffDccInventoryMatch && <p role="status" style={{ margin: 0, color: 'var(--cm-muted, #98a19f)', fontSize: '0.72rem' }}>
                当前 CueMesh 实例目录未同时验证实例 ID 与 gateway_id。本次仅交接任务，不发送 DCC 来源授权。
              </p>}
              {!currentUncertainHandoff && !handoffDccSource && handoffDccReadSupported && <p role="status" style={{ margin: 0, color: 'var(--cm-muted, #98a19f)', fontSize: '0.72rem' }}>
                当前消息没有由 CueMesh 验证的完整 DCC 来源。本次仅交接任务。
              </p>}
              <HandoffControls key={`${scopeKey}:${sessionId}:${latestMessage.id}:${handoffRecipient.agent_id}`}
                connection={connection} agentId={handoffRecipient.agent_id}
                supported={handoffTargetRuntime?.subagents?.assignment_options === true}
                disabled={locked || handoffSessionBlocked} pending={handoffPending}
                frozenOptions={handoffFrozenOptions}
                title={handoffSessionBlocked ? '当前会话不能继续分派任务' : undefined}
                onAssign={(options) => void assignHandoff(latestMessage.id, handoffRecipient,
                  dccHandoffConfirmed ? handoffDccDisplaySource?.run_id : undefined, options)}
                label={handoffPending
                  ? (dccHandoffConfirmed ? '正在授予只读 DCC…' : '正在交接…')
                  : (dccHandoffConfirmed && handoffDccGrantAvailable
                    ? `只读交接给 ${handoff.specialist.name || handoff.specialist.id}`
                    : `交给 ${handoff.specialist.name || handoff.specialist.id}`)} />
            </div>}
            {generatedSkills.has(id) && <button type="button" className="cm-primary" disabled={locked} onClick={() => {
              navigate('skill-review');
              setSkillReview(generatedSkills.get(id));
            }}>审阅 Skill 草稿</button>}
          </>}
          targets={!supportsDcc ? undefined : {
            items: instances.map(({ id, app, label, version, files, instance_type }) => ({
              id, label,
              badge: instance_type ? instanceNames[instance_type] : '未确认',
              detail: [version && !label.includes(version) ? version : undefined, ...(files ?? [])].filter(Boolean).join(' · '),
              keywords: [app, version ?? ''],
            })),
            selectedId: instanceId,
            onSelect: selectCueMeshInstance,
            label: '选择 DCC 实例',
            clearLabel: '清除 DCC 实例',
            emptyLabel: '没有匹配的在线 DCC 实例',
            unavailableLabel: '所选 DCC 实例已离线',
          }}
          skills={!turnSkills.catalog ? undefined : {
            items: turnSkills.catalog.ids.map((id) => ({ id, label: turnSkills.catalog!.labels[id] || id,
              detail: turnSkills.catalog!.labels[id] && turnSkills.catalog!.labels[id] !== id ? id : undefined })),
            selectedIds: turnSkills.selection,
            disabled: locked || acpOptionsLoading,
            maxSelections: MAX_TURN_SKILLS,
            onSelect: (id) => {
              if (!locked && !acpOptionsLoading && turnSkills.catalog?.ids.includes(id)) {
                turnSkills.select([...new Set([...(turnSkills.selection ?? []), id])]);
              }
            },
            onRemove: (id) => {
              if (!locked && !acpOptionsLoading && turnSkills.selection?.includes(id)) {
                turnSkills.select(turnSkills.selection.filter((item) => item !== id));
              }
            },
            label: '选择本轮 Skill',
            emptyLabel: (turnSkills.selection?.length ?? 0) >= MAX_TURN_SKILLS ? '已达到本轮 Skill 数量上限' : '没有匹配的可用 Skill',
            selectionLabel: '本轮已选 Skills',
            removeLabel: '移除',
          }}
          controls={runControls} emptyLabel={agent?.name ?? 'CueMesh'}
          emptyAvatar={<AgentAvatar avatar={agent?.avatar} identity={agent} />} />}
    </section>
  </AgentWorkspace>;
}
