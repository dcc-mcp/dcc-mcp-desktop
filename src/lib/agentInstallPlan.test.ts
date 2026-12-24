import { describe, expect, it } from 'vitest';
import { allAgentInstallPlans, getAgentInstallPlan, isManagedAgentInstall } from './agentInstallPlan';

describe('agent installation plans', () => {
  it('uses only fixed VX commands for managed tools', () => {
    const managed = allAgentInstallPlans().filter((plan) => plan.support === 'vx');
    expect(managed.length).toBeGreaterThan(4);
    expect(managed.every((plan) => plan.displayCommand?.startsWith('vx install ') || plan.displayCommand?.startsWith('vx pkg install '))).toBe(true);
    expect(managed.some((plan) => plan.displayCommand === 'vx install node@22')).toBe(true);
  });

  it('keeps the current VX shim-writing installer blocked until a no-shim contract exists', () => {
    const plan = getAgentInstallPlan('codex');
    expect(plan?.displayCommand).toBe('vx install codex');
    expect(plan?.managedEntrypointAvailable).toBe(true);
    expect(plan?.executionAllowed).toBe(false);
  });

  it('keeps unsupported products on official guidance', () => {
    for (const id of ['workbuddy', 'cursor', 'antigravity']) {
      const plan = getAgentInstallPlan(id);
      expect(plan?.support).toBe('official');
      expect(plan?.displayCommand).toBeNull();
      expect(isManagedAgentInstall(plan)).toBe(false);
    }
  });

  it('does not match unrelated same-name products', () => {
    expect(getAgentInstallPlan('agent.exe')).toBeUndefined();
    expect(getAgentInstallPlan('unknown')).toBeUndefined();
    expect(getAgentInstallPlan('copilot')?.id).toBe('github-copilot');
  });
});
