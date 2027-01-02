import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { listen } from '@tauri-apps/api/event';
import { DockRightIcon, FitViewIcon, TimelineBranchIcon } from '@auroraview/icons/ui';
import {
  AlertCircle,
  ArrowLeft,
  ArrowUp,
  Check,
  Copy,
  CornerDownLeft,
  FolderOpen,
  GitFork,
  Image as ImageIcon,
  Loader2,
  Pencil,
  RefreshCw,
  Repeat2,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import {
  AgentSessionInspectorPanel,
  AgentTurnScrubberRail,
  type AgentInspectorChange,
  type AgentInspectorPr,
  type AgentInspectorSource,
  type AgentInspectorSubagent,
  type AgentTurnScrubberItem,
} from '@auroraview/agent-ui/message-rich';
import { AgentWorkerEmblem } from '@auroraview/agent-ui/session-tree';
import { formatRelativeIso } from '../../api/assayClient';
import { ExternalActivityTrace } from './ExternalActivityTrace';
import { cuemeshClient } from '../../api/cuemeshClient';
import { linkedDcc } from '../../platform/linkedDcc';
import {
  continueExternalSessionViaCueMesh,
  createContinuationIdempotencyKey,
  ExternalContinueError,
  fetchLiveExternalSessionDetail,
  parsePromptOptionsAcceptedReceipt,
  resolveContinuePlanChecked,
  resolveContinuePlanLocal,
  resumeExternalSessionNative,
  sourceDisplayName,
  supportsNativeResumeProvider,
} from '../../api/externalSessionsClient';
import {
  isTauriRuntime,
  pickProjectFolderNative,
  revealPathInExplorer,
} from '../../api/workbenchCommands';
import {
  ExternalSourceIcon,
  externalSourceLabel,
  normalizeExternalSourceId,
} from '../../components/ExternalSourceIcon';
import {
  resolvePreviewableMediaUrl,
  RichMarkdown,
} from '../../components/RichMarkdown';
import {
  resolveExternalRefDraftKey,
  useExternalSessionsStore,
  type LocalContinuationTurn,
} from '../../stores/useExternalSessionsStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { resolveExecutionBackend } from '../../lib/modelCompatibility';
import type { CueMeshRuntimeEntry } from '../../types/workbench';
import type {
  ExternalResumeReceipt,
  LiveExternalImage,
  LiveExternalMessage,
  LiveExternalSessionSummary,
  LiveExternalSource,
  ResolvedContinuePlan,
  UncertainContinuationAttempt,
} from '../../types/externalSessions';
import type { Picture } from '../../vendor/conversation/images';
import './externalSessionTranscript.css';

const StudioFilePreview = lazy(() => import('./cuemesh/StudioFilePreview'));

type ExternalFileReference = {
  ownerId: string;
  session: LiveExternalSessionSummary;
  path: string;
};

function ExternalFileReferencePreview({ reference, onClose, chinese }: {
  reference: ExternalFileReference; onClose: () => void; chinese?: boolean;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { closeRef.current?.focus(); }, []);
  return <section data-testid="external-file-reference-preview" className="external-file-reference flex min-w-0 flex-col gap-1 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-4 py-2"
    aria-label={chinese ? '文件引用预览' : 'File reference preview'}
    onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
    <div className="flex min-w-0 items-start justify-between gap-2">
      <div className="min-w-0 text-[12px] font-medium [overflow-wrap:anywhere]">
        {reference.path}
      </div>
      <button ref={closeRef} type="button" aria-label={chinese ? '关闭文件预览' : 'Close file preview'}
        onClick={onClose} className="grid h-7 w-7 shrink-0 place-items-center rounded-md hover:bg-[var(--dcc-hover)]">
        <X size={13} />
      </button>
    </div>
    <p className="text-[11px] text-[var(--dcc-secondary)] [overflow-wrap:anywhere]">
      {externalSourceLabel(reference.session.source)} · {reference.session.title} · {reference.session.external_id}
      {reference.session.project_dir && ' · ' + reference.session.project_dir}
    </p>
    <p role="status" className="text-[12px] text-[var(--dcc-muted)] [overflow-wrap:anywhere]">
      {chinese ? '来源设备未确认，当前没有经过授权的文件预览能力。选择本机副本可只读查看，不会与原端文件自动关联。'
        : 'Source device unverified; no authorized file preview is available. Select a local copy for read-only viewing. It is not automatically associated with the original.'}
    </p>
    <div className="external-local-copy min-w-0 max-h-[30vh] overflow-auto">
      <Suspense fallback={<span role="status">{chinese ? '正在加载文件查看器…' : 'Loading file viewer…'}</span>}>
        <StudioFilePreview active textOnly pickLabel={chinese ? '选择本机代码 / 日志副本' : 'Choose local code / log copy'} />
      </Suspense>
    </div>
  </section>;
}

export function buildExternalContinuationRunContext(params: {
  session: LiveExternalSessionSummary;
  plan: ResolvedContinuePlan;
  projectDir?: string | null;
  gitBranch?: string | null;
}) {
  return {
    kind: 'other' as const,
    app: params.plan.target_backend,
    origin_source: 'desktop',
    attrs: {
      continuation_kind: 'external_continuation',
      continuation_mode: params.plan.mode,
      bidirectional: params.plan.bidirectional,
      external_source: normalizeExternalSourceId(params.session.source),
      external_session_id: params.session.external_id,
      external_title: params.session.title,
      target_backend: params.plan.target_backend,
      resume_command: params.session.resume_command ?? null,
      project_dir: params.projectDir || null,
      git_branch: params.gitBranch || null,
    },
  };
}

export function isValidImageDataUrl(raw: string): boolean {
  const comma = raw.indexOf(',');
  if (comma < 0) return false;
  const meta = raw.slice(0, comma).toLowerCase();
  const payload = raw.slice(comma + 1).trim();
  if (!meta.endsWith(';base64') || !payload || payload.length % 4 !== 0) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) return false;
  if (meta.startsWith('data:image/png;')) return payload.startsWith('iVBORw0KGgo');
  if (meta.startsWith('data:image/jpeg;') || meta.startsWith('data:image/jpg;')) {
    return payload.startsWith('/9j/');
  }
  if (meta.startsWith('data:image/webp;')) {
    if (payload.length < 16) return false;
    try {
      const binary = atob(payload.slice(0, 16));
      return (
        binary.length >= 12 &&
        binary.slice(0, 4) === 'RIFF' &&
        binary.slice(8, 12) === 'WEBP'
      );
    } catch {
      return false;
    }
  }
  if (meta.startsWith('data:image/gif;')) return payload.startsWith('R0lGOD');
  return false;
}

/**
 * Resolve a CueMesh agent_id compatible with `targetBackend`, or omit (`undefined`) when the
 * active/lead chat agent targets a different engine so CueMesh selects a compatible agent itself.
 */
