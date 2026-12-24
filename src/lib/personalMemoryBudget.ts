import type { PersonalMemoryGauge } from '../types/workbench';

type GaugeReceipt = Partial<PersonalMemoryGauge> & {
  used_bytes?: number;
  used_lines?: number;
  ratio?: number;
};

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function percent(value: unknown, multiplier = 1): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.min(100, value * multiplier)
    : undefined;
}

/** Project the saved index only. Never count an unsaved draft or a topic as MEMORY.md. */
export function personalMemoryBudget(receipt?: GaugeReceipt | null, memoryMd?: string | null) {
  const text = typeof memoryMd === 'string' ? memoryMd : undefined;
  // CueMesh counts UTF-8 bytes and Rust str::lines(), excluding the final terminator.
  const lines = count(receipt?.lines) ?? count(receipt?.used_lines) ?? (text === undefined
    ? undefined
    : (text.match(/\n/g)?.length ?? 0) + (text && !text.endsWith('\n') ? 1 : 0));
  const bytes = count(receipt?.bytes) ?? count(receipt?.used_bytes)
    ?? (text === undefined ? undefined : new TextEncoder().encode(text).length);
  const maxLines = count(receipt?.max_lines) || 200;
  const maxBytes = count(receipt?.max_bytes) || 24 * 1024;
  const reported = percent(receipt?.pct) ?? percent(receipt?.ratio, 100);
  if (lines === undefined && bytes === undefined && reported === undefined) return null;

  const pct = reported ?? Math.min(100,
    Math.round(100 * Math.max((lines ?? 0) / maxLines, (bytes ?? 0) / maxBytes)));
  const capacity = maxBytes < 1024
    ? `${bytes ?? '—'} / ${maxBytes} B`
    : `${bytes === undefined ? '—' : (bytes / 1024).toFixed(1)} / ${Number((maxBytes / 1024).toFixed(1))} KB`;
  const label = `${lines ?? '—'} / ${maxLines} lines · ${capacity}`;
  return { label, pct };
}
