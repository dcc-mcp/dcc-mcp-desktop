import { memo } from 'react';

export type ModelBrandKind =
  | 'openai'
  | 'anthropic'
  | 'google'
  | 'xai'
  | 'deepseek'
  | 'qwen'
  | 'generic';

export function resolveModelBrand(modelIdOrBackend?: string | null): ModelBrandKind {
  const s = (modelIdOrBackend || '').toLowerCase();
  if (
    s.includes('claude') ||
    s.includes('anthropic') ||
    s === 'sonnet' ||
    s === 'opus' ||
    s === 'haiku'
  ) {
    return 'anthropic';
  }
  if (
    s.includes('codex') ||
    s.includes('openai') ||
    s.includes('gpt') ||
    /^o[134](-|$)/.test(s) ||
    s.includes('chatgpt')
  ) {
    return 'openai';
  }
  if (s.includes('gemini') || s.includes('google')) {
    return 'google';
  }
  if (s.includes('grok') || s.includes('xai')) {
    return 'xai';
  }
  if (s.includes('deepseek')) {
    return 'deepseek';
  }
  if (s.includes('qwen') || s.includes('qwq')) {
    return 'qwen';
  }
  return 'generic';
}

/**
 * Crisp monochrome/subtle-accent SVG brand marks for model providers
 * (OpenAI/Codex, Anthropic/Claude, Google/Gemini, xAI/Grok, DeepSeek, Qwen).
 */
export const ModelProviderLogo = memo(function ModelProviderLogo({
  modelId,
  size = 14,
  className = '',
}: {
  modelId?: string | null;
  size?: number;
  className?: string;
}) {
  const brand = resolveModelBrand(modelId);

  if (brand === 'openai') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 ${className}`}
      >
        <path
          d="M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9 5.98 5.98 0 0 0 4.5 2.01 6.06 6.06 0 0 0 5.77-4.2 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.73-7.08ZM13.26 22.43a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.79.79 0 0 0 .4-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.5 4.5ZM3.6 18.3a4.47 4.47 0 0 1-.54-3.01l.14.08 4.78 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06l-4.84 2.79a4.5 4.5 0 0 1-6.13-1.64ZM2.34 7.9a4.49 4.49 0 0 1 2.37-1.97V11.6a.77.77 0 0 0 .39.68l5.81 3.35-2.02 1.17a.08.08 0 0 1-.07 0l-4.83-2.79A4.5 4.5 0 0 1 2.34 7.9Zm16.6 3.86-5.84-3.37 2.02-1.16a.08.08 0 0 1 .07 0l4.83 2.79a4.5 4.5 0 0 1-.68 8.11v-5.68a.79.79 0 0 0-.4-.69Zm2.01-3.02-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.66ZM8.31 12.86l-2.02-1.16a.08.08 0 0 1-.04-.06V6.07a4.5 4.5 0 0 1 7.38-3.45l-.14.08-4.78 2.76a.79.79 0 0 0-.4.68v6.72Zm1.1-2.37 2.6-1.5 2.6 1.5v3l-2.6 1.5-2.6-1.5v-3Z"
          fill="currentColor"
        />
      </svg>
    );
  }

  if (brand === 'anthropic') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 text-[#d97757] ${className}`}
      >
        <path
          d="M12 2.5v5.2m0 8.6v5.2M2.5 12h5.2m8.6 0h5.2M5.28 5.28l3.68 3.68m6.08 6.08 3.68 3.68M18.72 5.28l-3.68 3.68m-6.08 6.08-3.68 3.68"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (brand === 'google') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 text-[#60a5fa] ${className}`}
      >
        <path
          d="M12 2.5C12.8 8.1 15.9 11.2 21.5 12c-5.6.8-8.7 3.9-9.5 9.5-.8-5.6-3.9-8.7-9.5-9.5 5.6-.8 8.7-3.9 9.5-9.5Z"
          fill="currentColor"
        />
      </svg>
    );
  }

  if (brand === 'xai') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 ${className}`}
      >
        <path
          d="M4.5 19.5 19.5 4.5M8 4.5l8 15"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (brand === 'deepseek') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 text-[#60a5fa] ${className}`}
      >
        <circle cx="12" cy="12" r="8.2" stroke="currentColor" strokeWidth="1.9" />
        <path
          d="M8.5 13.2c1.2 1.8 5.8 1.8 7 0M9.5 9.5h.01M14.5 9.5h.01"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 text-[var(--dcc-muted)] ${className}`}
    >
      <circle cx="12" cy="12" r="7.5" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="12" cy="12" r="2.6" fill="currentColor" />
    </svg>
  );
});
