import { useTranslation } from 'react-i18next';
import { useSessionPolicyStore, sameSessionPolicyScope, sessionPolicyScope } from '../../../stores/sessionPolicy';
import { includesFullAccess } from '../../../stores/foregroundPolicy';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';

/** Never show a cached label for a different session, owner or engine. */
export function usePermissionStatus(session: string | null, agent: string, locked: boolean) {
  const { t } = useTranslation();
  const mode = useWorkbenchStore(state => state.permissionMode);
  const current = useSessionPolicyStore(state => state.state);
  const scope = sessionPolicyScope(session, agent);
  const record = !locked && scope && sameSessionPolicyScope(scope, current.scope) && current.status === 'ready'
    ? current.policy : null;
  const full = !!record && includesFullAccess(record);
  const title = t('executionPolicy.title');
  if (locked || scope && !record) return { title, label: '', elevated: false };
  if (full) return { title, label: t('accessReview.title'), elevated: true };
  const values = record?.configured;
  const permission = values?.permission_mode;
  const label = !scope ? (mode === 'auto' ? 'workspace-write' : 'approval') :
    record?.revoked || !values ? null :
    permission === 'plan' || values.sandbox === 'read-only' ? 'plan' :
    permission === 'acceptEdits' ? 'workspace-write' :
    permission === 'default' || values.sandbox === 'workspace-write' ? 'approval' : null;
  return { title, label: label ? t('executionPolicy.' + label) : '', elevated: false };
}
