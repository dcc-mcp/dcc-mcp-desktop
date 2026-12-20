/** Return true when an Anthropic model is paired with the Codex backend. */
export function isIncompatibleModelBackendPair(
  model: string | null | undefined,
  backend: string | null | undefined,
): boolean {
  if ((backend ?? '').trim().toLowerCase() !== 'codex') return false;
  const value = (model ?? '').trim().toLowerCase();
  if (!value || value === 'default') return false;
  return /(^|[\/:_.-])(anthropic|claude|sonnet|opus|haiku)([\/:_.-]|$)/.test(`/${value}/`);
}
