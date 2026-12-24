export interface OrchestrationPolicy {
  maxNestingDepth: number;
  autoCloseCompletedWorkers: boolean;
  allowCoordinatorApproval: boolean;
}

export const ORCHESTRATION_POLICY_STORAGE_KEY = 'dcc_buddy_orchestration_policy_v1';

export const DEFAULT_ORCHESTRATION_POLICY: OrchestrationPolicy = {
  maxNestingDepth: 4,
  autoCloseCompletedWorkers: true,
  allowCoordinatorApproval: false,
};

export function normalizeOrchestrationPolicy(
  raw?: Partial<OrchestrationPolicy> | null,
): OrchestrationPolicy {
  const depth =
    typeof raw?.maxNestingDepth === 'number' && Number.isFinite(raw.maxNestingDepth)
      ? Math.max(1, Math.min(8, Math.round(raw.maxNestingDepth)))
      : DEFAULT_ORCHESTRATION_POLICY.maxNestingDepth;
  return {
    maxNestingDepth: depth,
    autoCloseCompletedWorkers:
      raw?.autoCloseCompletedWorkers !== undefined
        ? Boolean(raw.autoCloseCompletedWorkers)
        : DEFAULT_ORCHESTRATION_POLICY.autoCloseCompletedWorkers,
    allowCoordinatorApproval:
      raw?.allowCoordinatorApproval !== undefined
        ? Boolean(raw.allowCoordinatorApproval)
        : DEFAULT_ORCHESTRATION_POLICY.allowCoordinatorApproval,
  };
}

export function loadOrchestrationPolicy(): OrchestrationPolicy {
  if (typeof window === 'undefined') return { ...DEFAULT_ORCHESTRATION_POLICY };
  try {
    const raw = window.localStorage.getItem(ORCHESTRATION_POLICY_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ORCHESTRATION_POLICY };
    return normalizeOrchestrationPolicy(JSON.parse(raw) as Partial<OrchestrationPolicy>);
  } catch {
    return { ...DEFAULT_ORCHESTRATION_POLICY };
  }
}

export function saveOrchestrationPolicy(policy: OrchestrationPolicy): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      ORCHESTRATION_POLICY_STORAGE_KEY,
      JSON.stringify(normalizeOrchestrationPolicy(policy)),
    );
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export function formatOrchestrationPolicyDirective(policy: OrchestrationPolicy): string {
  const normalized = normalizeOrchestrationPolicy(policy);
  const parts = [
    `max-depth=${normalized.maxNestingDepth}`,
    `auto-close-workers=${normalized.autoCloseCompletedWorkers ? 'on' : 'off'}`,
    `coordinator-approval=${normalized.allowCoordinatorApproval ? 'on' : 'off'}`,
  ];
  return parts.join(', ');
}
