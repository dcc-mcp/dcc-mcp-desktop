import { invoke } from '@tauri-apps/api/core';
import type { CueMeshRunRecord } from './cuemeshClient';
import { isTauriShell, usesManagedCueMeshOrigin } from '../platform/platformAdapter';
import { nativeReviewBlock, rememberReviewBlock, type AccessReviewBlock } from './accessReview';
import {
  SessionPolicyError, samePolicyPrincipal, type SessionFullAccess, type SessionPolicy, type SessionPolicyScope,
} from './sessionPolicy';

interface NativeScope {
  session_id: string;
  agent_id: string;
  account_id: string;
  provider: string;
  expected_revision: number;
}

interface ConfirmedTurn {
  origin: string;
  fullAccess: NativeScope;
  content: string;
  context: Record<string, unknown>;
  options: Record<string, unknown>;
  stillCurrent(): boolean;
}

type NativeCall = (args: Record<string, unknown>) => Promise<unknown>;
type OwnerRead = { origin: string; current: () => boolean; read: () => Promise<SessionPolicy> };

function matches(value: unknown, scope: NativeScope): boolean {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return Object.entries(scope).every(([key, field]) => candidate[key] === field);
}

const attested = new WeakSet<SessionPolicy>();
export function hasPrivateRegistration(policy: SessionPolicy): boolean {
  return attested.has(policy);
}

/** Only an independently authenticated native review can implement this boundary. */
interface ForegroundPolicyClient {
  inspect(scope: SessionPolicyScope, policy: SessionPolicy, owner: Pick<OwnerRead, 'origin' | 'current'>): Promise<AccessReviewBlock | null>;
  prepare(scope: SessionPolicyScope, policy: SessionPolicy, owner: OwnerRead): Promise<SessionFullAccess | null>;
  submit(request: ConfirmedTurn): Promise<CueMeshRunRecord>;
}

/** IPC is only a request to the owning host. A public HTTP capability is never sufficient. */
export function nativePolicyClient(call: NativeCall): ForegroundPolicyClient {
  const request = async (origin: string, scope: NativeScope, action: Record<string, unknown>,
    rejected?: (block: AccessReviewBlock) => void) => {
    if (!usesManagedCueMeshOrigin(origin)) {
      rejected?.('localConnection');
      throw new SessionPolicyError('stale');
    }
    try {
      const reply = await call({ origin, scope, action });
      if (!usesManagedCueMeshOrigin(origin) || !reply || typeof reply !== 'object') throw new SessionPolicyError('unverified');
      return reply as Record<string, unknown>;
    } catch (cause) {
      rejected?.(nativeReviewBlock(cause));
      if (cause instanceof SessionPolicyError) throw cause;
      if (cause === 'policy_cancelled') throw new SessionPolicyError('cancelled');
      if (cause === 'policy_conflict') throw new SessionPolicyError('conflict');
      throw new SessionPolicyError('unverified');
    }
  };
  const binding = (selection: SessionPolicyScope, policy: SessionPolicy) => ({
    session_id: policy.session_id, agent_id: selection.agentId, account_id: policy.account_id,
    provider: policy.provider, expected_revision: policy.revision,
  });
  const check = async (owner: Pick<OwnerRead, 'origin' | 'current'>, scope: NativeScope,
    kind: 'inspect' | 'configure', rejected?: (reason: AccessReviewBlock) => void) => {
    if (!owner.current()) throw new SessionPolicyError('stale');
    const result = await request(owner.origin, scope, { kind }, rejected);
    if (!owner.current() || !matches(result.scope, scope) || result.verified !== true ||
        result.revision !== scope.expected_revision + Number(kind === 'configure')) throw new SessionPolicyError('unverified');
  };
  const inspect: ForegroundPolicyClient['inspect'] = async (selection, policy, owner) => {
    let failure: AccessReviewBlock = 'unverified';
    try {
      await check(owner, binding(selection, policy), 'inspect', reason => { failure = reason; });
      return null;
    } catch {
      return owner.current() ? failure : 'stale';
    }
  };
  return {
    inspect,
    async prepare(selection, policy, owner) {
      const scope = binding(selection, policy);
      const failure = await inspect(selection, policy, owner);
      rememberReviewBlock(policy, failure);
      if (failure) return null;
      policy.capabilities.full_access_per_run = true;
      attested.add(policy);
      const fingerprint = JSON.stringify(policy);
      const current = (other: SessionPolicyScope | null) => owner.current() &&
        other?.sessionId === selection.sessionId && other.agentId === selection.agentId &&
        other.connectionRevision === selection.connectionRevision && JSON.stringify(policy) === fingerprint;
      let used = false;
      return {
        policy, current,
        async confirm(stillCurrent) {
          if (used || !current(selection) || !stillCurrent()) throw new SessionPolicyError('stale');
          used = true;
          await check(owner, scope, 'configure');
          const saved = await owner.read();
          const mode = scope.provider === 'claude-cli' ? 'bypassPermissions' :
            scope.provider === 'codex-app-server' ? 'danger-full-access' : 'fullAccess';
          if (!current(selection) || !stillCurrent() || !samePolicyPrincipal(policy, saved) ||
              saved.session_id !== scope.session_id || saved.provider !== scope.provider || saved.revoked ||
              saved.revision !== policy.revision + 1 || saved.sync_state !== 'configured' ||
              saved.effective || saved.proven_callable || saved.desired?.permission_mode !== mode ||
              saved.configured?.permission_mode !== mode || saved.execution_class !== 'elevated_bypass') {
            throw new SessionPolicyError('unverified');
          }
          return saved;
        },
        async verify(stillCurrent) {
          if (!current(selection) || !stillCurrent()) throw new SessionPolicyError('stale');
          await check(owner, scope, 'inspect');
          if (!current(selection) || !stillCurrent()) throw new SessionPolicyError('stale');
        },
      };
    },
    async submit({ origin, fullAccess: scope, content, context, options, stillCurrent }) {
      const attrs = context?.attrs;
      if (!stillCurrent() || context?.kind !== 'other' || context.app !== 'desktop' || context.origin_source !== 'desktop' ||
          Object.keys(context).some(k => !['kind', 'app', 'origin_source', 'attrs'].includes(k)) ||
          !attrs || typeof attrs !== 'object' || Array.isArray(attrs) || Object.keys(attrs).length ||
          Object.keys(options).some(k => !['model', 'effort', 'tier'].includes(k))) {
        throw new SessionPolicyError('unsafe');
      }
      const reply = await request(origin, scope, { kind: 'submit', content, options });
      if (!matches(reply.full_access, scope) || reply.session_id !== scope.session_id ||
          reply.agent_id !== scope.agent_id || typeof reply.id !== 'string' || !reply.id || reply.status !== 'running') {
        throw new SessionPolicyError('unverified');
      }
      return reply as unknown as CueMeshRunRecord;
    },
  };
}

export const foregroundPolicyClient: ForegroundPolicyClient | null = isTauriShell()
  ? nativePolicyClient(args => invoke('desktop_foreground_policy', args)) : null;