export function resolveCompatibleAgentId(params: {
  targetBackend: string;
  activeAgentId?: string | null;
  leadAgentId?: string | null;
  cuemeshRuntimes?: ReadonlyArray<CueMeshRuntimeEntry>;
  runtimeConfigBackend?: string | null;
}): string | undefined {
  const candidates = Array.from(
    new Set(
      [params.activeAgentId, params.leadAgentId]
        .map((id) => (id ?? '').trim())
        .filter(Boolean),
    ),
  );
  if (candidates.length === 0) return undefined;
  const targetRaw = params.targetBackend.trim().toLowerCase();
  if (!targetRaw || targetRaw === 'cuemesh') return candidates[0];
  const targetNorm = normalizeExternalSourceId(targetRaw);
  for (const candidate of candidates) {
    const backend = resolveExecutionBackend({
      agentId: candidate,
      runtimes: params.cuemeshRuntimes,
      runtimeConfigBackend: params.runtimeConfigBackend,
    });
    if (backend && normalizeExternalSourceId(backend) === targetNorm) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Return true when an existing continuation attempt must block a new submit on the same session.
 */
export function isContinuationSubmitBlocked(
  attempt: UncertainContinuationAttempt | undefined,
  reuseIdempotencyKey?: string,
): 'recovering' | 'unresolved' | null {
  if (!attempt) return null;
  if (attempt.status === 'recovering') return 'recovering';
  if (attempt.status === 'unresolved' && !reuseIdempotencyKey) return 'unresolved';
  return null;
}

export interface PendingRetryPromptEntry {
  idempotencyKey: string;
  prompt: string;
}

/**
 * Return the in-memory prompt bound to `idempotencyKey`, never falling back to a draft
 * or a prompt belonging to a different continuation attempt.
 */
export function getPendingRetryPrompt(
  entry: PendingRetryPromptEntry | undefined,
  idempotencyKey: string,
): string | undefined {
  if (!entry || !idempotencyKey || entry.idempotencyKey !== idempotencyKey) return undefined;
  return entry.prompt;
}

/**
 * Check whether `current` still refers to the same continuation attempt before mutating
 * shared recovery state after an async boundary.
 */
export function isSameContinuationAttempt(
  current: UncertainContinuationAttempt | undefined,
  expected: Pick<UncertainContinuationAttempt, 'idempotencyKey' | 'runId'>,
): boolean {
  if (!current) return false;
  if (current.idempotencyKey !== expected.idempotencyKey) return false;
  if (expected.runId && current.runId !== expected.runId) return false;
  return true;
}

/**
 * Build the minimal continuation attempt record, preserving known `runId`,
 * `cuemeshSessionId`, and `createdAtIso` when retrying with the same idempotency key.
 */
export function buildContinuationAttemptBase(params: {
  idempotencyKey: string;
  mode: 'resume' | 'fork';
  targetBackend: string;
  agentId?: string;
  existingAttempt?: UncertainContinuationAttempt;
  isIdempotencyRetry: boolean;
  nowIso: string;
}): Omit<UncertainContinuationAttempt, 'status' | 'error'> {
  const preserve =
    params.isIdempotencyRetry &&
    params.existingAttempt?.idempotencyKey === params.idempotencyKey;
  const cuemeshSessionId = preserve ? params.existingAttempt?.cuemeshSessionId : undefined;
  const runId = preserve ? params.existingAttempt?.runId : undefined;
  const createdAtIso =
    preserve && params.existingAttempt?.createdAtIso
      ? params.existingAttempt.createdAtIso
      : params.nowIso;
  return {
    idempotencyKey: params.idempotencyKey,
    mode: params.mode,
    targetBackend: params.targetBackend,
    ...(params.agentId ? { agentId: params.agentId } : {}),
    ...(cuemeshSessionId ? { cuemeshSessionId } : {}),
    ...(runId ? { runId } : {}),
    createdAtIso,
  };
}

/**
 * Decide how to update shared uncertain state when a continuation POST fails.
 * A deterministic rejection on a same-key retry (e.g. HTTP 401) must preserve the
 * existing unresolved attempt and known run metadata rather than clearing them.
 */
export function resolveFailedContinuationAttempt(params: {
  attemptBase: Omit<UncertainContinuationAttempt, 'status' | 'error'>;
  isIdempotencyRetry: boolean;
  errorMessage: string;
  isUncertain: boolean;
  errorIdempotencyKey?: string;
}): {
  nextAttempt: UncertainContinuationAttempt | undefined;
  clearPendingPrompt: boolean;
} {
  if (params.isUncertain) {
    return {
      nextAttempt: {
        ...params.attemptBase,
        idempotencyKey: params.errorIdempotencyKey || params.attemptBase.idempotencyKey,
        status: 'unresolved',
        error: params.errorMessage,
      },
      clearPendingPrompt: false,
    };
  }
  if (params.isIdempotencyRetry) {
    return {
      nextAttempt: {
        ...params.attemptBase,
        status: 'unresolved',
        error: params.errorMessage,
      },
      clearPendingPrompt: false,
    };
  }
  return {
    nextAttempt: undefined,
    clearPendingPrompt: true,
  };
}

/**
 * Run read-only recovery for a known runId and discard the settled result or error if
 * the store's active attempt changed while `getRun` was in flight.
 */
export async function recoverContinuationIfOwned<TRun>(params: {
  attempt: UncertainContinuationAttempt;
  getCurrentAttempt: () => UncertainContinuationAttempt | undefined;
  setRecovering: (attempt: UncertainContinuationAttempt) => void;
  getRun: (runId: string) => Promise<TRun>;
  onOwnedRun: (run: TRun) => void;
  onOwnedError: (err: unknown) => void;
}): Promise<boolean> {
  if (!params.attempt.runId) return false;
  if (!isSameContinuationAttempt(params.getCurrentAttempt(), params.attempt)) {
    return false;
  }
  params.setRecovering({
    ...params.attempt,
    status: 'recovering',
  });
  try {
    const run = await params.getRun(params.attempt.runId);
    if (!isSameContinuationAttempt(params.getCurrentAttempt(), params.attempt)) {
      return false;
    }
    params.onOwnedRun(run);
    return true;
  } catch (err) {
    if (!isSameContinuationAttempt(params.getCurrentAttempt(), params.attempt)) {
      return false;
    }
    params.onOwnedError(err);
    return true;
  }
}

/**
 * Downgrade a detached `recovering` attempt to `unresolved` when the local watcher
 * stops on unmount, so remounting automatically performs read-only recovery instead
 * of keeping the session permanently locked.
 */
export function downgradeDetachedRecoveringAttempt(
  current: UncertainContinuationAttempt | undefined,
  runId: string,
): UncertainContinuationAttempt | null {
  if (!current || current.status !== 'recovering') return null;
  if (!runId || current.runId !== runId) return null;
  return {
    ...current,
    status: 'unresolved',
    error:
      current.error && !current.error.includes('streaming run status')
        ? current.error
        : '流式观察因视图切换中断（未自动重发），请恢复运行状态核查。',
  };
}

/**
 * Locate an existing assistant turn for a CueMesh run so recovery and cancellation
 * update it in place rather than appending duplicate bubbles.
 */
export function findAssistantTurnForRun(
  turns: ReadonlyArray<LocalContinuationTurn>,
  runId: string,
): LocalContinuationTurn | undefined {
  if (!runId) return undefined;
  return turns.find(
    (turn) =>
      turn.role === 'assistant' &&
      (turn.runId === runId || turn.id === `a-${runId}` || turn.id === `a-recover-${runId}`),
  );
}

/**
 * Build the assistant continuation message text on terminal run status without discarding
 * streamed partial output or `finalRun.error`.
 */
export function computeFinalContinuationTurnText(params: {
  previousText: string;
  streamedBody: string;
  status: 'completed' | 'cancelled' | 'failed';
  error?: string | null;
}): string {
  const streamed = params.streamedBody;
  if (params.status === 'completed') {
    return streamed || params.previousText;
  }
  if (params.status === 'cancelled') {
    return streamed || '已取消本次续聊运行。';
  }
  const errText = (params.error ?? '').trim() || '续聊运行失败。';
  return streamed ? `${streamed}\n\n${errText}` : `${params.previousText}\n\n${errText}`;
}

/** Format runtime-confirmed `prompt.options.accepted` receipt into a compact label list. */
export function formatResumeReceiptBadges(receipt?: ExternalResumeReceipt | null): string[] {
  if (!receipt) return [];
  const badges: string[] = [`provider=${receipt.provider}`];
  if (receipt.model) badges.push(`model=${receipt.model}`);
  if (receipt.effort) badges.push(`effort=${receipt.effort}`);
  if (receipt.cwd) badges.push(`cwd=${receipt.cwd}`);
  if (receipt.sandbox) badges.push(`sandbox=${receipt.sandbox}`);
  if (receipt.approval_policy) badges.push(`approval=${receipt.approval_policy}`);
  if (receipt.permission_mode) badges.push(`permission=${receipt.permission_mode}`);
  if (receipt.thread_id) badges.push(`thread=${receipt.thread_id}`);
  if (receipt.session_id) badges.push(`session=${receipt.session_id}`);
  if (receipt.turn_id) badges.push(`turn=${receipt.turn_id}`);
  if (receipt.resumed === true) badges.push('resumed=true');
  return badges;
}

/** Normalize external session images (data URLs, HTTP URLs, or local paths) into gallery pictures. */
export function normalizeExternalImagePictures(
  images?: readonly LiveExternalImage[] | null,
): Picture[] {
  if (!images?.length) return [];
  const out: Picture[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < images.length; i += 1) {
    const raw = (images[i]?.src || '').trim();
    if (!raw) continue;
    // A path or URL in a foreign transcript is not an authorized local image source.
    if (!isValidImageDataUrl(raw)) continue;
    const resolved = raw;
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    out.push({
      src: resolved,
      alt: (images[i]?.alt || '').trim() || `Image ${out.length + 1}`,
    });
  }
  return out;
}

/** Format elapsed turn duration between two ISO timestamps (e.g. 47s, 1m 42s, 7h 11m 34s). */
export function formatExternalTurnDuration(
  startIso?: string | null,
  endIso?: string | null,
): string | undefined {
  if (!startIso || !endIso) return undefined;
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return undefined;
  const deltaSec = Math.round((endMs - startMs) / 1000);
  if (deltaSec < 1 || deltaSec > 72 * 3600) return undefined;
  const hrs = Math.floor(deltaSec / 3600);
  const mins = Math.floor((deltaSec % 3600) / 60);
  const secs = deltaSec % 60;
  if (hrs > 0) return `${hrs}h ${mins}m ${secs}s`;
  if (mins > 0) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  return `${secs}s`;
}

function formatClockHhMm(iso?: string | null): string | null {
  if (!iso) return null;
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return null;
  return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
}

/** Extract deduplicated GitHub PR links referenced inside an external conversation. */
export function extractGithubPrLinks(
  messages: readonly LiveExternalMessage[],
): AgentInspectorPr[] {
  const seen = new Set<string>();
  const prs: AgentInspectorPr[] = [];
  const re = /https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d+)/gi;
  for (const msg of messages) {
    if (!msg.text) continue;
    for (const line of msg.text.split(/\r?\n/)) {
      re.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = re.exec(line)) !== null) {
        const url = match[0];
        const repo = match[1];
        const num = match[2];
        const key = `${repo.toLowerCase()}#${num}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const merged = /(?:merged|已合并)/i.test(line);
        const draft = /(?:draft|草稿)/i.test(line);
        prs.push({
          id: url,
          title: `${repo} #${num}`,
          status: merged ? 'merged' : draft ? 'draft' : 'open',
          url,
        });
      }
    }
  }
  return prs;
}

/** Build workspace changes, linked PRs, and related sub-agents for the session inspector panel. */
export function buildExternalSessionInspectorData(params: {
  activeSession: LiveExternalSessionSummary;
  activeMessages: readonly LiveExternalMessage[];
  sessions: readonly LiveExternalSessionSummary[];
  effectiveSpace: { spaceName: string; projectDir: string; gitBranch: string };
}): {
  parentSession: LiveExternalSessionSummary | null;
  relatedSubagents: LiveExternalSessionSummary[];
  changes: AgentInspectorChange[];
  prs: AgentInspectorPr[];
} {
  const { activeSession, activeMessages, sessions, effectiveSpace } = params;
  const parentSession = activeSession.parent_session_id
    ? (sessions.find(
        (s) =>
          s.external_id === activeSession.parent_session_id ||
          s.id === activeSession.parent_session_id,
      ) ?? null)
    : null;

  const rootExternalId = activeSession.parent_session_id || activeSession.external_id;
  const relatedSubagents = sessions
    .filter(
      (s) =>
        s.parent_session_id &&
        (s.parent_session_id === rootExternalId ||
          (parentSession && s.parent_session_id === parentSession.id)),
    )
    .sort((a, b) => (b.updated_epoch || 0) - (a.updated_epoch || 0));

  const changes: AgentInspectorChange[] = [];
  const seenChangeKeys = new Set<string>();
  const pushChange = (label: string, branch?: string | null, path?: string | null) => {
    const cleanLabel = label.trim();
    if (!cleanLabel) return;
    const key = `${cleanLabel.toLowerCase()}::${(branch || '').toLowerCase()}`;
    if (seenChangeKeys.has(key)) return;
    seenChangeKeys.add(key);
    changes.push({
      id: key,
      label: cleanLabel,
      branch: branch || undefined,
      path: path || undefined,
    });
  };

  if (effectiveSpace.spaceName || effectiveSpace.projectDir) {
    pushChange(
      effectiveSpace.spaceName ||
        effectiveSpace.projectDir.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() ||
        'Workspace',
      effectiveSpace.gitBranch,
      effectiveSpace.projectDir,
    );
  }
  for (const sub of relatedSubagents) {
    if (sub.space_name || sub.project_dir) {
      pushChange(
        sub.space_name ||
          (sub.project_dir || '').replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() ||
          '',
        sub.git_branch,
        sub.project_dir,
      );
    }
  }

  const prs = extractGithubPrLinks(activeMessages);
  return { parentSession, relatedSubagents, changes, prs };
}

const TARGET_ENGINES: Array<{ id: string; label: string }> = [
  { id: 'codex', label: 'Codex' },
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'codebuddy', label: 'CodeBuddy' },
  { id: 'workbuddy', label: 'WorkBuddy' },
  { id: 'cuemesh', label: 'CueMesh' },
];

export function SourceMiniBadge({
  source,
  showLiveDot = false,
  size = 15,
}: {
  source: LiveExternalSource;
  showLiveDot?: boolean;
  size?: number;
}) {
  return (
    <span
      data-external-source={normalizeExternalSourceId(source)}
      title={externalSourceLabel(source)}
      className="relative inline-flex shrink-0 items-center justify-center"
    >
      <ExternalSourceIcon source={source} size={size} />
      {showLiveDot && (
        <span className="absolute -bottom-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-[var(--dcc-pr-ready)] ring-1 ring-[var(--dcc-sidebar)]" />
      )}
    </span>
  );
}

interface SplitSubagentTabState {
  session: LiveExternalSessionSummary;
  messages: LiveExternalMessage[];
  loading: boolean;
  error: string | null;
}

interface NativeSyncProgressEvent {
  source: string;
  externalId: string;
  phase: 'started' | 'completed' | 'failed';
  transport: string;
  message: string;
}

interface NativeSessionSyncState {
  phase: 'syncing' | 'completed' | 'failed';
  transport?: string;
  pendingUserText?: string;
  message?: string;
  startedAtMs: number;
}

