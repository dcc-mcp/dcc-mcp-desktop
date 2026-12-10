import type { AutonomousTaskItem, ChatTurn, WorkbenchThread } from '../types/workbench';

/**
 * Triggers that belong to the background sensor, not to the person typing.
 *
 * A scene patrol ("恢复场景巡检") is created by the DCC sensor on idle/changes or
 * on an interval. It is system bookkeeping, so it must not occupy the chat
 * queue: the Goals panel still lists everything, the composer only surfaces
 * goals the user actually asked for.
 */
const SYSTEM_TRIGGERS = new Set(['idle', 'dcc_change', 'interval']);

/** Titles the sensor generates for its own housekeeping work. */
const SYSTEM_TITLE_PATTERN = /(场景巡检|scene\s*patrol|auto\s*scan|健康巡检|health\s*check)/i;

/** Markers for background proactive heartbeat / patrol check-in turns and threads. */
const PROACTIVE_TEXT_PATTERN =
  /(^\[Proactive Check-in\b|World Sensor Snapshot:|HEARTBEAT\.md|主动巡检|环境变化主动感知|\[HEARTBEAT_OK\])/i;

export function isSystemTask(task: Pick<AutonomousTaskItem, 'trigger_kind' | 'title'>): boolean {
  if (SYSTEM_TRIGGERS.has(String(task.trigger_kind))) return true;
  return SYSTEM_TITLE_PATTERN.test(task.title ?? '');
}

/** True when a chat turn is a background proactive check-in that belongs in logs, not foreground chat. */
export function isProactiveTurn(turn: Pick<ChatTurn, 'source' | 'userText' | 'thoughtText'>): boolean {
  if (String(turn.source ?? '').trim().toLowerCase() === 'proactive') return true;
  if (PROACTIVE_TEXT_PATTERN.test(turn.userText ?? '')) return true;
  if (turn.thoughtText && /proactive worker dispatched HEARTBEAT\.md/i.test(turn.thoughtText)) {
    return true;
  }
  return false;
}

/** True when a sidebar thread is an automated proactive check-in thread. */
export function isProactiveThread(thread: Pick<WorkbenchThread, 'title'>): boolean {
  return PROACTIVE_TEXT_PATTERN.test(thread.title ?? '');
}

/** Tasks worth showing above the composer: unfinished and user-initiated. */
export function userFacingGoals(tasks: AutonomousTaskItem[] | undefined): AutonomousTaskItem[] {
  return (tasks ?? []).filter((task) => task.status !== 'completed' && !isSystemTask(task));
}

/** Everything still open, including system patrols: used by the Goals panel. */
export function allOpenGoals(tasks: AutonomousTaskItem[] | undefined): AutonomousTaskItem[] {
  return (tasks ?? []).filter((task) => task.status !== 'completed');
}
