/** Resolve a stable folder label for cross-end session trees. */
export function resolveExternalProjectName(
  spaceName?: string | null,
  projectDir?: string | null,
): string | undefined {
  const space = spaceName?.trim();
  if (space && space !== '~' && space !== '/' && space !== '\\') return space;

  const path = projectDir?.trim().replace(/[\\/]+$/, '');
  if (!path) return undefined;
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || undefined;
}
