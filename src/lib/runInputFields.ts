/** Names from CueMesh's run schema shared by admission, history and diagnostics. */
export const scalarOptions = ['model', 'effort', 'tier', 'permission_mode'] as const;

const runFields = new Set([
  'content', 'context', 'source', 'lane', 'parent_run_id', 'dcc_lock', 'note', 'mode', 'options',
  ...[...scalarOptions, 'skill_ids', 'orchestration', 'mobile_emulator', 'persistent'].map(key => 'options.' + key),
]);

export function isRunInputField(field: string): boolean {
  return runFields.has(field);
}
