/**
 * Text shown in the browser address bar.
 * Unfocused + `showFull=false` collapses to a calm host/path form (Codex default);
 * focused or `showFull=true` always shows the exact URL.
 */
export function formatOmniboxUrl(value: string, focused: boolean, showFull: boolean): string {
  if (focused || showFull) return value;
  return value.replace(/^https?:\/\//i, '').replace(/\/$/, '');
}
