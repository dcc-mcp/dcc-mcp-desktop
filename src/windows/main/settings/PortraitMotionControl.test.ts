import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PORTRAIT_MOTION_KEY } from '../../../lib/portraitMotion';
import { PortraitMotionControl } from './PortraitMotionControl';
import en from '../../../locales/en-US.json';
import zh from '../../../locales/zh-CN.json';
import ja from '../../../locales/ja-JP.json';

afterEach(() => { vi.unstubAllGlobals(); });

describe('Portrait motion accessibility', () => {
  it.each([['zh-CN', zh], ['en-US', en], ['ja-JP', ja]] as const)(
    'provides a named radio group with one choice and a linked explanation in %s', async (lng, catalog) => {
      const values = new Map<string, string>();
      vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) });
      const i18n = createInstance();
      await i18n.init({ lng, resources: { [lng]: { translation: catalog } } });
      for (const choice of ['system', 'on', 'off']) {
        values.set(PORTRAIT_MOTION_KEY, choice);
        const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(PortraitMotionControl)));
        const help = html.match(/aria-describedby="([^"]+)"/)?.[1];
        expect(help).toBeTruthy();
        expect(html).toContain('id="' + help + '"');
        expect(html).toContain('<legend');
        expect(html.match(/<label /g)).toHaveLength(3);
        expect(html.match(/type="radio"/g)).toHaveLength(3);
        expect(new Set(html.match(/name="[^"]+"/g)).size).toBe(1);
        const selected = html.match(/<input [^>]*checked=""[^>]*>/g);
        expect(selected).toHaveLength(1);
        expect(selected![0]).toContain('value="' + choice + '"');
        for (const text of Object.values(catalog.portraitMotion)) expect(html).toContain(text);
      }
    },
  );
});
