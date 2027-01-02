import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PlanStepsGlyph, ProfileLockGlyph } from '../../../components/ui/choiceIcons';
import { Check, FolderPen, RotateCw, Settings2, ShieldAlert } from 'lucide-react';
import { canInheritEnginePermissions, draftPermissionChoice, useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import {
  sameSessionPolicyScope, sessionPolicyScope, useSessionPolicyStore,
  sessionPolicyBindingKey,
  type SessionPolicyChoice,
} from '../../../stores/sessionPolicy';
import { nativePolicyIssue, type SessionPolicyErrorCode } from '../../../api/sessionPolicy';
import { effectiveReadOnlySelection, policySelection } from './PermissionStatus';
import { AccessReview, type AccessReviewRequest } from './AccessReview';
import { accessReviewStatus, captureFullAccessGuard, includesFullAccess } from '../../../stores/foregroundPolicy';
import './executionPolicy.css';

interface Props {
  sessionId: string | null;
  agentId: string;
  busy: boolean;
  live: boolean;
  liveMode?: 'read-only' | 'workspace-write' | null;
  onClose: () => void;
}

const localChoices: readonly SessionPolicyChoice[] = ['inherit', 'approval', 'workspace-write'];

const icons = { inherit: Settings2, plan: ProfileLockGlyph, approval: PlanStepsGlyph, 'workspace-write': FolderPen,
  scoped: FolderPen, 'scoped-read': ProfileLockGlyph, 'native-auto': Settings2, preapproved: PlanStepsGlyph };

export function ExecutionPolicyMenu({ sessionId, agentId, busy, live, liveMode, onClose }: Props) {
  const { t } = useTranslation();
  const workbench = useWorkbenchStore();
  const { setPermissionMode, setPersistentMode, persistentMode, runCapabilities, liveRosterRevision } = workbench;
  const { state, load, save } = useSessionPolicyStore();
  const scope = useMemo(() => sessionPolicyScope(sessionId, agentId), [sessionId, agentId, liveRosterRevision]);
  const [selection, setSelection] = useState<SessionPolicyChoice | null>(null);
  const [failure, setFailure] = useState<SessionPolicyErrorCode | null>(null);
  const [review, setReview] = useState<AccessReviewRequest | null>(null);
  const [rejected, setRejected] = useState(false);
  const current = sameSessionPolicyScope(scope, state.scope) ? state : null;
  const record = current?.policy;
  const local = !scope;
  const status = local ? 'local' : current?.status ?? 'loading';
  const saving = status === 'saving';
  const codex = record?.provider === 'codex-app-server';
  const locked = busy || live || saving;
  // Display the current trusted read-only readback on an already-initialized session,
  // but never mark an actionable choice when no preference was configured: applying
  // 'scoped-read' would silently write a new scoped policy to an existing conversation.
  // An interactive bounded read-only policy may still ask, so it gets its own status.
  const observedReadOnly = !local && !!record && !policySelection(record)
    ? effectiveReadOnlySelection(record) ??
      (!record.configured && record.effective && nativePolicyIssue(record) === 'unverified'
        ? 'effectiveReadOnlyUnverified' : null)
    : null;
  const choices = local ? localChoices.filter(choice => choice !== 'inherit' || canInheritEnginePermissions()) :
    (current?.choices ?? []).filter(value =>
    (!codex || value !== 'workspace-write') && (value !== 'scoped-read' ||
      record?.configured?.sandbox === 'read-only'));
  const configured = local ? draftPermissionChoice(workbench) :
    record ? policySelection(record) : null;
  const existingFull = includesFullAccess(record);
  const access = accessReviewStatus(scope, busy, live);
  const full = access.state === 'needs_local_review' || access.state === 'confirmed';
  const confirmed = access.state === 'confirmed';
  const unavailable = access.reason;
  const retryable = ['background', 'busy', 'stale', 'readFailed', 'pending', 'unverified', 'runtime'].includes(unavailable ?? '');
  const pending = selection ?? configured;
  const changed = pending !== configured && pending !== null && choices.includes(pending);
  const canSave = !locked && changed && (local || current?.canSave);
  const awaitingDefault = record?.sync_state === 'declared' && record.revision === 0;
  const message = live ? 'live' : busy ? 'busy' : saving ? 'saving' : changed ? 'pendingApply' : failure ?? current?.error ??
    (awaitingDefault && record.native_default === 'full' ? full ? 'confirmDefault' : 'unavailableDefault' :
      awaitingDefault && record.native_default === 'unavailable' ? 'unavailableDefault' :
      null) ??
    (status !== 'ready' ? status : record?.configured ? record.sync_state : observedReadOnly ?? 'inherited');

  useEffect(() => {
    setSelection(null);
    setFailure(null);
    setReview(null);
    setRejected(false);
    if (scope && !live) void load(scope);
  }, [scope, load, live]);

  useEffect(() => {
    // The host never activates a window to inspect privileges. Re-read only when
    // the operator returns to this already-open picker.
    if (!scope || busy || live || unavailable !== 'background' || typeof window === 'undefined') return;
    const returned = () => { void load(scope); };
    window.addEventListener('focus', returned);
    return () => window.removeEventListener('focus', returned);
  }, [scope, busy, live, unavailable, load]);

  useEffect(() => {
    if (review && (!sameSessionPolicyScope(scope, review.scope) || live || busy ||
        (!saving && (review.policy !== record || !review.current())))) {
      setReview(null);
    }
  }, [scope, review, record, live, busy, saving]);

  async function apply() {
    if (!canSave || !pending) return;
    if (!scope) {
      setPermissionMode(pending === 'inherit' ? 'inherit' : pending === 'workspace-write' ? 'auto' : 'approval');
      onClose();
      return;
    }
    if (!record) return;
    const saved = await save(scope, pending, record.revision);
    setSelection(null);
    setFailure(saved.error);
  }

  return <div className="dcc-policy-sheet dcc-scroll-thin" data-testid="execution-policy-panel"
    data-policy-binding={sessionPolicyBindingKey(scope)} data-policy-session-id={scope?.sessionId ?? undefined}
    data-policy-agent-id={scope?.agentId ?? undefined}
    data-access-state={access.state} data-access-reason={access.reason ?? undefined}>
    <header>
      <h3>{t('executionPolicy.title')}</h3>
      <span>{live && liveMode ? t(liveMode === 'read-only' ? 'executionPolicy.callRead' : 'executionPolicy.callWorkspace')
        : t(local ? 'executionPolicy.draft' : 'executionPolicy.conversation')}</span>
    </header>
    <p role="status">{rejected ? t('accessReview.unverified')
      : existingFull && !confirmed && full && !changed ? t('accessReview.reconfirm')
      : t('executionPolicy.status.' + message)}</p>
    {(busy || live || status === 'revoked') && unavailable && (
      <p data-locked-access={unavailable}><strong>{t('accessReview.title')}</strong> · {t('accessReview.' + unavailable)}</p>
    )}
    {!live && !busy && status !== 'revoked' && (
      <div role="radiogroup" aria-label={t('executionPolicy.title')}>
        <button type="button" className="dcc-policy-choice" data-policy-choice="full"
          data-unavailable-access={unavailable ?? undefined}
          role="radio" aria-haspopup={full ? 'dialog' : undefined} aria-checked={confirmed && !selection}
          disabled={!full || confirmed || !!review}
          onClick={() => {
            if (!full || !scope || !record || review || confirmed) return;
            const guard = captureFullAccessGuard(scope, record);
            if (!guard()) {
              setRejected(true);
              return;
            }
            setSelection(null);
            setReview({ scope, policy: record, current: guard });
          }}>
          <ShieldAlert size={16} aria-hidden />
          <span className="min-w-0 flex-1">
            <strong>{t('accessReview.title')}</strong>
            <span>{t(unavailable ? 'accessReview.' + unavailable : 'accessReview.subtitle')}</span>
          </span>
          {confirmed && <Check size={15} aria-hidden />}
        </button>
        {choices.map(choice => {
          const Icon = icons[choice];
          const key = local && choice === 'workspace-write' ? 'workspaceDefault' :
            codex && choice === 'approval' && !choices.includes('scoped') ? 'codex' : choice;
          return <button key={choice} type="button" role="radio" aria-checked={pending === choice}
            className="dcc-policy-choice" data-policy-choice={choice} disabled={saving}
            onClick={() => { setSelection(choice); setFailure(null); setRejected(false); }}>
            <Icon size={16} aria-hidden />
            <span className="min-w-0 flex-1">
              <strong>{t('executionPolicy.' + key)}</strong>
              <span>{t('executionPolicy.' + key + 'Hint')}</span>
            </span>
            {pending === choice && <Check size={15} aria-hidden />}
          </button>;
        })}
      </div>
    )}
    {review && <AccessReview request={review} close={result => {
      setReview(null);
      setRejected(result === 'unavailable');
      if (result === 'confirmed') onClose();
    }} />}
    {scope && !live && !busy && !saving && (current?.error || failure || retryable || status === 'ready' && !current?.canSave) &&
      status !== 'revoked' && status !== 'unsupported' && (
        <button type="button" className="dcc-policy-reload" onClick={() => {
          setSelection(null);
          setFailure(null);
          void load(scope);
        }}><RotateCw size={14} />{t('executionPolicy.refresh')}</button>
      )}
    {(runCapabilities?.persistent || persistentMode) && !live && (!existingFull || persistentMode) && (
      <button type="button" role="switch" disabled={locked} aria-checked={persistentMode}
        className="dcc-policy-continuation" onClick={() => setPersistentMode(!persistentMode)}>
        <span>{t('executionPolicy.continue')}</span>
        <span>{t(persistentMode ? 'executionPolicy.on' : 'executionPolicy.off')}</span>
      </button>
    )}
    {!live && <footer>
      <span className="min-w-0 flex-1">{t(full || existingFull ? 'accessReview.manual' : 'executionPolicy.voice')}</span>
      {choices.length > 0 && !live && !busy &&
        <button type="button" disabled={!canSave} data-policy-apply onClick={() => void apply()}>
          {t(saving ? 'executionPolicy.saving' : 'executionPolicy.apply')}
        </button>}
    </footer>}
  </div>;
}
