import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ModelProviderLogo, resolveModelBrand } from './ModelProviderLogo';

describe('resolveModelBrand', () => {
  it('resolves Anthropic and Claude aliases including proxy-prefixed slugs', () => {
    expect(resolveModelBrand('claude-code')).toBe('anthropic');
    expect(resolveModelBrand('sonnet')).toBe('anthropic');
    expect(resolveModelBrand('opus')).toBe('anthropic');
    expect(resolveModelBrand('haiku')).toBe('anthropic');
    expect(resolveModelBrand('proxy/claude-sonnet-4.6')).toBe('anthropic');
  });

  it('resolves OpenAI / Codex / GPT / reasoning slugs', () => {
    expect(resolveModelBrand('codex')).toBe('openai');
    expect(resolveModelBrand('gpt-5.4')).toBe('openai');
    expect(resolveModelBrand('auto/gpt-5.4')).toBe('openai');
    expect(resolveModelBrand('o4-mini')).toBe('openai');
    expect(resolveModelBrand('openai/o3')).toBe('openai');
  });

  it('resolves multi-vendor proxy models accurately', () => {
    expect(resolveModelBrand('proxy/gemini-2.5-pro')).toBe('google');
    expect(resolveModelBrand('xai/grok-4')).toBe('xai');
    expect(resolveModelBrand('deepseek/deepseek-v4')).toBe('deepseek');
    expect(resolveModelBrand('qwen-3-coder')).toBe('qwen');
    expect(resolveModelBrand('eval/hy4-flash')).toBe('hunyuan');
    expect(resolveModelBrand('proxy/glm-5.4')).toBe('zhipu');
    expect(resolveModelBrand('proxy/minimax-m4')).toBe('minimax');
    expect(resolveModelBrand('kimi-k2')).toBe('kimi');
    expect(resolveModelBrand('custom/unknown-model')).toBe('generic');
  });
});

describe('ModelProviderLogo', () => {
  it('renders provider marks and the generic fallback', () => {
    for (const modelId of ['gpt-5.4', 'claude-code', 'gemini-2.5-pro', 'grok-4', 'deepseek-v4', 'qwen-3-coder', 'hy4-flash', 'glm-5.4', 'minimax-m4', 'kimi-k2', 'unknown']) {
      const markup = renderToStaticMarkup(createElement(ModelProviderLogo, { modelId, size: 16 }));
      expect(markup).toContain('aria-hidden="true"');
      expect(markup).toContain('<svg');
    }
  });
});
