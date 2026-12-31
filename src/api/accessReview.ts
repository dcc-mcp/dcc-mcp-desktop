import type { SessionPolicy } from './sessionPolicy';

export type AccessReviewBlock =
  | 'draft' | 'continuous' | 'inCall' | 'busy' | 'checking' | 'readFailed' | 'readOnly'
  | 'revoked' | 'provider' | 'hostRequired' | 'localConnection' | 'localOwner'
  | 'localChat' | 'registration' | 'background' | 'hostProfile' | 'stale'
  | 'unverified' | 'runtime' | 'pending' | 'engineOverride';

export type AccessReviewStatus = {
  state: 'checking' | 'unavailable' | 'needs_local_review' | 'confirmed';
  reason: AccessReviewBlock | null;
  agentCanGrant: false;
};

// Explanations are never consulted to authorize a transition. They belong to
// one authenticated read and must not survive serialization or switch account.
const blocks = new WeakMap<SessionPolicy, AccessReviewBlock>();

export function rememberReviewBlock(policy: SessionPolicy, reason: AccessReviewBlock | null) {
  if (reason) blocks.set(policy, reason);
  else blocks.delete(policy);
}

export function reviewBlock(policy: SessionPolicy): AccessReviewBlock | undefined {
  return blocks.get(policy);
}

export function nativeReviewBlock(error: unknown): AccessReviewBlock {
  switch (error) {
    case 'policy_focus_required': return 'background';
    case 'policy_host_profile': return 'hostProfile';
    case 'policy_no_launcher': return 'registration';
    case 'policy_unmanaged': return 'localConnection';
    case 'policy_busy': return 'busy';
    case 'policy_conflict':
    case 'policy_stale': return 'stale';
    default: return 'unverified';
  }
}

export function describeReview(reason: AccessReviewBlock | null, confirmed = false): AccessReviewStatus {
  return {
    state: reason === 'checking' ? 'checking' : reason ? 'unavailable' : confirmed ? 'confirmed' : 'needs_local_review',
    reason, agentCanGrant: false,
  };
}
