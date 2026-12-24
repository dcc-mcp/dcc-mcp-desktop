/**
 * Event-scoped incremental invalidation classifier.
 *
 * Prevents blanket multi-endpoint refreshes after every trivial chat turn or
 * read-only tool invocation by inspecting which tool categories actually ran.
 */

export interface ToolStepLike {
  toolName?: string;
  tool?: string;
  name?: string;
  label?: string;
  text?: string;
  status?: string;
}

export interface RunRefreshPlan {
  refreshTimeline: boolean;
  refreshLiveDccsAndFiles: boolean;
  refreshPersonalMemory: boolean;
  refreshAutomations: boolean;
}

const READ_ONLY_TOOL_RE =
  /^(?:web[_-]?search|fetch|read[_-]?file|list[_-]?dir|grep|glob|search[_-]?|recall[_-]?|get[_-]?desktop[_-]?(?:hotspots|environment)|inspect[_-]?|describe[_-]?|view[_-]?image|image[_-]?view|list[_-]?sessions|search[_-]?sessions)$/i;

const MEMORY_TOOL_RE =
  /(?:memory|remember|forget|episode|persona|identity|profile|heartbeat)/i;

const AUTOMATION_TOOL_RE =
  /(?:schedule|cron|automation|autonomy|goal|trigger|watcher|task[_-]?queue)/i;

const DCC_OR_FS_MUTATION_RE =
  /(?:dcc|maya|blender|houdini|unreal|max|nuke|photoshop|godot|write|edit|patch|delete|remove|move|rename|create|shell|bash|powershell|cmd|terminal|exec|run[_-]?command|git|render|export|import|scene|artifact|publish)/i;

export function isReadOnlyToolName(rawName: string | undefined | null): boolean {
  const name = (rawName ?? '').trim();
  if (!name) return false;
  return READ_ONLY_TOOL_RE.test(name);
}

/**
 * Determine the minimal set of workbench slices to refresh once a turn settles.
 *
 * - Pure conversation turns with zero tool steps skip workspace/DCC/memory/automation fetches.
 * - Turns that only called read-only tools skip workspace/DCC/memory/automation fetches.
 * - Mutating tools trigger only the affected slices (files/DCCs, memory, or automations).
 */
export function planPostRunRefresh(input: {
  steps: readonly ToolStepLike[];
  replyMarkdown?: string;
  isPersonalThread?: boolean;
}): RunRefreshPlan {
  const plan: RunRefreshPlan = {
    refreshTimeline: Boolean(input.isPersonalThread),
    refreshLiveDccsAndFiles: false,
    refreshPersonalMemory: false,
    refreshAutomations: false,
  };

  for (const step of input.steps) {
    const raw = (step.toolName || step.tool || step.name || step.label || step.text || '').trim();
    if (!raw) continue;
    if (isReadOnlyToolName(raw)) continue;

    const matchedMemory = MEMORY_TOOL_RE.test(raw);
    const matchedAutomation = AUTOMATION_TOOL_RE.test(raw);
    if (matchedMemory) {
      plan.refreshPersonalMemory = true;
    }
    if (matchedAutomation) {
      plan.refreshAutomations = true;
      plan.refreshPersonalMemory = true;
    }
    if (!matchedMemory && !matchedAutomation && DCC_OR_FS_MUTATION_RE.test(raw)) {
      plan.refreshLiveDccsAndFiles = true;
    }
  }

  // Fallback for unrecognized non-read-only MCP tools that might touch workspace state.
  if (
    !plan.refreshLiveDccsAndFiles &&
    !plan.refreshPersonalMemory &&
    !plan.refreshAutomations &&
    input.steps.some((step) => {
      const raw = (step.toolName || step.tool || step.name || step.label || step.text || '').trim();
      return raw.length > 0 && !isReadOnlyToolName(raw);
    })
  ) {
    plan.refreshLiveDccsAndFiles = true;
  }

  return plan;
}
