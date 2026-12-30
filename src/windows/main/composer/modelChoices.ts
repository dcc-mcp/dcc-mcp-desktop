import { BUILT_IN_RUNTIME_OPTIONS, runtimeIdForAgent } from '../../../lib/runtimeCatalog';
import { isWrapperAgentId } from '../../../lib/modelCompatibility';
import type { CueMeshRuntimeEntry, ModelOptionItem } from '../../../types/workbench';

/** A provider name or an agent ID by itself is not a request to change the global backend. */
export function currentRuntime(
  agentId: string, runtimes: readonly CueMeshRuntimeEntry[],
  catalogBackend?: string | null, wrapperDefault?: string | null,
): string {
  const runtime = runtimes.find(row => row.agent_id === agentId);
  const entry = [runtime?.entrypoints?.acp, runtime?.entrypoints?.model].find(
    option => option?.protocol && option.available !== false && option.configured !== false,
  );
  const sources = BUILT_IN_RUNTIME_OPTIONS.filter(item => item.protocol === entry?.protocol);
  if (sources.length === 1) return sources[0].id;
  if (agentId === 'workbuddy' || agentId === 'workbuddy-code') return 'workbuddy';
  if (agentId === 'codebuddy') return 'codebuddy';
  const named = BUILT_IN_RUNTIME_OPTIONS.find(item => item.id === runtime?.provider);
  if (named) return named.id;
  if (isWrapperAgentId(agentId)) return catalogBackend || wrapperDefault || runtimeIdForAgent(agentId) || 'current';
  return runtimeIdForAgent(agentId) || catalogBackend || 'current';
}

function modelRank(model: ModelOptionItem, selected: string, engine: string) {
  if (model.value === selected) return -1;
  const text = model.value + ' ' + model.label;
  if (engine === 'claude-code') {
    if (/sonnet|opus|claude/i.test(text)) return 0;
    return /haiku|default/i.test(text) ? 1 : 2;
  }
  if (engine === 'codex' ? /codex|gpt-5|o3|o4/i.test(text) :
    /claude|sonnet|opus|gemini|workbuddy|cursor|default/i.test(text)) return 0;
  return /gpt-4|default/i.test(text) ? 1 : 2;
}

/** Preserve the provider's order among peers and keep explicit routing groups distinct. */
export function modelChoices(models: readonly ModelOptionItem[], selected: string, engine: string, query: string) {
  const search = query.trim().toLowerCase();
  const direct: ModelOptionItem[] = [];
  const routes: ModelOptionItem[] = [];
  for (const model of models) {
    if (!model?.value || !(model.value + ' ' + model.label).toLowerCase().includes(search)) continue;
    const routed = /^auto\//i.test(model.value) || /routing\s*group/i.test(model.label);
    (routed ? routes : direct).push(model);
  }
  direct.sort((a, b) => modelRank(a, selected, engine) - modelRank(b, selected, engine));
  return { direct, routes };
}
