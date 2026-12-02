import type { AgentRuntime, RuntimeEntrypoint } from './client';

/** Classify only the current Agent's advertised HTTP runtime ownership. */
export function managedWorkBuddyRuntime(runtimes: AgentRuntime[] | undefined, agentId: string) {
  const runtime = runtimes?.find((item) => item.agent_id === agentId);
  const entrypoint = runtime?.entrypoints.acp as RuntimeEntrypoint & { managed_runtime?: boolean } | undefined;
  if (!runtime || !entrypoint || entrypoint.transport !== 'workbuddy-http-acp'
    || entrypoint.runtime_configurable === false) return undefined;
  const availability = runtime.runtime_contract?.availability as
    (NonNullable<AgentRuntime['runtime_contract']>['availability'] & { managed_runtime?: boolean }) | null | undefined;
  // The managed HTTP discovery contract identifies its runtime by stage and
  // local configurability; unrelated HTTP endpoints do not imply ownership.
  if (entrypoint.runtime_configurable === true && (entrypoint.stage === 'stopped' || entrypoint.stage === 'initialized')) return true;
  if (entrypoint.managed_runtime === true || availability?.managed_runtime === true) return true;
  if (entrypoint.managed_runtime === false || availability?.managed_runtime === false) return false;
  return undefined;
}
