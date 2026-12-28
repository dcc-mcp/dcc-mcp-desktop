import { memo } from 'react';
import { Sparkles } from 'lucide-react';
import { agentBrandMark } from './agentBrandMarks';

export function normalizeExternalSourceId(raw?: string | null): string {
  const s = (raw || '').trim().toLowerCase();
  if (s === 'claude' || s === 'claude-code' || s === 'claudecode') return 'claude-code';
  if (s === 'codex' || s === 'openai-codex') return 'codex';
  if (s === 'antigravity' || s === 'agy' || s === '反重力') return 'antigravity';
  if (s === 'codebuddy' || s === 'codebuddy-code') return 'codebuddy';
  if (s === 'workbuddy' || s === 'workbuddy-code') return 'workbuddy';
  if (s === 'openmausbot' || s === 'mausbot' || s === 'openclaw') return 'openmausbot';
  if (s === 'grok-bot' || s === 'grokbot' || s === 'grok') return 'grok-bot';
  if (s === 'dsh' || s === 'deepseek' || s === 'deepseek-harness') return 'dsh';
  return s || 'generic';
}

export function externalSourceLabel(raw?: string | null): string {
  const id = normalizeExternalSourceId(raw);
  if (id === 'cuemesh') return 'CueMesh';
  if (id === 'copilot') return 'GitHub Copilot';
  if (raw?.trim().toLowerCase() === 'openclaw') return 'OpenClaw';
  return agentBrandMark(id)?.label ?? (raw || '外部会话');
}

/** Display aliases are separate from external session routing identifiers. */
export const ExternalSourceIcon = memo(function ExternalSourceIcon({
  source,
  size = 15,
  className = '',
  showTooltip = false,
}: {
  source?: string | null;
  size?: number;
  className?: string;
  showTooltip?: boolean;
}) {
  const id = normalizeExternalSourceId(source);
  const label = externalSourceLabel(source);
  const Glyph = agentBrandMark(id)?.Icon;
  const wrapClass = `inline-flex shrink-0 items-center justify-center leading-none ${className}`;

  return (
    <span
      role="img"
      data-external-icon={id}
      title={showTooltip ? label : undefined}
      aria-label={label}
      className={wrapClass}
      style={{ width: size, minWidth: size, height: size, flexShrink: 0 }}
    >
      {id === 'cuemesh'
        ? <img src="/branding/cuemesh-mark-transparent.svg" alt="" width={size} height={size} className="object-contain" />
        : Glyph ? <Glyph size={size} aria-hidden="true" />
        : <Sparkles size={Math.max(12, size - 2)} aria-hidden className="text-[var(--dcc-muted)]" />}
    </span>
  );
});
