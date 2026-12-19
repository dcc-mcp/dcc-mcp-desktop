import { memo } from 'react';
import { Sparkles } from 'lucide-react';
import Antigravity from '@lobehub/icons/es/Antigravity';
import ClaudeCode from '@lobehub/icons/es/ClaudeCode';
import CodeBuddy from '@lobehub/icons/es/CodeBuddy';
import Codex from '@lobehub/icons/es/Codex';
import DeepSeek from '@lobehub/icons/es/DeepSeek';
import GrokBot from '@lobehub/icons/es/GrokBot';
import OpenClaw from '@lobehub/icons/es/OpenClaw';
import WorkBuddy from '@lobehub/icons/es/WorkBuddy';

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
  switch (normalizeExternalSourceId(raw)) {
    case 'codex':
      return 'Codex';
    case 'claude-code':
      return 'Claude Code';
    case 'antigravity':
      return '反重力';
    case 'codebuddy':
      return 'CodeBuddy';
    case 'workbuddy':
      return 'WorkBuddy';
    case 'openmausbot':
      return 'OpenMausBot';
    case 'grok-bot':
      return 'Grok Bot';
    case 'dsh':
      return 'DeepSeek Harness';
    default:
      return raw || '外部会话';
  }
}

/**
 * Pixel-accurate official brand icons for federated external AI clients
 * (reusing `@lobehub/icons` official color marks so the sidebar & `@` mention
 * pills stay ultra-clean and immediately recognizable without noisy text tags).
 */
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
  const label = externalSourceLabel(id);
  const wrapClass = `inline-flex shrink-0 items-center justify-center leading-none ${className}`;

  let glyph: React.ReactNode;
  switch (id) {
    case 'codex':
      glyph = <Codex.Color size={size} />;
      break;
    case 'claude-code':
      glyph = <ClaudeCode.Color size={size} />;
      break;
    case 'antigravity':
      glyph = <Antigravity.Color size={size} />;
      break;
    case 'codebuddy':
      glyph = <CodeBuddy.Color size={size} />;
      break;
    case 'workbuddy':
      glyph = <WorkBuddy.Color size={size} />;
      break;
    case 'openmausbot':
      glyph = <OpenClaw.Color size={size} />;
      break;
    case 'grok-bot':
      glyph = <GrokBot size={size} />;
      break;
    case 'dsh':
      glyph = <DeepSeek.Color size={size} />;
      break;
    default:
      glyph = <Sparkles size={Math.max(12, size - 2)} className="text-[var(--dcc-muted)]" />;
      break;
  }

  return (
    <span
      data-external-icon={id}
      title={showTooltip ? label : undefined}
      aria-label={label}
      className={wrapClass}
      style={{ width: size, height: size }}
    >
      {glyph}
    </span>
  );
});
