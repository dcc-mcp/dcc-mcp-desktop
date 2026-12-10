/**
 * Staged refresh helpers.
 *
 * The workbench used to fire every fetch at once, so a single paint competed
 * with feed loading, artifact listing and trace-log downloads. Stages keep the
 * data the user is looking at ahead of background bookkeeping.
 */

export interface RefreshStage {
  name: string;
  /** Work that must finish before the next stage starts. */
  run: () => Promise<unknown>;
}

/** Run stages in order; within a stage the caller decides parallelism. */
export async function runStages(stages: RefreshStage[]): Promise<void> {
  for (const stage of stages) {
    try {
      await stage.run();
    } catch {
      // A failed stage must not block the rest: the UI degrades per panel.
    }
  }
}

type IdleHandle = { cancel: () => void };

const hasIdleCallback = (): boolean =>
  typeof globalThis.requestIdleCallback === 'function';

/**
 * Defer background work until the browser is idle (or shortly after paint when
 * `requestIdleCallback` is unavailable, e.g. in tests or older WebView2).
 */
export function deferToIdle(
  work: () => void,
  options: { timeoutMs?: number; fallbackMs?: number } = {},
): IdleHandle {
  const fallbackMs = options.fallbackMs ?? 800;

  if (hasIdleCallback()) {
    const handle = globalThis.requestIdleCallback(() => work(), {
      timeout: options.timeoutMs ?? 2000,
    });
    return {
      cancel: () => globalThis.cancelIdleCallback?.(handle),
    };
  }

  const timer = setTimeout(work, fallbackMs);
  return { cancel: () => clearTimeout(timer) };
}
