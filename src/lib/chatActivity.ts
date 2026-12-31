import type { AgentActivity, AgentSourceItem, AgentStreamingStatus } from '@auroraview/agent-ui';
import type { CueMeshPromptEvent } from '../api/cuemeshClient';
import type { ExecutionStep } from '../types/workbench';
import type { PersonaState } from '../vendor/conversation/Persona';
import { isBusyActivity } from './assistantExecution';
import { parseCommandReceipt } from './commandReceipts';
import { isPublicProgressStep, publicProgressLabel } from './publicProgress';

import type { ReasoningDisplayMode } from '../types/ecosystem';

/** A provider can put the shell line in tool_name. Prefer its typed native kind. */
export function eventToolName(event: Pick<CueMeshPromptEvent, 'data'>) {
  const { tool_name: name, kind, tool_transport: transport } = event.data;
  if (transport !== 'mcp' && (kind === 'fileChange' || kind === 'webSearch' || kind === 'commandExecution')) {
    return kind;
  }
  return typeof name === 'string' ? name.trim() || undefined : undefined;
}

export function visibleActivitySteps(steps: readonly ExecutionStep[], displayMode?: ReasoningDisplayMode) {
  return steps.filter(step => {
    if (step.id.startsWith('step_cuemesh_') || step.id === 'step_mem_layers' ||
        /^(?:5-Layer Personal Context|CueMesh Run)/i.test(step.text)) return false;
    if (displayMode === 'steps_only' && (step.kind === 'summary' || isPublicProgressStep(step))) return false;
    return true;
  });
}

export function latestProgressSummary(steps: readonly ExecutionStep[]): string | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step.kind === 'summary') {
      const text = publicActivityText(step.text);
      if (text) return text;
    }
  }
  return undefined;
}

export function activityStatus(
  phase: PersonaState, streaming: boolean, steps: readonly ExecutionStep[], interrupted = false,
): AgentStreamingStatus {
  if (phase === 'waiting' || interrupted) return 'paused';
  if (phase === 'failed') return 'error';
  if (streaming) {
    if (!isBusyActivity(phase)) return 'paused';
    return phase === 'thinking' ? 'thinking' : phase === 'speaking' ? 'streaming' : 'running';
  }
  if (steps.some(step => step.status === 'failed' && !step.cancelled)) return 'error';
  return steps.some(step => step.status === 'running' || step.cancelled) ? 'paused' : 'done';
}

/** Only public labels and the bounded receipt summary. Never arguments, log grants or reasoning. */
export function publicActivityText(value: string) {
  if (typeof value !== 'string') return '';
  return value.slice(0, 1024)
    .replace(/^(?:dcc-studio-bridge\s*·\s*|mcp__[^_]+__)/i, '')
    .replace(/https?:\/\/[^\s<>"']+/gi, '')
    .replace(/(?:file:\/\/|[a-z]:[\\/]|\\\\|~[\\/]|(?<![\w.])\/(?=[\w.-]+\/))[^\r\n]*/gi, '…')
    .replace(/(?:authorization|bearer|(?:read[_-]?)?token|api[_-]?key|password|secret)["']?[\s:=]+[^\r\n]*/gi, '…')
    .trim();
}

export function commandSummary(event: CueMeshPromptEvent): ExecutionStep['command'] {
  const receipt = parseCommandReceipt(event.data.command_receipt);
  if (!receipt || receipt.run_id !== event.data.run_id ||
      (event.data.attempt != null && receipt.attempt !== event.data.attempt)) return;
  return { exitCode: receipt.exit_code, output: receipt.output_summary && publicActivityText(receipt.output_summary),
    ...(Number.isFinite(receipt.elapsed_ms) ? { elapsedMs: receipt.elapsed_ms } : {}) };
}

export function publicActivities(steps: readonly ExecutionStep[], active: boolean): AgentActivity[] {
  return steps.filter(step => step.kind !== 'summary').map(step => {
    const status = step.resultUnknown ? 'pending' : step.cancelled ? 'cancelled' : step.status === 'done' ? 'completed'
      : step.status === 'failed' ? 'failed' : active ? 'running' : 'pending';
    const title = publicActivityText(step.text) || '…';
    const progressTitle = publicProgressLabel(step);
    if (isPublicProgressStep(step)) {
      return { id: step.id, kind: 'tool', status, name: progressTitle || '…', output: step.durationMs };
    }
    return step.command
      ? { id: step.id, kind: 'command', status, command: title,
          exitCode: step.command.exitCode, output: step.command.output && publicActivityText(step.command.output) }
      : { id: step.id, kind: 'tool', status, name: title, output: step.durationMs };
  });
}

/** Preserve paired delimiters in paths and IPv6 hosts while trimming surrounding prose. */
function trimCitationUrl(raw: string) {
  let parentheses = 0;
  let brackets = 0;
  let end = 0;
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];
    if (char === '(') parentheses++;
    if (char === '[') brackets++;
    if (char === ')') {
      if (!parentheses) continue;
      parentheses--;
    }
    if (char === ']') {
      if (!brackets) continue;
      brackets--;
    }
    if (!'.,;:!?'.includes(char)) end = i + 1;
  }
  return raw.slice(0, end);
}

export function activitySources(steps: readonly ExecutionStep[]): AgentSourceItem[] {
  const sources = new Map<string, AgentSourceItem>();
  for (const step of steps) {
    for (const [raw] of step.text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
      try {
        const url = new URL(trimCitationUrl(raw));
        if (url.username || url.password || url.search || url.hash || url.href.length > 2048) continue;
        sources.set(url.href, { id: url.href, title: url.hostname, url: url.href });
        if (sources.size === 12) return [...sources.values()];
      } catch {
        // Incomplete URLs are not actionable.
      }
    }
  }
  return [...sources.values()];
}

export function settledSteps(steps: ExecutionStep[], status: string): ExecutionStep[] {
  return steps.map(step => {
    if (step.status !== 'running') return step;
    const failed = status === 'failed' || status === 'cancelled';
    return {
      ...step, status: failed ? 'failed' : 'done', cancelled: status === 'cancelled',
      generatedImage: step.generatedImage?.status === 'generating'
        ? { ...step.generatedImage, status: failed ? 'failed' : 'done' } : step.generatedImage,
    };
  });
}
