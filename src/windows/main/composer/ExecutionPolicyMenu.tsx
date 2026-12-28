import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Check, FolderPen, ListChecks, LockKeyhole, RotateCw, ShieldAlert } from 'lucide-react';
import { useGuidanceStore } from '../../../stores/useGuidanceStore';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import {
  sameSessionPolicyScope, sessionPolicyScope, useSessionPolicyStore,
  type SessionPolicy, type SessionPolicyChoice,
} from '../../../stores/sessionPolicy';
import type { SessionPolicyErrorCode } from '../../../api/sessionPolicy';
import { AccessReview, type AccessReviewRequest } from './AccessReview';
import { fullAccessConfirmed, supportsFullAccess } from '../../../stores/sessionPolicy';
import { canConfirmFullAccess, captureFullAccessGuard, includesFullAccess } from '../../../stores/foregroundPolicy';
import './executionPolicy.css';

interface Props {
  sessionId: string | null;
  agentId: string;
  busy: boolean;
  live: boolean;
  onClose: () => void;
}

const localChoices: readonly SessionPolicyChoice[] = ['approval', 'workspace-write'];

export function policySelection(policy: SessionPolicy): SessionPolicyChoice | null {
  const values = policy.configured;
  if (!values || policy.revoked) return null;
  if (values.sandbox === 'danger-full-access' || values.approval_policy === 'never') return null;
  if (policy.provider === 'codex-app-server') {
    const sandbox = values.sandbox ?? values.permission_mode;
    if (values.approval_policy !== 'on-request') return null;
    return sandbox === 'read-only' ? 'plan' : sandbox === 'workspace-write' ? 'approval' : null;
  }
  if (policy.provider !== 'claude-cli') return null;
  if (values.permission_mode === 'acceptEdits') return 'workspace-write';
  if (values.permission_mode === 'default') return 'approval';
  return values.permission_mode === 'plan' ? 'plan' : null;
}

const icons = { plan: LockKeyhole, approval: ListChecks, 'workspace-write': FolderPen };

export function ExecutionPolicyMenu({ sessionId, agentId, busy, live, onClose }: Props) {
  const { t } = useTranslation();
  const { permissionMode, setPermissionMode, setPersistentMode, persistentMode, runCapabilities,
    liveRosterRevision, setRailView } = useWorkbenchStore();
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
  const configured = local ? (permissionMode === 'auto' ? 'workspace-write' : 'approval') :
    record ? policySelection(record) : null;
  const existingFull = includesFullAccess(record);
  const full = !locked && !!scope && !!record && supportsFullAccess(record) && canConfirmFullAccess(scope, record);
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
      <span>{t(local ? 'executionPolicy.draft' : 'executionPolicy.conversation')}</span>
    </header>
    <p role="status">{rejected || (existingFull && !full && !busy && !live && !saving)
      ? t('accessReview.unavailable')
      : existingFull && !confirmed && full ? t('accessReview.reconfirm')
      : t('executionPolicy.status.' + message)}</p>
    {!live && !busy && choices.length > 0 && (
      <div role="radiogroup" aria-label={t('executionPolicy.title')}>
        {choices.map(choice => {
          const Icon = icons[choice];
          const key = codex && choice === 'approval' ? 'codex' : choice;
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
    {runCapabilities?.persistent && !live && !existingFull && (
      <button type="button" role="switch" disabled={locked} aria-checked={persistentMode}
        className="dcc-policy-continuation" onClick={() => setPersistentMode(!persistentMode)}>
        <span>{t('executionPolicy.continue')}</span>
        <span>{t(persistentMode ? 'executionPolicy.on' : 'executionPolicy.off')}</span>
      </button>
    )}
    <footer>
      <button type="button" disabled={saving} onClick={() => {
        onClose();
        useGuidanceStore.getState().requestSettingsTab('voice');
        setRailView('settings');
      }}>
        {t('executionPolicy.voice')}<ArrowUpRight size={14} />
      </button>
      {choices.length > 0 && !live && !busy &&
        <button type="button" disabled={!canSave} data-policy-apply onClick={() => void apply()}>
          {t(saving ? 'executionPolicy.saving' : 'executionPolicy.apply')}
        </button>}
    </footer>
  </div>;
}
