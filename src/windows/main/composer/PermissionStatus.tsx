import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useSessionPolicyStore, sameSessionPolicyScope, sessionPolicyScope } from '../../../stores/sessionPolicy';
import { includesFullAccess } from '../../../stores/foregroundPolicy';
import { draftPermissionChoice, useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { nativePolicyIssue, scopedExecutionSandbox, type ObservedReadOnly, type SessionPolicy, type SessionPolicyChoice } from '../../../api/sessionPolicy';

/** A trusted, scope-matched native readback reveals the bounded sandbox even
 * when no preference was ever configured (for example the read-only first task).
 * Never elevates a session: only exact read-only / on-request qualifies, and
 * full access still fails closed. Interactive bounded engines may still ask for
 * approval, so this is display-only evidence, never a no-prompt choice. */
export function effectiveReadOnlySelection(policy: SessionPolicy): ObservedReadOnly {
  if (nativePolicyIssue(policy) !== null) return null;
  if (policy.revoked || policy.sync_state !== 'effective' || policy.last_source !== 'native_readback' ||
      !policy.proven_callable || (policy.execution_class !== 'interactive_bounded' &&
      policy.execution_class !== 'scoped_non_interactive')) return null;
  const effective = policy.effective;
  if (effective?.sandbox !== 'read-only' || effective.permission_mode !== 'read-only' ||
      effective.approval_policy !== 'on-request') return null;
  if (policy.desired?.sandbox === 'workspace-write' || policy.configured) return null;
  if (includesFullAccess(policy) || includesFullAccess({ ...policy, configured: effective, effective: null })) return null;
  return 'effectiveReadOnly';
}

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
  const loadPolicy = useSessionPolicyStore(state => state.load);
  const scope = sessionPolicyScope(session, agent);
  // On a cold start the shield shows the saved permission label before the
  // operator opens the menu. Only load when no policy has been read for scope.
  useEffect(() => {
    if (!scope || locked || liveMode || (current.scope && sameSessionPolicyScope(scope, current.scope))) return;
    void loadPolicy(scope);
  }, [scope, locked, liveMode, current.scope, loadPolicy]);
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
  const observed = record ? effectiveReadOnlySelection(record) : null;
  const label = !scope ? (draft === 'workspace-write' ? 'workspaceDefault' : draft) :
    record ? policySelection(record) ?? observed : null;
  return { title, label: label ? t('executionPolicy.' + label) : '', elevated: false };
}
