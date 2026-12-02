export function uncertainAssignmentOutcome(cause: unknown): boolean {
  const detail = cause instanceof Error ? cause.message : String(cause);
  const match = /^CueMesh returned HTTP (\d{3})\b/i.exec(detail.trim());
  if (!match) return true;
  const status = Number(match[1]);
  return status < 400 || status >= 500 || status === 408 || status === 409 || status === 429;
}
