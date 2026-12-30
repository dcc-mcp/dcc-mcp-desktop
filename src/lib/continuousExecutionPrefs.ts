/** The current preference takes precedence over the retired Codex-only key. */
export function loadContinuousExecution(storage?: Pick<Storage, 'getItem'>): boolean {
  try {
    storage ??= typeof window !== 'undefined' ? window.localStorage : undefined;
    if (!storage) return false;
    const current = storage.getItem('dcc.execution.continuous');
    return current !== null ? current === '1' : storage.getItem('dcc.codex.continuous') === '1';
  } catch {
    return false;
  }
}
