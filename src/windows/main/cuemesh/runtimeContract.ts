import type { AgentRuntime, RuntimeProvider } from './client';

export function resolveRuntimeProvider(
  runtime: Pick<AgentRuntime, 'runtime_contract' | 'runtime_provider'> | null | undefined,
): RuntimeProvider | undefined {
  return runtime?.runtime_contract ?? runtime?.runtime_provider ?? undefined;
}
