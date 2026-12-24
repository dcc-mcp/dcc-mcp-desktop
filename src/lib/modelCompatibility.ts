import type { CueMeshRuntimeEntry } from '../types/workbench';

const WRAPPER_AGENT_IDS = new Set(['voxy-lead', 'dcc-main']);

/** Return true for desktop wrapper agents whose backend follows `runtimeConfig.backend`. */
export function isWrapperAgentId(agentId: string | null | undefined): boolean {
  return WRAPPER_AGENT_IDS.has((agentId ?? '').trim().toLowerCase());
}

/** Return true when an Anthropic model is paired with the Codex backend. */
export function isIncompatibleModelBackendPair(
  model: string | null | undefined,
  backend: string | null | undefined,
): boolean {
  if ((backend ?? '').trim().toLowerCase() !== 'codex') return false;
  const value = (model ?? '').trim().toLowerCase();
  if (!value || value === 'default') return false;
  return /(^|[\/:_.-])(anthropic|claude|sonnet|opus|haiku)([\/:_.-]|$)/.test(`/${value}/`);
}

/** Pick the first compatible model for `backend`, preferring concrete values over `'default'`. */
export function pickCompatibleModel(
  models: ReadonlyArray<{ value: string }>,
  backend: string | null | undefined,
): string {
  const compatible = models
    .map((entry) => entry.value)
    .filter((value) => Boolean(value) && !isIncompatibleModelBackendPair(value, backend));
  return compatible.find((value) => value !== 'default') ?? compatible[0] ?? '';
}

function protocolToBackend(protocol: string | null | undefined): 'codex' | 'claude-code' | undefined {
  switch ((protocol ?? '').trim().toLowerCase()) {
    case 'codex-app-server':
      return 'codex';
    case 'claude-cli':
      return 'claude-code';
    default:
      return undefined;
  }
}

/**
 * Determine the authoritative execution backend for an agent.
 *
 * Runtime entrypoint protocol wins over cached catalog or wrapper settings so
 * a stale `runtimeConfig.backend` never blocks Claude assistants or leaks into
 * unrelated specialists.
 */
export function resolveExecutionBackend(params: {
  agentId?: string | null;
  runtimes?: ReadonlyArray<CueMeshRuntimeEntry>;
  catalogBackend?: string | null;
  runtimeConfigBackend?: string | null;
}): string | undefined {
  const agentId = (params.agentId ?? '').trim();
  const runtime = agentId
    ? params.runtimes?.find((row) => row.agent_id === agentId)
    : undefined;
  const entry =
    [runtime?.entrypoints?.acp, runtime?.entrypoints?.model].find(
      (row) => row?.available === true && row.configured === true,
    ) ??
    [runtime?.entrypoints?.acp, runtime?.entrypoints?.model].find(
      (row) => row?.available !== false && row?.configured !== false && Boolean(row?.protocol),
    );
  const fromProtocol = protocolToBackend(entry?.protocol);
  if (fromProtocol) return fromProtocol;

  if (!isWrapperAgentId(agentId)) {
    const lowerId = agentId.toLowerCase();
    if (lowerId.includes('codex')) return 'codex';
    if (lowerId.includes('claude')) return 'claude-code';
    const providerOrType = `${runtime?.provider ?? ''} ${runtime?.type ?? ''}`.toLowerCase();
    if (providerOrType.includes('codex')) return 'codex';
    if (providerOrType.includes('claude')) return 'claude-code';
    return params.catalogBackend?.trim() || undefined;
  }

  return params.catalogBackend?.trim() || params.runtimeConfigBackend?.trim() || undefined;
}
