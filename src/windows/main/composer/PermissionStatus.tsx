import { useTranslation } from 'react-i18next';
import { useSessionPolicyStore, sameSessionPolicyScope, sessionPolicyScope } from '../../../stores/sessionPolicy';
import { includesFullAccess } from '../../../stores/foregroundPolicy';
import { draftPermissionChoice, useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { scopedExecutionSandbox, type SessionPolicy, type SessionPolicyChoice } from '../../../api/sessionPolicy';

export function policySelection(policy: SessionPolicy): SessionPolicyChoice | null {
  const values = policy.configured;
  if (!values || policy.revoked) return null;
  const scoped = scopedExecutionSandbox(policy);
  if (scoped) return scoped === 'read-only' ? 'scoped-read' : 'scoped';
  if (values.sandbox === 'danger-full-access' || values.approval_policy === 'never') return null;
  if (policy.provider === 'codex-app-server') {
    const sandbox = values.sandbox ?? values.permission_mode;
    const preference = policy.native_default;
    if (typeof preference === 'object' && preference.sandbox === sandbox &&
        preference.approval_policy === values.approval_policy) return 'inherit';
    if (values.approval_policy !== 'on-request') return null;
    return sandbox === 'read-only' ? 'plan' : sandbox === 'workspace-write' ? 'approval' : null;
  }
  if (policy.provider === 'antigravity-acp' || policy.provider === 'workbuddy-code') {
    if (values.permission_mode === 'auto') return 'native-auto';
    if (policy.provider === 'workbuddy-code' && values.permission_mode === 'dontAsk') return 'preapproved';
    if (policy.provider === 'antigravity-acp' && values.permission_mode === 'accept-edits') return 'workspace-write';
  } else if (policy.provider !== 'claude-cli') return null;
  if (values.permission_mode === 'acceptEdits') return 'workspace-write';
  if (values.permission_mode === 'default') return 'approval';
  return values.permission_mode === 'plan' ? 'plan' : null;
}

/** Never show a cached label for a different session, owner or engine. */
export function usePermissionStatus(session: string | null, agent: string, locked: boolean,
  liveMode?: 'read-only' | 'workspace-write' | null) {
  const { t } = useTranslation();
  const draft = useWorkbenchStore(draftPermissionChoice);
  const current = useSessionPolicyStore(state => state.state);
  const scope = sessionPolicyScope(session, agent);
  const record = !locked && scope && sameSessionPolicyScope(scope, current.scope) && current.status === 'ready'
    ? current.policy : null;
  const full = !!record && includesFullAccess(record);
  const title = t('executionPolicy.title');
  if (liveMode && session) {
    return { title, label: t(liveMode === 'read-only' ? 'executionPolicy.callRead' : 'executionPolicy.callWorkspace'),
      elevated: false };
  }
  if (locked || scope && !record) return { title, label: '', elevated: false };
  if (full) return { title, label: t('accessReview.title'), elevated: true };
  const label = !scope ? (draft === 'workspace-write' ? 'workspaceDefault' : draft) :
    record ? policySelection(record) : null;
  return { title, label: label ? t('executionPolicy.' + label) : '', elevated: false };
}
