export type PromptCardIntent = { edit: 'replace' | 'append'; text: string };

/** Prompt cards edit the local draft; they do not admit an agent run. */
export function applyPromptCardIntent(draft: string, intent: PromptCardIntent): string {
  if (intent.edit === 'replace' || !draft) return intent.text;
  return draft.includes(intent.text) ? draft : draft + (draft.endsWith('\n') ? '' : '\n') + intent.text;
}
