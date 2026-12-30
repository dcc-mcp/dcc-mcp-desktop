/**
 * Pure navigation history and thread status glyph helpers for the workspace shell.
 *
 * Kept UI-free so back/forward traversal, deduplication, and thread status badges
 * can be verified deterministically in unit tests.
 */

import type { ExecutionStep, RailViewId, WorkbenchThread } from '../types/workbench';
import type { WorkspaceModeId } from '../config/workspaceModes';

export type ProjectContextBarMode = 'full' | 'bound-pill' | 'hidden';

/**
 * Progressive thread-aware workspace-context disclosure:
 * - Personal Agent main conversations stay clean and project-free even inside
 *   the unified engineering workbench, unless the user explicitly opens workspace
 *   binding or has attached a repository.
 * - Dedicated coding or dispatched task threads in the engineering workbench dock
 *   the full Host / Project / Git strip immediately.
 */
export function resolveProjectContextBarMode(opts: {
  workspaceMode: WorkspaceModeId;
  hasBoundProject: boolean;
  explicitlyExpanded: boolean;
  isPersonalThread?: boolean;
}): ProjectContextBarMode {
  if (opts.explicitlyExpanded) return 'full';
  if (opts.isPersonalThread) return opts.hasBoundProject ? 'bound-pill' : 'hidden';
  if (opts.workspaceMode === 'studio') return 'full';
  if (opts.hasBoundProject) return 'bound-pill';
  return 'hidden';
}

export interface TurnEditedFileSummary {
  id: string;
  name: string;
  path: string;
  added: number;
  removed: number;
}

/**
 * Extract a deduplicated list of edited workspace files from turn execution steps
 * for the inline collapsed File-Diff summary card.
 */
export function extractTurnEditedFiles(steps: ExecutionStep[] | undefined): TurnEditedFileSummary[] {
  if (!Array.isArray(steps) || steps.length === 0) return [];
  const byKey = new Map<string, TurnEditedFileSummary>();
  for (const step of steps) {
    // A `write_file` start populates `step.file` before the write succeeds. Only
    // steps that completed are confirmed edits; a failed/running attempt must
    // not be reported as if the file were actually changed.
    if (step.status !== 'done') continue;
    const file = step.file;
    if (!file || (!file.path && !file.name)) continue;
    const key = (file.path || file.name).trim();
    const added = typeof file.added === 'number' && Number.isFinite(file.added) ? Math.max(0, file.added) : 0;
    const removed = typeof file.removed === 'number' && Number.isFinite(file.removed) ? Math.max(0, file.removed) : 0;
    const existing = byKey.get(key);
    if (existing) {
      existing.added += added;
      existing.removed += removed;
    } else {
      byKey.set(key, {
        id: file.id || key,
        name: file.name || key.split(/[\\/]/).pop() || key,
        path: file.path || key,
        added,
        removed,
      });
    }
  }
  return Array.from(byKey.values());
}

export interface NavHistoryEntry {
  railView: RailViewId;
  threadId: string | null;
}

export interface NavHistoryState {
  entries: NavHistoryEntry[];
  index: number;
}

export type ThreadStatusGlyph =
  | 'running'
  | 'live-call'
  | 'error'
  | 'branch-error'
  | 'branch-done'
  | 'branch'
  | 'voice'
  | 'done'
  | 'none';

export function sameNavEntry(a: NavHistoryEntry | undefined, b: NavHistoryEntry): boolean {
  if (!a) return false;
  return a.railView === b.railView && (a.threadId ?? null) === (b.threadId ?? null);
}

export function createNavHistory(initial: NavHistoryEntry): NavHistoryState {
  return { entries: [initial], index: 0 };
}

export function pushNavHistory(
  state: NavHistoryState,
  next: NavHistoryEntry,
  maxEntries = 40,
): NavHistoryState {
  const safeIndex = Math.max(0, Math.min(state.index, Math.max(0, state.entries.length - 1)));
  const current = state.entries[safeIndex];
  if (sameNavEntry(current, next)) {
    return state;
  }
  const sliced = state.entries.slice(0, safeIndex + 1);
  sliced.push({ railView: next.railView, threadId: next.threadId ?? null });
  const trimmed = sliced.length > maxEntries ? sliced.slice(sliced.length - maxEntries) : sliced;
  return {
    entries: trimmed,
    index: trimmed.length - 1,
  };
}

export function stepNavHistory(
  state: NavHistoryState,
  delta: -1 | 1,
): { state: NavHistoryState; entry: NavHistoryEntry } | null {
  const nextIndex = state.index + delta;
  if (nextIndex < 0 || nextIndex >= state.entries.length) {
    return null;
  }
  const entry = state.entries[nextIndex];
  if (!entry) return null;
  return {
    state: { entries: state.entries, index: nextIndex },
    entry,
  };
}

/**
 * Derive a single compact visual status glyph for a sidebar thread row.
 */
export function resolveThreadStatusGlyph(
  thread: Pick<WorkbenchThread, 'turns' | 'running' | 'threadKind' | 'hasVoice' | 'worktreePath' | 'forkedFrom'>,
  opts: { isBusy: boolean; isLiveCall: boolean },
): ThreadStatusGlyph {
  if (opts.isBusy || thread.running) return 'running';
  if (opts.isLiveCall) return 'live-call';

  const latestTurn = thread.turns.length > 0 ? thread.turns[thread.turns.length - 1] : null;
  const hasError = Boolean(
    latestTurn?.errorText?.trim() ||
      latestTurn?.steps?.some((st) => st.status === 'failed' && !st.cancelled),
  );
  const hasCompletedReply = Boolean(latestTurn?.replyMarkdown?.trim()) && !hasError;
  const isBranch = Boolean(thread.worktreePath || thread.forkedFrom);

  if (isBranch) {
    if (hasError) return 'branch-error';
    if (hasCompletedReply) return 'branch-done';
    return 'branch';
  }
  if (hasError) return 'error';
  if (thread.threadKind === 'voice' || thread.hasVoice) return 'voice';
  if (hasCompletedReply) return 'done';
  return 'none';
}
