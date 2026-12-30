import type { ModelOptionItem } from '../types/workbench';

// A provider may append a default-mode switch after its strongest level.
export function effortScale(options: readonly ModelOptionItem[]) {
  const modes: ModelOptionItem[] = [];
  const levels: ModelOptionItem[] = [];
  for (const option of options) {
    if (option.disabled) continue;
    (/^(?:enabled|disabled|auto|default)$/i.test(option.value) ? modes : levels).push(option);
  }
  return { levels, modes };
}

export function effortTone(options: readonly ModelOptionItem[], value: string) {
  const index = options.findIndex(item => item.value === value);
  if (index < 0 || /^(?:none|off|disabled|auto)?$/i.test(value)) return 'idle';
  if (options.length <= 1) return 'fixed';
  if (/^(?:ultra|persistent)$/i.test(value)) return 'peak';
  const ratio = index / (options.length - 1);
  return ratio === 1 ? 'peak' : ratio >= 0.66 ? 'high' : ratio >= 0.33 ? 'middle' : 'low';
}

export function effortLabel(item?: ModelOptionItem) {
  const text = item?.label?.trim() || item?.value || '';
  return /^(none|minimal|low|medium|high|xhigh|max|ultra|persistent)$/i.test(text)
    ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}
