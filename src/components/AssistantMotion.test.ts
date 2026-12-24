import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AssistantAvatar } from './AssistantAvatar';
import type { PersonaState } from '../vendor/conversation/Persona';

describe('visible DCC Buddy portraits', () => {
  it.each(['classic', 'fold', 'chick'] as const)('opts in only live %s mascots with CSS state motion and preserves each pose', skin => {
    for (const state of ['idle', 'thinking', 'searching', 'executing', 'waiting', 'speaking', 'mcp', 'cua', 'failed', 'success'] as PersonaState[]) {
      const html = renderToStaticMarkup(createElement(AssistantAvatar, { skin, state, animate: true }));
      const frame = state === 'mcp' || state === 'cua' ? 'work'
        : state === 'success' ? 'happy'
        : state === 'failed' ? 'warn'
        : state === 'idle' ? 'idle' : 'look';
      expect(html).toContain('dcc-persona-css-motion');
      expect(html).toContain(`data-state="${state}"`);
      expect(html).toContain(`/branding/voxy/${skin}/${frame}.svg`);
    }
  });

  it('does not animate inactive, custom, or historical art', () => {
    for (const props of [
      { animate: false }, { avatar: 'https://example.invalid/custom.webp' },
      { history: true, state: 'cua' as const },
    ]) {
      const html = renderToStaticMarkup(createElement(AssistantAvatar, { animate: true, ...props }));
      expect(html).not.toContain('<canvas');
      expect(html).not.toContain('dcc-persona-css-motion');
      expect(html).not.toContain('/work.svg');
    }
    const history = renderToStaticMarkup(createElement('section', null, Array.from({ length: 2000 }, (_, key) =>
      createElement(AssistantAvatar, { key, history: true, animate: true, state: 'mcp' }))));
    expect(history.match(/loading="lazy"/g)).toHaveLength(2000);
    expect(history).not.toMatch(/canvas|dc-persona|work\.svg/);
  });
});
