import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AssistantAvatar } from './AssistantAvatar';
import type { PersonaState } from '../vendor/conversation/Persona';

describe('visible DCC Buddy portraits', () => {
  it.each(['classic', 'fold', 'chick'] as const)('opts in only live %s portraits and preserves each fallback', skin => {
    for (const state of ['idle', 'thinking', 'searching', 'executing', 'waiting', 'speaking', 'mcp', 'cua', 'failed', 'success'] as PersonaState[]) {
      const html = renderToStaticMarkup(createElement(AssistantAvatar, { skin, state, animate: true }));
      expect(html).toContain('<canvas');
      expect(html).toContain('width="128" height="128"');
      expect(html).toContain(state === 'mcp' || state === 'cua'
        ? '/branding/voxy/' + skin + '/work.svg'
        : '/branding/portraits/' + skin + (state === 'idle' ? '' : '-' + state) + '.webp');
    }
  });

  it('does not animate inactive, custom, specialist or historical art', () => {
    for (const props of [
      { animate: false }, { avatar: 'https://example.invalid/custom.webp' }, { avatar: 'rig' },
      { history: true, state: 'cua' as const },
    ]) {
      const html = renderToStaticMarkup(createElement(AssistantAvatar, { animate: true, ...props }));
      expect(html).not.toContain('<canvas');
      expect(html).not.toContain('/work.svg');
    }
    const history = renderToStaticMarkup(createElement('section', null, Array.from({ length: 2000 }, (_, key) =>
      createElement(AssistantAvatar, { key, history: true, animate: true, state: 'mcp' }))));
    expect(history.match(/loading="lazy"/g)).toHaveLength(2000);
    expect(history).not.toMatch(/canvas|dc-persona|work\.svg/);
  });
});
