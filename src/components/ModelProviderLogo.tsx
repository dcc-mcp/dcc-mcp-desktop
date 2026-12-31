import { memo } from 'react';
import { Sparkles } from 'lucide-react';
import Claude from '@lobehub/icons/es/Claude';
import DeepSeek from '@lobehub/icons/es/DeepSeek';
import Gemini from '@lobehub/icons/es/Gemini';
import Grok from '@lobehub/icons/es/Grok';
import Hunyuan from '@lobehub/icons/es/Hunyuan';
import Kimi from '@lobehub/icons/es/Kimi';
import Minimax from '@lobehub/icons/es/Minimax';
import OpenAI from '@lobehub/icons/es/OpenAI';
import Qwen from '@lobehub/icons/es/Qwen';
import Zhipu from '@lobehub/icons/es/Zhipu';

/** Canonical provider marks, also consumed by the offline asset export. */
export const modelBrandMarks = {
  openai: { label: 'OpenAI', Icon: OpenAI },
  anthropic: { label: 'Claude', Icon: Claude.Color },
  google: { label: 'Gemini', Icon: Gemini.Color },
  xai: { label: 'Grok', Icon: Grok },
  deepseek: { label: 'DeepSeek', Icon: DeepSeek.Color },
  qwen: { label: 'Qwen', Icon: Qwen.Color },
  hunyuan: { label: 'Hunyuan', Icon: Hunyuan.Color },
  zhipu: { label: 'Zhipu', Icon: Zhipu.Color },
  minimax: { label: 'MiniMax', Icon: Minimax.Color },
  kimi: { label: 'Kimi', Icon: Kimi.Color },
} as const;

export type ModelBrandKind = keyof typeof modelBrandMarks | 'generic';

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
    /(^|\/)o[134](-|$)/.test(s) ||
    s.includes('chatgpt')
  ) {
    return 'openai';
  }
  if (
    s.includes('gemini') ||
    s.includes('google') ||
    s.includes('antigravity') ||
    s.includes('反重力')
  ) {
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
  if (
    s.includes('hunyuan') ||
    /(^|[/-])hy[0-9]/.test(s) ||
    s.includes('hy-eval') ||
    s.includes('hy-rd')
  ) {
    return 'hunyuan';
  }
  if (s.includes('glm') || s.includes('zhipu') || s.includes('chatglm')) {
    return 'zhipu';
  }
  if (s.includes('minimax')) {
    return 'minimax';
  }
  if (s.includes('kimi') || s.includes('moonshot')) {
    return 'kimi';
  }
  return 'generic';
}

/**
 * Official model/provider brand marks powered by `@lobehub/icons`
 * (reusing the repository's shared icon catalog for pixel-accurate Claude,
 * OpenAI/Codex, Gemini, Grok, DeepSeek, Qwen, Hunyuan, GLM, MiniMax, and Kimi marks).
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
  const wrapClass = `inline-flex shrink-0 items-center justify-center leading-none ${className}`;

  if (brand === 'generic') {
    return <span className={`${wrapClass} text-[var(--dcc-muted)]`} aria-hidden="true">
      <Sparkles size={Math.max(11, size - 1)} />
    </span>;
  }
  const { Icon } = modelBrandMarks[brand];
  return <span className={wrapClass} aria-hidden="true"><Icon size={size} /></span>;
});