export function ExternalSessionLiveView({
  embeddedInSettings = false,
}: {
  embeddedInSettings?: boolean;
} = {}) {
  const { i18n } = useTranslation();
  const readOnly = linkedDcc() !== undefined;
  const chinese = i18n?.language?.startsWith('zh');
  const readOnlyHint = chinese
    ? '跨端会话在此面板中只读。用 @ 引用到主对话，再向当前 DCC 发送。'
    : 'External sessions are read-only here. Use @ to cite this session in the main chat, then send to the current DCC.';
  const citeLabel = chinese ? '引用到主对话' : 'Cite in main chat';
  const {
    sessions,
    activeSession,
    activeMessages,
    detailLoading,
    detailLoaded,
    detailError,
    localContinuations,
    uncertainContinuationsBySession,
    customSpaces,
    refreshSessions,
    openExternalSession,
    refreshActiveSession,
    closeExternalSession,
    appendLocalContinuation,
    updateLocalContinuation,
    setUncertainContinuation,
    updateSessionSpace,
    attachExternalRef,
  } = useExternalSessionsStore();
  const {
    cuemeshOnline,
    cuemeshRuntimes,
    runtimeConfig,
    activeAgentId,
    leadAgentId,
    refreshSessionsList,
    showToast,
    openFileInRightPane,
    openMediaInRightPane,
    openBrowserTab,
    triggerDccDeepLink,
    setLightboxImageUrl,
    captureBrowserImageToChat,
    setRailView,
  } = useWorkbenchStore();

  // Scope drafts, submission state, errors, and target engine strictly per external session ID.
  const [replyDraftsBySession, setReplyDraftsBySession] = useState<Record<string, string>>({});
  const [submittingBySession, setSubmittingBySession] = useState<Record<string, boolean>>({});
  const [submitErrorsBySession, setSubmitErrorsBySession] = useState<Record<string, string | null>>(
    {},
  );
  const [targetBackendBySession, setTargetBackendBySession] = useState<Record<string, string>>({});
  const [spaceEditing, setSpaceEditing] = useState(false);
  const [spaceNameInput, setSpaceNameInput] = useState('');
  const [spaceDirInput, setSpaceDirInput] = useState('');
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [fileReference, setFileReference] = useState<ExternalFileReference | null>(null);
  const [inspectorOverride, setInspectorOverride] = useState<boolean | null>(null);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [splitTabs, setSplitTabs] = useState<SplitSubagentTabState[]>([]);
  const [activeSplitId, setActiveSplitId] = useState<string | null>(null);
  const [nativeSyncBySession, setNativeSyncBySession] = useState<
    Record<string, NativeSessionSyncState>
  >({});

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const followTranscriptTail = useRef(true);
  const fileReferenceTrigger = useRef<HTMLElement | null>(null);
  const activeRunWatchersRef = useRef<
    Record<
      string,
      {
        runId: string;
        controller: AbortController;
        reason?: 'unmount' | 'replace' | 'user_cancel';
      }
    >
  >({});
  // Strictly in-memory only; never persisted to localStorage or disk.
  const pendingRetryPromptsRef = useRef<Record<string, PendingRetryPromptEntry>>({});
  const autoRecoveredRunsRef = useRef<Set<string>>(new Set());

  const clearPendingRetryPrompt = useCallback((key: string, idempotencyKey: string) => {
    if (pendingRetryPromptsRef.current[key]?.idempotencyKey === idempotencyKey) {
      delete pendingRetryPromptsRef.current[key];
    }
  }, []);

  const activeNativeSync = activeSession ? nativeSyncBySession[activeSession.id] : undefined;
  const activeUncertain = activeSession
    ? uncertainContinuationsBySession[activeSession.id]
    : undefined;

  useEffect(() => {
    const watchers = activeRunWatchersRef.current;
    return () => {
      for (const [key, entry] of Object.entries(watchers)) {
        entry.reason = 'unmount';
        entry.controller.abort();
        const store = useExternalSessionsStore.getState();
        const downgraded = downgradeDetachedRecoveringAttempt(
          store.uncertainContinuationsBySession[key],
          entry.runId,
        );
        if (downgraded) {
          store.setUncertainContinuation(key, downgraded);
        }
      }
    };
  }, []);

  // Close inline space editor and reset inspector toggle override when switching main sessions.
  useEffect(() => {
    setSpaceEditing(false);
    setInspectorOverride(null);
    setActiveTurnId(null);
    setFileReference(null);
    fileReferenceTrigger.current = null;
    followTranscriptTail.current = true;
  }, [activeSession?.id]);

  useEffect(() => {
    setFileReference(previous => previous && previous.session.id !== previous.ownerId &&
      previous.session.id !== activeSplitId ? null : previous);
  }, [activeSplitId]);

  // Listen for real native CLI bidirectional resume progress events (Codex / Claude / CodeBuddy).
  useEffect(() => {
    if (!isTauriRuntime()) return undefined;
    let mounted = true;
    const unlistenPromise = listen<NativeSyncProgressEvent>(
      'external-session://sync-progress',
      ({ payload }) => {
        if (!mounted || !payload?.externalId) return;
        const cur = useExternalSessionsStore.getState().activeSession;
        const matchingKey =
          cur && cur.external_id === payload.externalId
            ? cur.id
            : `ext:${payload.source}:${payload.externalId}`;
        setNativeSyncBySession((prev) => {
          const existing = prev[matchingKey];
          return {
            ...prev,
            [matchingKey]: {
              phase:
                payload.phase === 'completed'
                  ? 'completed'
                  : payload.phase === 'failed'
                    ? 'failed'
                    : 'syncing',
              transport: payload.transport,
              pendingUserText:
                payload.phase === 'completed' ? undefined : existing?.pendingUserText,
              message: payload.message,
              startedAtMs: existing?.startedAtMs ?? Date.now(),
            },
          };
        });
        if (payload.phase === 'completed') {
          void refreshActiveSession();
          void refreshSessions();
        } else if (payload.phase === 'failed') {
          showToast(payload.message || '原端双向同步失败');
        }
      },
    );
    return () => {
      mounted = false;
      void unlistenPromise.then((fn) => fn());
    };
  }, [refreshActiveSession, refreshSessions, showToast]);

  // Drop optimistic user bubble once the real JSONL transcript reflects it on disk.
  useEffect(() => {
    if (!activeSession || !activeNativeSync?.pendingUserText) return;
    const needle = activeNativeSync.pendingUserText.trim();
    if (!needle) return;
    const found = activeMessages.some(
      (m) => m.role === 'user' && m.text.trim() === needle,
    );
    if (found) {
      setNativeSyncBySession((prev) => {
        const existing = prev[activeSession.id];
        if (!existing) return prev;
        return {
          ...prev,
          [activeSession.id]: { ...existing, pendingUserText: undefined },
        };
      });
    }
  }, [activeSession, activeMessages, activeNativeSync?.pendingUserText]);

  // Live poll: accelerate to 1200ms burst refresh while native bidirectional resume is active.
  useEffect(() => {
    if (!activeSession) return;
    const burst = activeNativeSync?.phase === 'syncing';
    const intervalMs = burst ? 1200 : 6000;
    const timer = window.setInterval(() => {
      if (burst && Date.now() - (activeNativeSync?.startedAtMs ?? 0) > 120_000) {
        setNativeSyncBySession((prev) => {
          const cur = prev[activeSession.id];
          if (!cur || cur.phase !== 'syncing') return prev;
          return { ...prev, [activeSession.id]: { ...cur, phase: 'completed' } };
        });
      }
      void refreshActiveSession();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [
    activeSession?.id,
    activeNativeSync?.phase,
    activeNativeSync?.startedAtMs,
    refreshActiveSession,
  ]);

  const effectiveSpace = useMemo(() => {
    if (!activeSession) return { spaceName: '', projectDir: '', gitBranch: '' };
    const override = customSpaces[activeSession.id];
    if (override) {
      return {
        spaceName: override.spaceName,
        projectDir: override.projectDir,
        gitBranch: override.gitBranch || activeSession.git_branch || '',
      };
    }
    return {
      spaceName: activeSession.space_name || '',
      projectDir: activeSession.project_dir || '',
      gitBranch: activeSession.git_branch || '',
    };
  }, [activeSession, customSpaces]);

  const inspectorData = useMemo(() => {
    if (!activeSession) {
      return {
        parentSession: null,
        relatedSubagents: [] as LiveExternalSessionSummary[],
        changes: [] as AgentInspectorChange[],
        prs: [] as AgentInspectorPr[],
      };
    }
    return buildExternalSessionInspectorData({
      activeSession,
      activeMessages,
      sessions,
      effectiveSpace,
    });
  }, [activeSession, activeMessages, sessions, effectiveSpace]);

  const continuations = activeSession ? (localContinuations[activeSession.id] ?? []) : [];

  useEffect(() => {
    const scroll = scrollContainerRef.current;
    if (scroll && followTranscriptTail.current) scroll.scrollTop = scroll.scrollHeight;
  }, [activeMessages, continuations, activeSession?.id]);

  const handleOpenFile = useCallback((session: LiveExternalSessionSummary, path: string) => {
    const owner = useExternalSessionsStore.getState().activeSession;
    if (!owner || owner.id !== activeSession?.id) return;
    const focused = typeof document === 'undefined' ? null : document.activeElement;
    if (focused && focused instanceof HTMLElement) fileReferenceTrigger.current = focused;
    setFileReference({ ownerId: owner.id, session, path });
  }, [activeSession?.id]);

  const handleOpenWebLink = useCallback(
    (session: LiveExternalSessionSummary, url: string, label?: string) => {
      if (resolvePreviewableMediaUrl(url)) {
        handleOpenFile(session, url);
        return;
      }
      const title = (label || url).replace(/^https?:\/\//i, '').slice(0, 32);
      openBrowserTab(url, title);
    },
    [handleOpenFile, openBrowserTab],
  );

  const handleOpenSubagentSplit = useCallback(
    async (sub: LiveExternalSessionSummary) => {
      setActiveSplitId(sub.id);
      setSplitTabs((prev) => {
        const exists = prev.find((t) => t.session.id === sub.id);
        if (exists) return prev;
        return [...prev, { session: sub, messages: [], loading: true, error: null }];
      });
      try {
        const detail = await fetchLiveExternalSessionDetail({
          source: sub.source,
          externalId: sub.external_id,
          filePath: sub.file_path,
        });
        setSplitTabs((prev) =>
          prev.map((t) =>
            t.session.id === sub.id
              ? {
                  session: detail.session || sub,
                  messages: detail.messages ?? [],
                  loading: false,
                  error: null,
                }
              : t,
          ),
        );
      } catch (err) {
        setSplitTabs((prev) =>
          prev.map((t) =>
            t.session.id === sub.id
              ? {
                  ...t,
                  loading: false,
                  error: err instanceof Error ? err.message : String(err),
                }
              : t,
          ),
        );
      }
    },
    [],
  );

  const closeSplitTab = useCallback((id: string) => {
    setSplitTabs((prev) => {
      const next = prev.filter((t) => t.session.id !== id);
      setActiveSplitId((cur) => (cur === id ? (next[next.length - 1]?.session.id ?? null) : cur));
      return next;
    });
  }, []);

  const handleJumpToTurn = useCallback((turnId: string) => {
    setActiveTurnId(turnId);
    const root = scrollContainerRef.current;
    if (!root) return;
    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(turnId)
        : turnId.replace(/"/g, '\\"');
    const el = root.querySelector<HTMLElement>(`[data-ext-turn-id="${escaped}"]`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  const watchKnownContinuationRun = useCallback(
    (params: {
      keySnapshot: string;
      idempotencyKey: string;
      mode: 'resume' | 'fork';
      targetBackend: string;
      agentId?: string;
      cuemeshSessionId: string;
      runId: string;
      assistantTurnId: string;
      createdAtIso: string;
    }) => {
      const existing = activeRunWatchersRef.current[params.keySnapshot];
      if (existing) {
        existing.reason = 'replace';
        existing.controller.abort();
      }
      const controller = new AbortController();
      const watcherEntry: {
        runId: string;
        controller: AbortController;
        reason?: 'unmount' | 'replace' | 'user_cancel';
      } = { runId: params.runId, controller };
      activeRunWatchersRef.current[params.keySnapshot] = watcherEntry;
      let streamedBody = '';

      void cuemeshClient
        .watchSessionRun({
          sessionId: params.cuemeshSessionId,
          runId: params.runId,
          initialCursor: -1,
          signal: controller.signal,
          onEvents: (events) => {
            for (const ev of events) {
              if (ev.event_type === 'prompt.options.accepted') {
                const receipt = parsePromptOptionsAcceptedReceipt(ev);
                if (receipt) {
                  updateLocalContinuation(params.keySnapshot, params.assistantTurnId, (turn) => ({
                    ...turn,
                    receipt,
                  }));
                }
              } else if (
                ev.event_type === 'prompt.delta' ||
                ev.event_type === 'prompt.message.delta' ||
                ev.event_type === 'prompt.output.delta'
              ) {
                const delta = typeof ev.data?.delta === 'string' ? ev.data.delta : '';
                if (delta) {
                  streamedBody += delta;
                  updateLocalContinuation(params.keySnapshot, params.assistantTurnId, (turn) => ({
                    ...turn,
                    text: streamedBody,
                    status: 'streaming',
                  }));
                }
              }
            }
          },
        })
        .then((finalRun) => {
          if (activeRunWatchersRef.current[params.keySnapshot]?.controller === controller) {
            delete activeRunWatchersRef.current[params.keySnapshot];
          }
          // Unmount or watcher replacement aborts only the local listener, never the backend run.
          if (
            controller.signal.aborted &&
            (watcherEntry.reason === 'unmount' || watcherEntry.reason === 'replace')
          ) {
            return;
          }
          const uncertainFinal =
            finalRun.status === 'failed' &&
            typeof finalRun.error === 'string' &&
            finalRun.error.includes('needs_reconciliation');
          const terminalKind: 'completed' | 'cancelled' | 'failed' =
            finalRun.status === 'completed'
              ? 'completed'
              : finalRun.status === 'cancelled'
                ? 'cancelled'
                : 'failed';
          updateLocalContinuation(params.keySnapshot, params.assistantTurnId, (turn) => ({
            ...turn,
            status: uncertainFinal ? 'uncertain' : terminalKind,
            text: computeFinalContinuationTurnText({
              previousText: turn.text,
              streamedBody,
              status: terminalKind,
              error: finalRun.error,
            }),
          }));
          const currentAttempt =
            useExternalSessionsStore.getState().uncertainContinuationsBySession[params.keySnapshot];
          const ownsCurrentAttempt = isSameContinuationAttempt(currentAttempt, {
            idempotencyKey: params.idempotencyKey,
            runId: params.runId,
          });
          if (uncertainFinal) {
            if (ownsCurrentAttempt) {
              setUncertainContinuation(params.keySnapshot, {
                idempotencyKey: params.idempotencyKey,
                mode: params.mode,
                targetBackend: params.targetBackend,
                ...(params.agentId ? { agentId: params.agentId } : {}),
                cuemeshSessionId: params.cuemeshSessionId,
                runId: params.runId,
                status: 'unresolved',
                error: finalRun.error || '运行确认结果不确定，请先核查后端状态，禁止自动重发。',
                createdAtIso: params.createdAtIso,
              });
            }
          } else if (ownsCurrentAttempt) {
            clearPendingRetryPrompt(params.keySnapshot, params.idempotencyKey);
            setUncertainContinuation(params.keySnapshot, undefined);
          }
          if (finalRun.status === 'completed') {
            void refreshActiveSession();
          }
        })
        .catch((err) => {
          if (activeRunWatchersRef.current[params.keySnapshot]?.controller === controller) {
            delete activeRunWatchersRef.current[params.keySnapshot];
          }
          if (
            controller.signal.aborted &&
            (watcherEntry.reason === 'unmount' || watcherEntry.reason === 'replace')
          ) {
            return;
          }
          const msg = err instanceof Error ? err.message : String(err);
          updateLocalContinuation(params.keySnapshot, params.assistantTurnId, (turn) => ({
            ...turn,
            status: 'uncertain',
            text: `${turn.text}\n\n流式回读中断（未自动重发）：${msg}`,
          }));
          const currentAttempt =
            useExternalSessionsStore.getState().uncertainContinuationsBySession[params.keySnapshot];
          if (
            isSameContinuationAttempt(currentAttempt, {
              idempotencyKey: params.idempotencyKey,
              runId: params.runId,
            })
          ) {
            setUncertainContinuation(params.keySnapshot, {
              idempotencyKey: params.idempotencyKey,
              mode: params.mode,
              targetBackend: params.targetBackend,
              ...(params.agentId ? { agentId: params.agentId } : {}),
              cuemeshSessionId: params.cuemeshSessionId,
              runId: params.runId,
              status: 'unresolved',
              error: msg,
              createdAtIso: params.createdAtIso,
            });
          }
        });
    },
    [clearPendingRetryPrompt, refreshActiveSession, setUncertainContinuation, updateLocalContinuation],
  );

  const recoverKnownContinuation = useCallback(
    async (sessionKeyToRecover: string, attempt: UncertainContinuationAttempt) => {
      if (!attempt.runId) {
        showToast('未记录已知 Run ID，无法自动查询运行状态，请先核查原端或 CueMesh。');
        return;
      }
      if (!cuemeshOnline) {
        showToast('CueMesh 离线，暂无法恢复查询运行状态（未重发）。');
        return;
      }
      await recoverContinuationIfOwned({
        attempt,
        getCurrentAttempt: () =>
          useExternalSessionsStore.getState().uncertainContinuationsBySession[
            sessionKeyToRecover
          ],
        setRecovering: (next) => setUncertainContinuation(sessionKeyToRecover, next),
        getRun: (runId) => cuemeshClient.getRun(runId),
        onOwnedRun: (run) => {
          const sessionId = attempt.cuemeshSessionId || run.session_id || undefined;
          const uncertainFinal =
            run.status === 'failed' &&
            typeof run.error === 'string' &&
            run.error.includes('needs_reconciliation');

          const existingTurns =
            useExternalSessionsStore.getState().localContinuations[sessionKeyToRecover] ?? [];
          const existingAssistant = findAssistantTurnForRun(existingTurns, run.id);

          if (
            run.status === 'completed' ||
            run.status === 'cancelled' ||
            (run.status === 'failed' && !uncertainFinal)
          ) {
            const terminalStatus: 'completed' | 'cancelled' | 'failed' =
              run.status === 'completed'
                ? 'completed'
                : run.status === 'cancelled'
                  ? 'cancelled'
                  : 'failed';
            const recoveredText =
              run.status === 'completed'
                ? run.output?.trim() ||
                  `已恢复确认既有运行 \`${run.id}\` 已完成（未重复派发）。`
                : run.status === 'cancelled'
                  ? `已恢复确认既有运行 \`${run.id}\` 已取消（未重复派发）。`
                  : `已恢复确认既有运行 \`${run.id}\` 失败：${run.error || 'unknown error'}（未重复派发）。`;
            const nowIso = new Date().toISOString();
            clearPendingRetryPrompt(sessionKeyToRecover, attempt.idempotencyKey);
            setUncertainContinuation(sessionKeyToRecover, undefined);
            if (existingAssistant) {
              updateLocalContinuation(sessionKeyToRecover, existingAssistant.id, (turn) => ({
                ...turn,
                text: recoveredText,
                timestamp: nowIso,
                cuemeshSessionId: sessionId ?? turn.cuemeshSessionId,
                runId: run.id,
                replayed: true,
                status: terminalStatus,
              }));
            } else {
              appendLocalContinuation(sessionKeyToRecover, {
                id: `a-${run.id}`,
                role: 'assistant',
                text: recoveredText,
                timestamp: nowIso,
                mode: attempt.mode,
                targetBackend: attempt.targetBackend,
                cuemeshSessionId: sessionId,
                runId: run.id,
                replayed: true,
                status: terminalStatus,
              });
            }
            if (run.status === 'completed') {
              void refreshActiveSession();
            }
            showToast(`已恢复确认既有运行状态：${run.status}`);
            return;
          }

          if ((run.status === 'running' || run.status === 'queued') && sessionId) {
            const assistantTurnId = existingAssistant?.id ?? `a-${run.id}`;
            const reattachText = `已重新挂载既有运行 \`${run.id}\`（状态：${run.status}，未重复派发）…`;
            const nowIso = new Date().toISOString();
            if (existingAssistant) {
              updateLocalContinuation(sessionKeyToRecover, assistantTurnId, (turn) => ({
                ...turn,
                text: reattachText,
                timestamp: nowIso,
                cuemeshSessionId: sessionId,
                runId: run.id,
                replayed: true,
                status: 'streaming',
              }));
            } else {
              appendLocalContinuation(sessionKeyToRecover, {
                id: assistantTurnId,
                role: 'assistant',
                text: reattachText,
                timestamp: nowIso,
                mode: attempt.mode,
                targetBackend: attempt.targetBackend,
                cuemeshSessionId: sessionId,
                runId: run.id,
                replayed: true,
                status: 'streaming',
              });
            }
            watchKnownContinuationRun({
              keySnapshot: sessionKeyToRecover,
              idempotencyKey: attempt.idempotencyKey,
              mode: attempt.mode,
              targetBackend: attempt.targetBackend,
              agentId: attempt.agentId,
              cuemeshSessionId: sessionId,
              runId: run.id,
              assistantTurnId,
              createdAtIso: attempt.createdAtIso,
            });
            showToast(`已重新挂载运行 ${run.id}`);
            return;
          }

          setUncertainContinuation(sessionKeyToRecover, {
            ...attempt,
            cuemeshSessionId: sessionId,
            status: 'unresolved',
            error:
              run.error ||
              `既有运行 ${run.id} 状态仍未确定（${run.status}），禁止自动重发。`,
          });
        },
        onOwnedError: (err) => {
          const msg = err instanceof Error ? err.message : String(err);
          setUncertainContinuation(sessionKeyToRecover, {
            ...attempt,
            status: 'unresolved',
            error: msg,
          });
          showToast(`查询既有运行失败（未重发）：${msg}`);
        },
      });
    },
    [
      appendLocalContinuation,
      clearPendingRetryPrompt,
      cuemeshOnline,
      refreshActiveSession,
      setUncertainContinuation,
      showToast,
      updateLocalContinuation,
      watchKnownContinuationRun,
    ],
  );

  // On reopen/reconnect, perform read-only status recovery for any persisted runId (never redispatch).
  useEffect(() => {
    if (!activeSession || !cuemeshOnline || !activeUncertain?.runId) return;
    if (activeRunWatchersRef.current[activeSession.id]) return;
    if (activeUncertain.status !== 'unresolved' && activeUncertain.status !== 'recovering') return;
    const recoveryKey = `${activeSession.id}:${activeUncertain.runId}`;
    if (autoRecoveredRunsRef.current.has(recoveryKey)) return;
    autoRecoveredRunsRef.current.add(recoveryKey);
    void recoverKnownContinuation(activeSession.id, activeUncertain);
  }, [activeSession, activeUncertain, cuemeshOnline, recoverKnownContinuation]);

  const handleCancelContinuation = useCallback(
    async (sessionKeyToCancel: string, runId?: string) => {
      if (!runId) {
        showToast('未记录 Run ID，无法向后端发送停止请求。');
        return;
      }
      if (!cuemeshOnline) {
        showToast('CueMesh 离线，无法确认停止后端运行，已保留当前观察与停止入口。');
        return;
      }
      try {
        await cuemeshClient.cancelRun(runId);
        const entry = activeRunWatchersRef.current[sessionKeyToCancel];
        if (entry && entry.runId === runId) {
          entry.reason = 'user_cancel';
          entry.controller.abort();
          delete activeRunWatchersRef.current[sessionKeyToCancel];
        } else {
          const turns =
            useExternalSessionsStore.getState().localContinuations[sessionKeyToCancel] ?? [];
          const existingAssistant = findAssistantTurnForRun(turns, runId);
          if (existingAssistant) {
            updateLocalContinuation(sessionKeyToCancel, existingAssistant.id, (turn) => {
              const preserved = turn.text.trim();
              const isPlaceholder =
                !preserved || preserved.startsWith('已派发') || preserved.startsWith('已重新挂载');
              return {
                ...turn,
                status: 'cancelled',
                text: isPlaceholder ? '已取消本次续聊运行。' : preserved,
              };
            });
          }
          const currentAttempt =
            useExternalSessionsStore.getState().uncertainContinuationsBySession[
              sessionKeyToCancel
            ];
          if (currentAttempt && currentAttempt.runId === runId) {
            clearPendingRetryPrompt(sessionKeyToCancel, currentAttempt.idempotencyKey);
            setUncertainContinuation(sessionKeyToCancel, undefined);
          }
        }
        showToast('已请求停止当前续聊运行');
      } catch (err) {
        showToast(
          `停止运行失败（已保留观察与停止入口）：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
    [clearPendingRetryPrompt, cuemeshOnline, setUncertainContinuation, showToast, updateLocalContinuation],
  );

  if (!activeSession) return null;

  const sessionKey = activeSession.id;
  const defaultTargetBackend = (() => {
    const norm = normalizeExternalSourceId(activeSession.source);
    return TARGET_ENGINES.some((e) => e.id === norm) ? norm : 'cuemesh';
  })();
  const targetBackend = targetBackendBySession[sessionKey] ?? defaultTargetBackend;
  const replyDraft = replyDraftsBySession[sessionKey] ?? '';
  const submitting = Boolean(submittingBySession[sessionKey]);
  const submitError = submitErrorsBySession[sessionKey] ?? null;
  const detailReady = detailLoaded && !detailLoading && !detailError;

  const setSessionReplyDraft = (value: string) =>
    setReplyDraftsBySession((prev) => ({ ...prev, [sessionKey]: value }));
  const setSessionTargetBackend = (engineId: string) =>
    setTargetBackendBySession((prev) => ({ ...prev, [sessionKey]: engineId }));

  const continuePlan = resolveContinuePlanLocal(
    activeSession.source,
    targetBackend,
    activeSession.can_native_resume,
  );
  const isNativeResume = continuePlan.mode === 'resume';

  const inspectorHasRichContext =
    inspectorData.relatedSubagents.length > 0 ||
    inspectorData.prs.length > 0 ||
    Boolean(inspectorData.parentSession);
  const inspectorOpen = inspectorOverride ?? inspectorHasRichContext;

  const inspectorSubagents: AgentInspectorSubagent[] = inspectorData.relatedSubagents.map((s) => ({
    id: s.id,
    name: s.agent_nickname || s.title,
    role: s.agent_role || undefined,
    status: s.message_count ? `${s.message_count}` : undefined,
    active: s.id === activeSession.id || s.id === activeSplitId,
  }));

  const inspectorSources: AgentInspectorSource[] = (() => {
    const list: AgentInspectorSource[] = [
      {
        id: normalizeExternalSourceId(activeSession.source),
        label: sourceDisplayName(activeSession.source),
        icon: <ExternalSourceIcon source={activeSession.source} size={13} />,
      },
    ];
    const seenImgs = new Set<string>();
    for (const msg of activeMessages) {
      for (const img of msg.images ?? []) {
        const label =
          (img.alt || '').trim() ||
          img.src.replace(/^file:\/\//i, '').split(/[\\/]/).pop() ||
          '';
        if (!label || label.startsWith('data:') || seenImgs.has(label) || seenImgs.size >= 5) {
          continue;
        }
        seenImgs.add(label);
        list.push({
          id: `img-${label}`,
          label,
          icon: <ImageIcon size={12} />,
        });
      }
    }
    return list;
  })();

  const scrubberTurns: AgentTurnScrubberItem[] = activeMessages.map((msg, idx) => ({
    id: msg.id,
    role: msg.role,
    label:
      msg.text.replace(/\s+/g, ' ').trim().slice(0, 48) ||
      `${msg.role === 'user' ? '用户' : '助手'} #${idx + 1}`,
  }));

  const activeSplitTab = activeSplitId
    ? (splitTabs.find((t) => t.session.id === activeSplitId) ?? null)
    : null;
  const visibleFileReference = fileReference?.ownerId === activeSession.id &&
    (fileReference.session.id === activeSession.id || fileReference.session.id === activeSplitTab?.session.id)
    ? fileReference : null;

  const openSpaceEditor = () => {
    setSpaceNameInput(effectiveSpace.spaceName);
    setSpaceDirInput(effectiveSpace.projectDir);
    setSpaceEditing(true);
  };

  const saveSpaceEdit = (ev: React.FormEvent) => {
    ev.preventDefault();
    const cleanDir = spaceDirInput.trim();
    const inferredName =
      spaceNameInput.trim() ||
      cleanDir.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() ||
      '';
    updateSessionSpace(activeSession.id, {
      spaceName: inferredName,
      projectDir: cleanDir,
      gitBranch: effectiveSpace.gitBranch,
    });
    setSpaceEditing(false);
    showToast(inferredName ? `空间已更新为 ${inferredName}` : '已清除空间绑定');
  };

  const browseFolder = async () => {
    const picked = await pickProjectFolderNative();
    if (picked) {
      setSpaceDirInput(picked);
      if (!spaceNameInput.trim()) {
        setSpaceNameInput(picked.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() || '');
      }
    }
  };

  const copyResumeCommand = async () => {
    if (!activeSession.resume_command) return;
    try {
      await navigator.clipboard.writeText(activeSession.resume_command);
      setCopiedCmd(true);
      showToast(`已复制：${activeSession.resume_command}`);
      window.setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      showToast(activeSession.resume_command);
    }
  };

  const copyMessageText = async (msg: LiveExternalMessage) => {
    try {
      await navigator.clipboard.writeText(msg.text);
      setCopiedMsgId(msg.id);
      window.setTimeout(() => setCopiedMsgId((cur) => (cur === msg.id ? null : cur)), 1600);
    } catch {
      showToast('复制失败');
    }
  };

  const quoteMessageToReply = (msg: LiveExternalMessage) => {
    const excerpt = msg.text.replace(/\s+/g, ' ').trim().slice(0, 140);
    const prefix = excerpt ? `> ${excerpt}\n\n` : '';
    setSessionReplyDraft(replyDraft ? `${replyDraft}\n${prefix}` : prefix);
    showToast('已引用到回复输入框');
  };

  const citeInMainChat = async () => {
    const draftKey = resolveExternalRefDraftKey(useWorkbenchStore.getState().activeThreadId);
    await attachExternalRef(activeSession, draftKey);
    if (readOnly) {
      const current = useExternalSessionsStore.getState();
      if (current.activeSession?.id !== activeSession.id) return;
      const key = normalizeExternalSourceId(activeSession.source) + ':' + activeSession.external_id;
      const ref = current.getExternalRefsForDraft(draftKey).find(item => item.key === key);
      if (!ref || ref.loading) return;
      if (ref.failed) {
        showToast(chinese ? '摘要加载失败。请重试引用。' : 'Could not load the summary. Try citing it again.');
        return;
      }
    }
    closeExternalSession();
    setRailView('home');
    showToast(readOnly && !chinese ? 'Added the summary to the main chat.' : `已将「${activeSession.title}」压缩为 @ 引用胶囊`);
  };

  const submitContinuation = async (opts?: {
    overridePrompt?: string;
    reuseIdempotencyKey?: string;
    overrideMode?: 'resume' | 'fork';
    overrideTargetBackend?: string;
    overrideAgentId?: string;
    usePersistedAgentId?: boolean;
  }) => {
    const sessionSnapshot = activeSession;
    const keySnapshot = sessionSnapshot.id;
    if (readOnly || linkedDcc() !== undefined) {
      showToast(readOnlyHint);
      return;
    }
    const text = (opts?.overridePrompt ?? replyDraftsBySession[keySnapshot] ?? '').trim();
    if (!text || Boolean(submittingBySession[keySnapshot])) return;

    if (!detailReady) {
      const notReadyMsg = detailError
        ? '会话详情读取失败，请先点击重试加载后再继续对话（已保留输入内容）。'
        : '正在加载完整会话上下文，请等待加载完成后再提交（已保留输入内容）。';
      setSubmitErrorsBySession((prev) => ({ ...prev, [keySnapshot]: notReadyMsg }));
      showToast(notReadyMsg);
      return;
    }

    const effectiveTarget = opts?.overrideTargetBackend ?? targetBackend;
    let planSnapshot: ResolvedContinuePlan;
    try {
      planSnapshot = resolveContinuePlanChecked(
        sessionSnapshot.source,
        effectiveTarget,
        opts?.overrideMode,
        sessionSnapshot.can_native_resume,
      );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setSubmitErrorsBySession((prev) => ({ ...prev, [keySnapshot]: errMsg }));
      showToast(errMsg);
      return;
    }

    const spaceSnapshot = effectiveSpace;
    const nativeResume = planSnapshot.mode === 'resume';
    const existingUncertain = uncertainContinuationsBySession[keySnapshot];
    const blockReason = isContinuationSubmitBlocked(
      existingUncertain,
      opts?.reuseIdempotencyKey,
    );
    if (blockReason === 'recovering') {
      const recoveringMsg = existingUncertain?.runId
        ? `当前会话已有正在同步的续聊运行 (${existingUncertain.runId})，请等待完成或先停止后再发送新消息。`
        : '当前会话正在确认上一条续聊请求结果，请稍候后再发送新消息。';
      setSubmitErrorsBySession((prev) => ({ ...prev, [keySnapshot]: recoveringMsg }));
      showToast(recoveringMsg);
      return;
    }
    if (blockReason === 'unresolved' && existingUncertain) {
      const blockedMsg = existingUncertain.runId
        ? `当前会话存在未决运行 (${existingUncertain.runId})，请先点击「恢复运行状态」或确认后清除，禁止自动重发。`
        : `当前会话存在未决发送（Idempotency-Key: ${existingUncertain.idempotencyKey}），请先核查并恢复、重试或清除后再发送新消息。`;
      setSubmitErrorsBySession((prev) => ({ ...prev, [keySnapshot]: blockedMsg }));
      showToast(blockedMsg);
      return;
    }

    if (opts?.reuseIdempotencyKey && !cuemeshOnline) {
      const offlineRetryMsg =
        'CueMesh 离线，幂等键重试只能通过 CueMesh 重放，禁止回落至无去重的本地 CLI。请重连 CueMesh 后重试。';
      setSubmitErrorsBySession((prev) => ({ ...prev, [keySnapshot]: offlineRetryMsg }));
      showToast(offlineRetryMsg);
      return;
    }

    const idempotencyKey = opts?.reuseIdempotencyKey || createContinuationIdempotencyKey();
    const attemptCreatedAtIso = new Date().toISOString();
    const agentId = opts?.usePersistedAgentId
      ? opts.overrideAgentId
      : resolveCompatibleAgentId({
          targetBackend: planSnapshot.target_backend,
          activeAgentId,
          leadAgentId,
          cuemeshRuntimes,
          runtimeConfigBackend: runtimeConfig?.backend,
        });

    // Primary path: route through CueMesh `/api/v1/external-sessions/{source}/{external_id}/continue`
    // so both native resume (Codex / Claude Code) and explicit forks share provenance, receipts,
    // cancellation, and Idempotency-Key deduplication.
    if (cuemeshOnline) {
      const isIdempotencyRetry = Boolean(opts?.reuseIdempotencyKey);
      const attemptBase = buildContinuationAttemptBase({
        idempotencyKey,
        mode: planSnapshot.mode,
        targetBackend: planSnapshot.target_backend,
        agentId,
        existingAttempt: existingUncertain,
        isIdempotencyRetry,
        nowIso: attemptCreatedAtIso,
      });
      pendingRetryPromptsRef.current[keySnapshot] = { idempotencyKey, prompt: text };
      setUncertainContinuation(keySnapshot, {
        ...attemptBase,
        status: 'recovering',
        error: 'Awaiting CueMesh continuation acknowledgement.',
      });
      setSubmittingBySession((prev) => ({ ...prev, [keySnapshot]: true }));
      setSubmitErrorsBySession((prev) => ({ ...prev, [keySnapshot]: null }));
      try {
        const contResp = await continueExternalSessionViaCueMesh({
          source: sessionSnapshot.source,
          externalId: sessionSnapshot.external_id,
          idempotencyKey,
          request: {
            prompt: text,
            mode: planSnapshot.mode,
            target_backend: planSnapshot.target_backend,
            ...(sessionSnapshot.file_path ? { file_path: sessionSnapshot.file_path } : {}),
            ...(agentId ? { agent_id: agentId } : {}),
          },
        });

        setReplyDraftsBySession((prev) => ({ ...prev, [keySnapshot]: '' }));

        const createdSessionId = contResp.cuemesh_session?.id;
        const runId = contResp.run?.id;
        const nowIso = new Date().toISOString();
        const userTurnId = `u-${runId || Date.now()}`;
        const assistantTurnId = `a-${runId || Date.now()}`;

        if (createdSessionId && runId) {
          setUncertainContinuation(keySnapshot, {
            idempotencyKey,
            mode: contResp.plan.mode,
            targetBackend: contResp.plan.target_backend,
            ...(agentId ? { agentId } : {}),
            cuemeshSessionId: createdSessionId,
            runId,
            status: 'recovering',
            error: 'Continuation accepted; streaming run status.',
            createdAtIso: attemptBase.createdAtIso,
          });
        } else {
          clearPendingRetryPrompt(keySnapshot, idempotencyKey);
          setUncertainContinuation(keySnapshot, undefined);
        }

        const existingTurns =
          useExternalSessionsStore.getState().localContinuations[keySnapshot] ?? [];
        const existingAssistant = runId
          ? existingTurns.find((turn) => turn.id === assistantTurnId)
          : undefined;
        const initialAck = contResp.plan.mode === 'resume'
          ? `已派发 **原线续聊** 任务至 CueMesh${createdSessionId ? `（会话 \`${createdSessionId}\`` : ''}${
              runId ? ` · Run \`${runId}\`` : ''
            }${createdSessionId || runId ? '）' : ''}${contResp.replayed ? ' · 已按幂等键重放' : ''}，正在等待 \`prompt.options.accepted\` 运行回执…`
          : `已派发 **跨端分叉（Fork 新分支）** 任务至 CueMesh${createdSessionId ? `（会话 \`${createdSessionId}\`` : ''}${
              runId ? ` · Run \`${runId}\`` : ''
            }${createdSessionId || runId ? '）' : ''}${contResp.replayed ? ' · 已按幂等键重放' : ''}，不回写原 **${sourceDisplayName(sessionSnapshot.source)}** 会话。`;

        if (existingAssistant) {
          updateLocalContinuation(keySnapshot, assistantTurnId, (turn) => ({
            ...turn,
            text: initialAck,
            replayed: Boolean(contResp.replayed || turn.replayed),
            status: createdSessionId && runId ? 'streaming' : 'completed',
          }));
        } else {
          appendLocalContinuation(keySnapshot, {
            id: userTurnId,
            role: 'user',
            text,
            timestamp: nowIso,
            mode: contResp.plan.mode,
            targetBackend: contResp.plan.target_backend,
            cuemeshSessionId: createdSessionId,
            runId,
            replayed: contResp.replayed,
          });
          appendLocalContinuation(keySnapshot, {
            id: assistantTurnId,
            role: 'assistant',
            text: initialAck,
            timestamp: nowIso,
            mode: contResp.plan.mode,
            targetBackend: contResp.plan.target_backend,
            cuemeshSessionId: createdSessionId,
            runId,
            replayed: contResp.replayed,
            status: createdSessionId && runId ? 'streaming' : 'completed',
          });
        }

        void refreshSessionsList();
        showToast(
          contResp.replayed
            ? '已按幂等键重放既有续聊运行'
            : contResp.plan.mode === 'resume'
              ? `已派发原线续聊 (${sourceDisplayName(sessionSnapshot.source)})`
              : `已派发分叉任务至 ${externalSourceLabel(contResp.plan.target_backend)}`,
        );

        if (createdSessionId && runId) {
          watchKnownContinuationRun({
            keySnapshot,
            idempotencyKey,
            mode: contResp.plan.mode,
            targetBackend: contResp.plan.target_backend,
            agentId,
            cuemeshSessionId: createdSessionId,
            runId,
            assistantTurnId,
            createdAtIso: attemptBase.createdAtIso,
          });
        }
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const failureDecision = resolveFailedContinuationAttempt({
          attemptBase,
          isIdempotencyRetry,
          errorMessage: msg,
          isUncertain: err instanceof ExternalContinueError && err.uncertain,
          errorIdempotencyKey:
            err instanceof ExternalContinueError ? err.idempotencyKey : undefined,
        });
        if (failureDecision.clearPendingPrompt) {
          clearPendingRetryPrompt(keySnapshot, idempotencyKey);
        }
        setUncertainContinuation(keySnapshot, failureDecision.nextAttempt);
        setSubmitErrorsBySession((prev) => ({ ...prev, [keySnapshot]: msg }));
        showToast(msg);
        return;
      } finally {
        setSubmittingBySession((prev) => ({ ...prev, [keySnapshot]: false }));
      }
    }

    // Offline fallback: only allow direct native CLI resume for Codex / Claude Code.
    // Never silently fork, pass CueMesh-only options, or launch unsupported providers locally.
    if (nativeResume && isTauriRuntime() && supportsNativeResumeProvider(sessionSnapshot.source)) {
      setSubmittingBySession((prev) => ({ ...prev, [keySnapshot]: true }));
      setSubmitErrorsBySession((prev) => ({ ...prev, [keySnapshot]: null }));
      try {
        const nativeRes = await resumeExternalSessionNative({
          source: sessionSnapshot.source,
          externalId: sessionSnapshot.external_id,
          prompt: text,
          projectDir: spaceSnapshot.projectDir || sessionSnapshot.project_dir || null,
          targetBackend: planSnapshot.target_backend,
          mode: 'resume',
        });
        if (nativeRes?.dispatched) {
          setNativeSyncBySession((prev) => ({
            ...prev,
            [keySnapshot]: {
              phase: 'syncing',
              transport: nativeRes.transport,
              pendingUserText: text,
              message: nativeRes.message,
              startedAtMs: Date.now(),
            },
          }));
          setReplyDraftsBySession((prev) => ({ ...prev, [keySnapshot]: '' }));
          void refreshActiveSession();
          void refreshSessions();
          showToast(
            nativeRes.transport === 'codex_queue'
              ? `已实时推入 ${sourceDisplayName(sessionSnapshot.source)} 原端会话（双向刷新中）`
              : `已通过原端 CLI 续聊 ${sourceDisplayName(sessionSnapshot.source)}（实时回写会话文件中）`,
          );
          return;
        }
        const failMsg =
          nativeRes?.message ||
          `无法派发原线续聊（未自动分叉，已保留输入内容）。请确认本机 ${sourceDisplayName(sessionSnapshot.source)} CLI 或连接 CueMesh。`;
        setSubmitErrorsBySession((prev) => ({ ...prev, [keySnapshot]: failMsg }));
        showToast(failMsg);
        return;
      } catch (err) {
        const errMsg = `原端实时续聊失败（未自动分叉，已保留输入内容）：${err instanceof Error ? err.message : String(err)}`;
        setSubmitErrorsBySession((prev) => ({ ...prev, [keySnapshot]: errMsg }));
        showToast(errMsg);
        return;
      } finally {
        setSubmittingBySession((prev) => ({ ...prev, [keySnapshot]: false }));
      }
    }

    const offlineMsg = sessionSnapshot.resume_command
      ? `CueMesh 离线，无法通过 /continue 派发续聊或分叉。请先连接 CueMesh 或复制原端命令：${sessionSnapshot.resume_command}`
      : 'CueMesh 离线，无法派发续聊或分叉，请先连接服务后再重试。';
    setSubmitErrorsBySession((prev) => ({ ...prev, [keySnapshot]: offlineMsg }));
    showToast(offlineMsg);
  };

  const handleContinueSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    await submitContinuation();
  };

  return (
    <div
      data-testid="external-session-live-view"
      data-source={normalizeExternalSourceId(activeSession.source)}
      data-continue-mode={readOnly ? 'read-only' : continuePlan.mode}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-[var(--dcc-canvas)] text-[var(--dcc-text)]"
    >
      {/* Minimal Header with Official Brand Icon, Sub-agent Badge, and Inspector Toggle */}
      <header className="flex h-[48px] shrink-0 items-center justify-between gap-3 border-b border-[var(--dcc-divider)] px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          {!embeddedInSettings && (
            <button
              type="button"
              onClick={closeExternalSession}
              title="返回主对话"
              className="grid h-7 w-7 shrink-0 place-items-center rounded-[7px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <ArrowLeft size={14} />
            </button>
          )}

          {activeSession.is_subagent && activeSession.agent_nickname ? (
            <span className="inline-flex shrink-0 items-center">
              <AgentWorkerEmblem name={activeSession.agent_nickname} size={18} />
            </span>
          ) : (
            <SourceMiniBadge source={activeSession.source} showLiveDot size={18} />
          )}

          <h2 className="truncate text-[13.5px] font-semibold text-[var(--dcc-text)]">
            {activeSession.agent_nickname && activeSession.is_subagent
              ? `${activeSession.agent_nickname} · ${activeSession.title}`
              : activeSession.title}
          </h2>

          {/* Editable Space Pill */}
          <button
            type="button"
            data-testid="external-space-pill"
            onClick={openSpaceEditor}
            title={
              effectiveSpace.projectDir
                ? `空间路径：${effectiveSpace.projectDir}（点击可修改）`
                : '点击绑定或编辑空间与路径'
            }
            className="hidden max-w-[260px] shrink-0 items-center gap-1 rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-2.5 py-[2px] text-[11px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] sm:inline-flex"
          >
            <Sparkles size={10.5} className="shrink-0 text-[var(--dcc-pr-ready-fg)]" />
            <span className="truncate">{effectiveSpace.spaceName || '未关联空间'}</span>
            {effectiveSpace.gitBranch && (
              <span className="truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                · {effectiveSpace.gitBranch}
              </span>
            )}
            <Pencil size={9.5} className="shrink-0 opacity-60" />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            data-testid="external-cite-to-chat"
            onClick={() => void citeInMainChat()}
            title={readOnly ? citeLabel : '压缩成 @ 引用胶囊并回到主对话'}
            aria-label={readOnly ? citeLabel : undefined}
            className="inline-flex h-[27px] items-center gap-1 rounded-[7px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-2 text-[11px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
          >
            <span className="font-mono-tabular font-semibold">@</span>
            <span className="hidden md:inline">{readOnly ? citeLabel : '引用到主对话'}</span>
          </button>

          {!readOnly && activeSession.resume_command && (
            <button
              type="button"
              data-testid="external-copy-resume-cmd"
              onClick={() => void copyResumeCommand()}
              title={activeSession.resume_command}
              className="inline-flex h-[27px] items-center gap-1 rounded-[7px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-2 text-[11px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
            >
              {copiedCmd ? <Check size={11.5} /> : <Terminal size={11.5} />}
              <span className="hidden sm:inline">{copiedCmd ? '已复制' : '原端命令'}</span>
            </button>
          )}

          <button
            type="button"
            data-testid="external-inspector-toggle"
            onClick={() => setInspectorOverride(!inspectorOpen)}
            title={inspectorOpen ? '收起会话检查器' : '展开会话检查器（子智能体、PR 与工作区）'}
            className={`inline-flex h-[27px] items-center gap-1 rounded-[7px] border px-2 text-[11px] transition-colors ${
              inspectorOpen
                ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                : 'border-[var(--dcc-divider)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <DockRightIcon decorative size={12.5} />
            {inspectorData.relatedSubagents.length > 0 && (
              <span className="font-mono-tabular text-[10px]">
                {inspectorData.relatedSubagents.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => void refreshActiveSession()}
            title={`实时同步 · 更新于 ${formatRelativeIso(activeSession.updated_at)}`}
            className="grid h-7 w-7 place-items-center rounded-[7px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <RefreshCw size={13} className={detailLoading ? 'animate-spin' : ''} />
          </button>
        </div>
      </header>

      {/* Inline Space & Path Editor */}
      {spaceEditing && (
        <form
          onSubmit={saveSpaceEdit}
          data-testid="external-space-editor"
          className="flex flex-wrap items-center gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] px-5 py-2.5 text-[12px]"
        >
          <span className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">空间设置</span>
          <input
            value={spaceNameInput}
            onChange={(e) => setSpaceNameInput(e.target.value)}
            placeholder="空间名称（如 cuemesh）"
            className="h-[28px] w-[150px] rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 text-[12px] text-[var(--dcc-text)]"
          />
          <input
            value={spaceDirInput}
            onChange={(e) => setSpaceDirInput(e.target.value)}
            placeholder="本地项目路径（留空则为纯对话）"
            className="h-[28px] min-w-[240px] flex-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 font-mono-tabular text-[11.5px] text-[var(--dcc-text)]"
          />
          <button
            type="button"
            onClick={() => void browseFolder()}
            className="inline-flex h-[28px] items-center gap-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
          >
            <FolderOpen size={12} />
            <span>浏览</span>
          </button>
          <button
            type="submit"
            className="h-[28px] rounded-[7px] bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)]"
          >
            保存
          </button>
          <button
            type="button"
            onClick={() => setSpaceEditing(false)}
            className="grid h-7 w-7 place-items-center rounded-[7px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
          >
            <X size={13} />
          </button>
        </form>
      )}

      {/* Main Split Workspace: Left Thread (+ Scrubber) | Optional Inspector | Optional Split Sub-Agent Drawer */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Primary Thread Column */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {visibleFileReference && <ExternalFileReferencePreview
            key={JSON.stringify([visibleFileReference.session.id, visibleFileReference.path])}
            reference={visibleFileReference} chinese={chinese} onClose={() => {
              setFileReference(null);
              if (fileReferenceTrigger.current?.isConnected) fileReferenceTrigger.current.focus();
            }} />}
          <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
            {/* Subtle Left-Margin Turn Scrubber Rail */}
            {scrubberTurns.length >= 2 && (
              <div className="pointer-events-auto absolute left-2.5 top-1/2 z-10 hidden -translate-y-1/2 lg:flex">
                <AgentTurnScrubberRail
                  turns={scrubberTurns}
                  activeTurnId={activeTurnId}
                  onJumpToTurn={handleJumpToTurn}
                />
              </div>
            )}

            {/* Conversation History Stream */}
            <div
              ref={scrollContainerRef}
              data-testid="external-transcript-scroll"
              onScroll={event => {
                const scroll = event.currentTarget;
                followTranscriptTail.current = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 32;
              }}
              className="external-transcript min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6 lg:px-10"
            >
              <div className="mx-auto w-full min-w-0 max-w-[780px] space-y-6">
                {detailLoading && activeMessages.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-[var(--dcc-muted)]">
                    <Loader2 size={15} className="animate-spin" />
                    <span>正在同步对话记录…</span>
                  </div>
                ) : detailError && activeMessages.length === 0 ? (
                  <div
                    data-testid="external-session-detail-error"
                    className="flex flex-col items-center justify-center gap-3 rounded-[12px] border border-[var(--dcc-pr-error-border)] bg-[var(--dcc-pr-error-bg)] px-5 py-8 text-center text-[12.5px] text-[var(--dcc-pr-error-fg)]"
                  >
                    <AlertCircle size={18} />
                    <div className="max-w-[460px] break-all">
                      无法读取该跨端会话记录：{detailError}
                    </div>
                    <button
                      type="button"
                      onClick={() => void openExternalSession(activeSession)}
                      className="rounded-[7px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3 py-1 text-[11.5px] text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                    >
                      重试读取
                    </button>
                  </div>
                ) : (
                  <>
                    {activeMessages.map((msg, idx) => {
                      const prevUser =
                        msg.role === 'assistant'
                          ? [...activeMessages.slice(0, idx)]
                              .reverse()
                              .find((candidate) => candidate.role === 'user')
                          : undefined;
                      const durationLabel =
                        msg.role === 'assistant'
                          ? formatExternalTurnDuration(prevUser?.timestamp, msg.timestamp)
                          : undefined;
                      const pictures = normalizeExternalImagePictures(msg.images);
                      const clock = formatClockHhMm(msg.timestamp);

                      return (
                        <div
                          key={msg.id}
                          data-ext-turn-id={msg.id}
                          data-testid={`ext-msg-${msg.role}`}
                          className={
                            msg.role === 'user' ? 'flex min-w-0 flex-col items-end gap-2' : 'group min-w-0 space-y-2'
                          }
                        >
                          {msg.images?.some(image => !isValidImageDataUrl(image.src.trim())) && (
                            <p className="text-[11px] text-[var(--dcc-muted)]">
                              {chinese ? '部分图片引用不可预览：来源设备或文件权限未确认。' : 'Some image references are unavailable: source device or file permission is unverified.'}
                            </p>
                          )}
                          {msg.role === 'user' ? (
                            <>
                              {pictures.length > 0 && (
                                <div className="min-w-0 max-w-[82%]">
                                  <RichMarkdown
                                    referenceOnlyFiles
                                    content=""
                                    pictures={pictures}
                                    variant="user"
                                    onZoomImage={(url) => setLightboxImageUrl(url)}
                                    onPinImageToBrowser={(url, title) =>
                                      openMediaInRightPane(url, title, 'image')
                                    }
                                    onQuoteImageToChat={(url, label) =>
                                      void captureBrowserImageToChat(url, label)
                                    }
                                  />
                                </div>
                              )}
                              {msg.text.trim() && (
                                <div className="max-w-[82%] min-w-0 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-user)] px-4 py-2.5 text-[14px] leading-[1.6] text-[var(--dcc-text)]">
                                  <RichMarkdown
                                    referenceOnlyFiles
                                    content={msg.text}
                                    variant="user"
                                    onOpenFile={(filePath) => handleOpenFile(activeSession, filePath)}
                                    onOpenWebLink={(url, label) => handleOpenWebLink(activeSession, url, label)}
                                    onDccDeepLink={(uri) => void triggerDccDeepLink(uri)}
                                  />
                                </div>
                              )}
                            </>
                          ) : (
                            <div className="space-y-2">
                              <ExternalActivityTrace sessionId={sessionKey} messageId={msg.id}
                                tools={msg.tools} duration={durationLabel} />

                              {/* Rich Markdown: Mermaid Studio Flowcharts, Embedded Images, File Artifact Cards, Action Links */}
                              <RichMarkdown
                                referenceOnlyFiles
                                content={msg.text}
                                actionScope={sessionKey + ':' + msg.id}
                                pictures={pictures}
                                variant="assistant"
                                onOpenFile={(filePath) => handleOpenFile(activeSession, filePath)}
                                onOpenWebLink={(url, label) => handleOpenWebLink(activeSession, url, label)}
                                onDccDeepLink={(uri) => void triggerDccDeepLink(uri)}
                                onZoomImage={(url) => setLightboxImageUrl(url)}
                                onPinImageToBrowser={(url, title) => {
                                  const media = resolvePreviewableMediaUrl(url);
                                  openMediaInRightPane(url, title, media?.kind || 'image');
                                }}
                                onQuoteImageToChat={(url, label) =>
                                  void captureBrowserImageToChat(url, label)
                                }
                                onSelectAgUiChoice={readOnly ? undefined : (choiceText) => {
                                  setSessionReplyDraft(choiceText);
                                  showToast('已将选项填入回复输入框');
                                }}
                              />

                              {/* Compact Calm Message Footer (no repetitive per-message provider logo) */}
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5 pt-0.5 text-[11px] text-[var(--dcc-muted)] opacity-65 transition-opacity group-hover:opacity-100">
                                <button
                                  type="button"
                                  onClick={() => void copyMessageText(msg)}
                                  title="复制消息内容"
                                  className="grid h-6 w-6 place-items-center rounded-[6px] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                                >
                                  {copiedMsgId === msg.id ? (
                                    <Check size={12} />
                                  ) : (
                                    <Copy size={12} />
                                  )}
                                </button>
                                {!readOnly && <button
                                  type="button"
                                  onClick={() => quoteMessageToReply(msg)}
                                  title="引用此回复到输入框"
                                  className="grid h-6 w-6 place-items-center rounded-[6px] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                                >
                                  <CornerDownLeft size={12} />
                                </button>}
                                {clock && (
                                  <span className="ml-1 font-mono-tabular text-[10.5px]">
                                    {clock}
                                  </span>
                                )}
                                {msg.model && (
                                  <span className="ml-1 min-w-0 font-mono-tabular text-[10px] [overflow-wrap:anywhere] opacity-75">
                                    · {msg.model}
                                  </span>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {/* Optimistic Native Bidirectional Resume Sync Indicator */}
                    {activeNativeSync &&
                      (activeNativeSync.pendingUserText ||
                        activeNativeSync.phase === 'syncing') && (
                        <div
                          data-testid="external-native-sync-live"
                          className="space-y-3 pt-1"
                        >
                          {activeNativeSync.pendingUserText && (
                            <div className="flex justify-end">
                              <div className="max-w-[82%] min-w-0 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-user)] px-4 py-2.5 text-[13px] leading-[1.6] text-[var(--dcc-text)]">
                                <RichMarkdown
                                  referenceOnlyFiles
                                  content={activeNativeSync.pendingUserText}
                                  variant="user"
                                  onOpenFile={(filePath) => handleOpenFile(activeSession, filePath)}
                                  onOpenWebLink={(url, label) => handleOpenWebLink(activeSession, url, label)}
                                  onDccDeepLink={(uri) => void triggerDccDeepLink(uri)}
                                />
                              </div>
                            </div>
                          )}
                          {activeNativeSync.phase === 'syncing' && (
                            <div className="inline-flex items-center gap-2 rounded-full border border-[var(--dcc-pr-ready-border)] bg-[var(--dcc-pr-ready-bg)] px-3 py-1 text-[11px] text-[var(--dcc-pr-ready-fg)]">
                              <Loader2 size={11.5} className="animate-spin" />
                              <span>
                                正在双向同步至 {sourceDisplayName(activeSession.source)} 原端会话…
                              </span>
                            </div>
                          )}
                        </div>
                      )}

                    {/* Seamless Local Continuation Turns */}
                    {continuations.length > 0 && (
                      <div className="space-y-4 border-t border-dashed border-[var(--dcc-divider)] pt-4">
                        <div className="flex items-center justify-center">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium ${
                              continuations[continuations.length - 1]?.mode === 'resume'
                                ? 'border-[var(--dcc-pr-ready-border)] bg-[var(--dcc-pr-ready-bg)] text-[var(--dcc-pr-ready-fg)]'
                                : 'border-[var(--dcc-pr-merged-border)] bg-[var(--dcc-pr-merged-bg)] text-[var(--dcc-pr-merged-fg)]'
                            }`}
                          >
                            {continuations[continuations.length - 1]?.mode === 'resume' ? (
                              <>
                                <Repeat2 size={11} />
                                <span>原线续聊 · 双向同步</span>
                              </>
                            ) : (
                              <>
                                <GitFork size={11} />
                                <span>已跨端分叉（Fork 新分支）</span>
                              </>
                            )}
                          </span>
                        </div>
                        {continuations.map((c) => (
                          <div
                            key={c.id}
                            data-testid={`ext-continuation-${c.role}`}
                            className={c.role === 'user' ? 'flex justify-end' : 'space-y-1'}
                          >
                            {c.role === 'user' ? (
                              <div className="max-w-[82%] min-w-0 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-user)] px-4 py-2.5 text-[13px] leading-[1.6] text-[var(--dcc-text)]">
                                <RichMarkdown
                                  referenceOnlyFiles
                                  content={c.text}
                                  variant="user"
                                  onOpenFile={(filePath) => handleOpenFile(activeSession, filePath)}
                                  onOpenWebLink={(url, label) => handleOpenWebLink(activeSession, url, label)}
                                  onDccDeepLink={(uri) => void triggerDccDeepLink(uri)}
                                />
                              </div>
                            ) : (
                              <div className="space-y-2 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-4 py-3">
                                {c.receipt && (
                                  <div
                                    data-testid="external-resume-receipt"
                                    className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono-tabular text-[var(--dcc-muted)]"
                                  >
                                    {formatResumeReceiptBadges(c.receipt).map((badge) => (
                                      <span
                                        key={badge}
                                        className="rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2 py-[1px]"
                                      >
                                        {badge}
                                      </span>
                                    ))}
                                  </div>
                                )}
                                <RichMarkdown
                                  referenceOnlyFiles
                                  content={c.text}
                                  variant="assistant"
                                  onOpenFile={(filePath) => handleOpenFile(activeSession, filePath)}
                                  onOpenWebLink={(url, label) => handleOpenWebLink(activeSession, url, label)}
                                  onDccDeepLink={(uri) => void triggerDccDeepLink(uri)}
                                  onZoomImage={(url) => setLightboxImageUrl(url)}
                                />
                                {c.status === 'streaming' && c.runId && (
                                  <div className="flex items-center justify-between gap-2 pt-1 text-[11px] text-[var(--dcc-muted)]">
                                    <span className="inline-flex items-center gap-1.5">
                                      <Loader2 size={11.5} className="animate-spin" />
                                      <span>正在流式同步输出…</span>
                                    </span>
                                    <button
                                      type="button"
                                      data-testid="external-continue-cancel"
                                      onClick={() =>
                                        void handleCancelContinuation(sessionKey, c.runId)
                                      }
                                      className="whitespace-nowrap shrink-0 rounded-[6px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-2 py-0.5 text-[11px] text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                                    >
                                      停止
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Dual-Semantic Auto Resume vs Fork Composer */}
          <div className="shrink-0 border-t border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-5 pb-4 pt-3 sm:px-9">
            <form
              onSubmit={(e) => void handleContinueSubmit(e)}
              className="mx-auto max-w-[780px] space-y-2"
            >
              {readOnly ? (
                <p role="status" className="min-w-0 break-words text-[14px] leading-[1.5] text-[var(--dcc-secondary)]">
                  {readOnlyHint}
                </p>
              ) : <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px]">
                {/* Icon-First Engine Switcher: auto-selects Resume vs Fork */}
                <div className="flex items-center gap-1.5">
                  <div className="inline-flex items-center gap-0.5 rounded-[8px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] p-0.5">
                    {TARGET_ENGINES.map((eng) => {
                      const active = targetBackend === eng.id;
                      const isSame = eng.id === normalizeExternalSourceId(activeSession.source);
                      const willResume =
                        isSame &&
                        (activeSession.can_native_resume === undefined
                          ? supportsNativeResumeProvider(activeSession.source)
                          : activeSession.can_native_resume &&
                            supportsNativeResumeProvider(activeSession.source));
                      return (
                        <button
                          key={eng.id}
                          type="button"
                          data-testid={`engine-pick-${eng.id}`}
                          onClick={() => setSessionTargetBackend(eng.id)}
                          title={
                            willResume
                              ? `使用 ${eng.label} 原线续聊（双向同步）`
                              : `使用 ${eng.label} 分叉继续（不修改原会话）`
                          }
                          className={`inline-flex h-[24px] items-center gap-1 rounded-[6px] px-1.5 transition-colors ${
                            active
                              ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                              : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                          }`}
                        >
                          <ExternalSourceIcon source={eng.id} size={13.5} />
                          {active && <span className="text-[10.5px]">{eng.label}</span>}
                        </button>
                      );
                    })}
                  </div>

                  <span
                    data-testid="continue-mode-badge"
                    data-mode={continuePlan.mode}
                    title={continuePlan.reason}
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-[2px] text-[10.5px] font-medium ${
                      isNativeResume
                        ? 'border-[var(--dcc-pr-ready-border)] bg-[var(--dcc-pr-ready-bg)] text-[var(--dcc-pr-ready-fg)]'
                        : 'border-[var(--dcc-pr-merged-border)] bg-[var(--dcc-pr-merged-bg)] text-[var(--dcc-pr-merged-fg)]'
                    }`}
                  >
                    {isNativeResume ? <Repeat2 size={10.5} /> : <GitFork size={10.5} />}
                    <span>
                      {isNativeResume
                        ? '原线续聊 · 双向同步'
                        : targetBackend === normalizeExternalSourceId(activeSession.source)
                          ? '只读引用 · 仅支持分叉 (Fork)'
                          : '跨端分叉 (Fork)'}
                    </span>
                  </span>
                </div>

                {effectiveSpace.spaceName && (
                  <button
                    type="button"
                    onClick={openSpaceEditor}
                    className="inline-flex items-center gap-1 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                  >
                    <TimelineBranchIcon decorative size={10.5} />
                    <span>{effectiveSpace.spaceName}</span>
                    {effectiveSpace.gitBranch && <span>({effectiveSpace.gitBranch})</span>}
                  </button>
                )}
              </div>}

              {activeUncertain && activeUncertain.status === 'unresolved' && (
                <div
                  data-testid="external-continue-uncertain"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[9px] border border-[var(--dcc-pr-error-border)] bg-[var(--dcc-pr-error-bg)] px-3 py-2 text-[11.5px] text-[var(--dcc-pr-error-fg)]"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="font-medium">
                      发送确认结果不确定（未自动重发，请先核查原会话或 CueMesh 运行状态）
                    </div>
                    <div className="break-all font-mono-tabular text-[10.5px] opacity-85">
                      Idempotency-Key: {activeUncertain.idempotencyKey}
                      {activeUncertain.cuemeshSessionId
                        ? ` · Session: ${activeUncertain.cuemeshSessionId}`
                        : ''}
                      {activeUncertain.runId ? ` · Run: ${activeUncertain.runId}` : ''}
                    </div>
                    <div className="text-[10.5px] opacity-80">
                      未持久化原始输入内容（仅保留最小身份用于重启后状态核查与防重发）。
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {activeUncertain.runId && (
                      <button
                        type="button"
                        data-testid="external-continue-recover"
                        disabled={submitting}
                        onClick={() =>
                          void recoverKnownContinuation(sessionKey, activeUncertain)
                        }
                        className="whitespace-nowrap shrink-0 rounded-[6px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2.5 py-1 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)] disabled:opacity-40"
                      >
                        恢复运行状态
                      </button>
                    )}
                    {!readOnly && (() => {
                      const originalRetryPrompt = getPendingRetryPrompt(
                        pendingRetryPromptsRef.current[sessionKey],
                        activeUncertain.idempotencyKey,
                      );
                      if (!originalRetryPrompt) return null;
                      return (
                        <button
                          type="button"
                          data-testid="external-continue-retry-idem"
                          disabled={submitting}
                          onClick={() =>
                            void submitContinuation({
                              overridePrompt: originalRetryPrompt,
                              reuseIdempotencyKey: activeUncertain.idempotencyKey,
                              overrideMode: activeUncertain.mode,
                              overrideTargetBackend: activeUncertain.targetBackend,
                              overrideAgentId: activeUncertain.agentId,
                              usePersistedAgentId: true,
                            })
                          }
                          className="whitespace-nowrap shrink-0 rounded-[6px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2.5 py-1 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)] disabled:opacity-40"
                        >
                          保留幂等键重试
                        </button>
                      );
                    })()}
                    <button
                      type="button"
                      data-testid="external-continue-dismiss"
                      onClick={() => {
                        clearPendingRetryPrompt(sessionKey, activeUncertain.idempotencyKey);
                        setUncertainContinuation(sessionKey, undefined);
                      }}
                      className="whitespace-nowrap shrink-0 rounded-[6px] px-2 py-1 text-[11px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                    >
                      忽略
                    </button>
                  </div>
                </div>
              )}

              {submitError && (
                <div
                  data-testid="external-continue-error"
                  className="flex items-center gap-2 rounded-[9px] border border-[var(--dcc-pr-error-border)] bg-[var(--dcc-pr-error-bg)] px-3 py-1.5 text-[11.5px] text-[var(--dcc-pr-error-fg)]"
                >
                  <AlertCircle size={13} className="shrink-0" />
                  <span className="min-w-0 flex-1 break-all">{submitError}</span>
                </div>
              )}

              {!readOnly && <div className="flex items-end gap-2 rounded-[16px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3.5 py-2.5">
                <textarea
                  rows={2}
                  value={replyDraft}
                  disabled={submitting}
                  onChange={(e) => setSessionReplyDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleContinueSubmit(e);
                    }
                  }}
                  data-testid="external-continue-input"
                  placeholder={
                    isNativeResume
                      ? `原线续聊（同步回 ${sourceDisplayName(activeSession.source)}）…`
                      : `分叉为新分支继续（不修改原 ${sourceDisplayName(activeSession.source)} 记录）…`
                  }
                  className="max-h-[120px] min-h-[38px] min-w-0 flex-1 resize-none bg-transparent text-[14px] leading-[1.6] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)] focus:outline-none disabled:opacity-60"
                />
                <button
                  type="submit"
                  data-testid="external-continue-send"
                  disabled={!replyDraft.trim() || submitting || !detailReady}
                  aria-label="继续对话"
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90 disabled:opacity-35"
                >
                  {submitting ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <ArrowUp size={15} />
                  )}
                </button>
              </div>}
            </form>
          </div>
        </div>

        {/* Collapsible Right Session Inspector (Workspaces, PRs, Sub-agents, Sources) */}
        {inspectorOpen && (
          <div
            data-testid="external-session-inspector"
            className="hidden w-[256px] shrink-0 overflow-y-auto border-l border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-3 xl:block"
          >
            <AgentSessionInspectorPanel
              changes={inspectorData.changes}
              prs={inspectorData.prs}
              subagents={inspectorSubagents}
              sources={inspectorSources}
              parentSessionLabel={inspectorData.parentSession?.title || null}
              initialSubagentsVisible={6}
              labels={{
                changesTitle: '更改',
                prsTitle: '拉取请求',
                subagentsTitle: '子智能体',
                sourcesTitle: '来源',
                showMore: (n) => `再显示 ${n} 个`,
                backToParent: '返回父会话',
              }}
              onSelectParent={
                inspectorData.parentSession
                  ? () => void openExternalSession(inspectorData.parentSession!)
                  : undefined
              }
              onSelectChange={(item) => {
                if (item.path) {
                  void revealPathInExplorer(item.path);
                } else {
                  openSpaceEditor();
                }
              }}
              onSelectPr={(pr) => {
                if (pr.url) openBrowserTab(pr.url, pr.title);
              }}
              onSelectSubagent={(sub) => {
                const target = inspectorData.relatedSubagents.find((s) => s.id === sub.id);
                if (!target) return;
                if (target.id === activeSession.id) return;
                void handleOpenSubagentSplit(target);
              }}
            />
          </div>
        )}

        {/* Tabbed Split Sub-Agent Drawer (side-by-side live inspection of spawned sub-agents) */}
        {activeSplitTab && (
          <aside
            data-testid="external-subagent-split-pane"
            className="flex min-h-0 w-[44%] min-w-[340px] max-w-[560px] shrink-0 flex-col border-l border-[var(--dcc-divider)] bg-[var(--dcc-canvas)]"
          >
            {/* Multi-Tab Header Bar */}
            <div className="flex h-[40px] shrink-0 items-center justify-between gap-1 border-b border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] px-2">
              <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                {splitTabs.map((tab) => {
                  const isCurrent = tab.session.id === activeSplitTab.session.id;
                  const tabLabel = tab.session.agent_nickname || tab.session.title;
                  return (
                    <div
                      key={tab.session.id}
                      className={`group flex max-w-[160px] shrink-0 items-center gap-1.5 rounded-[7px] px-2 py-1 text-[11.5px] transition-colors ${
                        isCurrent
                          ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                          : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setActiveSplitId(tab.session.id)}
                        className="flex min-w-0 items-center gap-1.5"
                      >
                        <AgentWorkerEmblem name={tabLabel} size={13} />
                        <span className="truncate">{tabLabel}</span>
                      </button>
                      <button
                        type="button"
                        aria-label="关闭子代理标签"
                        onClick={() => closeSplitTab(tab.session.id)}
                        className="grid h-4 w-4 shrink-0 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                      >
                        <X size={10.5} />
                      </button>
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                title="在主视图中全屏打开此子智能体"
                onClick={() => {
                  const target = activeSplitTab.session;
                  closeSplitTab(target.id);
                  void openExternalSession(target);
                }}
                className="grid h-6 w-6 shrink-0 place-items-center rounded-[6px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <FitViewIcon decorative size={12} />
              </button>
            </div>

            {/* Split Sub-Agent Transcript */}
            <div className="external-transcript min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4">
              {activeSplitTab.loading ? (
                <div className="flex items-center justify-center gap-2 py-12 text-[12px] text-[var(--dcc-muted)]">
                  <Loader2 size={14} className="animate-spin" />
                  <span>正在加载子智能体会话…</span>
                </div>
              ) : activeSplitTab.error ? (
                <div className="rounded-[10px] border border-[var(--dcc-pr-error-border)] bg-[var(--dcc-pr-error-bg)] p-3 text-[12px] text-[var(--dcc-pr-error-fg)]">
                  {activeSplitTab.error}
                </div>
              ) : (
                <div className="space-y-4">
                  {activeSplitTab.messages.map((msg, idx) => {
                    const prevUser =
                      msg.role === 'assistant'
                        ? [...activeSplitTab.messages.slice(0, idx)]
                            .reverse()
                            .find((candidate) => candidate.role === 'user')
                        : undefined;
                    const durationLabel =
                      msg.role === 'assistant'
                        ? formatExternalTurnDuration(prevUser?.timestamp, msg.timestamp)
                        : undefined;
                    const pictures = normalizeExternalImagePictures(msg.images);

                    return (
                      <div
                        key={msg.id}
                        className={msg.role === 'user' ? 'flex justify-end' : 'space-y-1.5'}
                      >
                        {msg.role === 'user' ? (
                          <div className="min-w-0 max-w-[90%] rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-user)] px-3.5 py-2 text-[12px] leading-[1.55] text-[var(--dcc-text)] whitespace-pre-wrap">
                            {msg.text}
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            <ExternalActivityTrace sessionId={activeSplitTab.session.id} messageId={msg.id}
                              tools={msg.tools} duration={durationLabel} />
                            {msg.images?.some(image => !isValidImageDataUrl(image.src.trim())) && (
                              <p className="text-[11px] text-[var(--dcc-muted)]">
                                {chinese ? '部分图片引用不可预览：来源设备或文件权限未确认。' : 'Some image references are unavailable: source device or file permission is unverified.'}
                              </p>
                            )}
                            <RichMarkdown
                              referenceOnlyFiles
                              content={msg.text}
                              pictures={pictures}
                              variant="assistant"
                              onOpenFile={(filePath) => handleOpenFile(activeSplitTab.session, filePath)}
                              onOpenWebLink={(url, label) => handleOpenWebLink(activeSplitTab.session, url, label)}
                              onDccDeepLink={(uri) => void triggerDccDeepLink(uri)}
                              onZoomImage={(url) => setLightboxImageUrl(url)}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
