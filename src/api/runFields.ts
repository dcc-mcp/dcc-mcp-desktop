// Shared by request validation and by the display of rejected fields in old conversations.
export const scalarOptions = ['model', 'effort', 'tier', 'permission_mode'] as const;

export const runFields: ReadonlySet<string> = new Set([
  'content', 'context', 'source', 'lane', 'parent_run_id', 'dcc_lock', 'note', 'mode', 'options',
  ...[...scalarOptions, 'skill_ids', 'orchestration', 'mobile_emulator', 'persistent'].map(key => 'options.' + key),
]);
