import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, FolderPen, ListChecks, LockKeyhole, RotateCw, ShieldAlert } from 'lucide-react';
import { draftPermissionChoice, useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import {
  sameSessionPolicyScope, sessionPolicyScope, useSessionPolicyStore,
  type SessionPolicyChoice,
} from '../../../stores/sessionPolicy';
import type { SessionPolicyErrorCode } from '../../../api/sessionPolicy';
import { policySelection } from './PermissionStatus';
import { AccessReview, type AccessReviewRequest } from './AccessReview';
import { fullAccessConfirmed, supportsFullAccess } from '../../../stores/sessionPolicy';
import { canConfirmFullAccess, captureFullAccessGuard, includesFullAccess } from '../../../stores/foregroundPolicy';
import './executionPolicy.css';

interface Props {
  sessionId: string | null;
  agentId: string;
  busy: boolean;
  live: boolean;
  liveMode?: 'read-only' | 'workspace-write' | null;
  onClose: () => void;
}

const localChoices: readonly SessionPolicyChoice[] = ['approval', 'workspace-write'];

const icons = { plan: LockKeyhole, approval: ListChecks, 'workspace-write': FolderPen, scoped: FolderPen };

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
  const choices = local ? localChoices : (current?.choices ?? []).filter(value => !codex || value !== 'workspace-write');
  const configured = local ? draftPermissionChoice(workbench) :
    record ? policySelection(record) : null;
  const existingFull = includesFullAccess(record);
  const eligible = !!scope && !!record && supportsFullAccess(record);
  const full = !locked && eligible && canConfirmFullAccess(scope, record);
  const unavailable = live ? 'inCall' : !scope ? 'draft' : eligible && persistentMode ? 'continuous' :
    existingFull || eligible ? 'unavailable' : 'noBridge';
  const confirmed = fullAccessConfirmed(scope, record);
  const pending = selection ?? configured;
  const changed = pending !== configured && pending !== null && choices.includes(pending);
  const canSave = !locked && changed && (local || current?.canSave);
  const message = live ? 'live' : busy ? 'busy' : failure ?? current?.error ??
    (status !== 'ready' ? status : record?.configured ? record.sync_state : 'inherited');

  useEffect(() => {
    setSelection(null);
    setFailure(null);
    setReview(null);
    setRejected(false);
    if (scope && !live) void load(scope);
  }, [scope, load, live]);

  useEffect(() => {
    if (review && (!sameSessionPolicyScope(scope, review.scope) || live || busy ||
        (!saving && (review.policy !== record || !review.current())))) {
      setReview(null);
    }
  }, [scope, review, record, live, busy, saving]);

  async function apply() {
    if (!canSave || !pending) return;
    if (!scope) {
      setPermissionMode(pending === 'workspace-write' ? 'auto' : 'approval');
      onClose();
      return;
    }
    if (!record) return;
    const saved = await save(scope, pending, record.revision);
    setSelection(null);
    setFailure(saved.error);
  }

  return <div className="dcc-policy-sheet dcc-scroll-thin" data-testid="execution-policy-panel">
    <header>
      <h3>{t('executionPolicy.title')}</h3>
      <span>{live && liveMode ? t(liveMode === 'read-only' ? 'executionPolicy.callRead' : 'executionPolicy.callWorkspace')
        : t(local ? 'executionPolicy.draft' : 'executionPolicy.conversation')}</span>
    </header>
    <p role="status">{rejected || (existingFull && !full && !busy && !live && !saving)
      ? t('accessReview.unavailable')
      : existingFull && !confirmed && full ? t('accessReview.reconfirm')
      : t('executionPolicy.status.' + message)}</p>
    {!live && !busy && choices.length > 0 && (
      <div role="radiogroup" aria-label={t('executionPolicy.title')}>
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
        {full && scope && record && (
          <button type="button" className="dcc-policy-choice" data-policy-choice="full"
            role="radio" aria-haspopup="dialog" aria-checked={confirmed && !selection}
            disabled={confirmed || !!review}
            onClick={() => {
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
              <span>{t('accessReview.subtitle')}</span>
            </span>
            {confirmed && <Check size={15} aria-hidden />}
          </button>
        )}
      </div>
    )}
    {!full && <div className="dcc-policy-unavailable" data-unavailable-access={unavailable} aria-disabled="true">
      <ShieldAlert size={16} aria-hidden />
      <span className="min-w-0 flex-1">
        <strong>{t('accessReview.title')}</strong>
        <span>{t('accessReview.' + unavailable)}</span>
      </span>
    </div>}
    {review && <AccessReview request={review} close={result => {
      setReview(null);
      setRejected(result === 'unavailable');
      if (result === 'confirmed') onClose();
    }} />}
    {scope && !live && !busy && (current?.error || failure || status === 'ready' && !current?.canSave) &&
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
