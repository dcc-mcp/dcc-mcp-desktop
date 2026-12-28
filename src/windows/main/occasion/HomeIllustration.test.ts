import { act, createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openExternalUrl } from '../../../api/workbenchCommands';
import { createComposition, layouts, motifs, palettes, scenes } from '../../../lib/homeArt';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { HomeIllustration, Illustration } from './HomeIllustration';
import { calendarDay } from './calendar';
import { history } from './history';

const lang = vi.hoisted(() => ({ language: 'zh-CN' }));
vi.mock('react-i18next', async original => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ i18n: lang, t: (key: string, data?: { title?: string }) => data?.title ?? key }),
}));
vi.mock('../../../api/workbenchCommands', async original => ({
  ...await original<typeof import('../../../api/workbenchCommands')>(), openExternalUrl: vi.fn(),
}));

const initial = useWorkbenchStore.getState();
let view: ReactTestRenderer | undefined;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 28, 12));
  useWorkbenchStore.setState({ showToast: vi.fn() });
});
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  useWorkbenchStore.setState(initial, true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it('draws every supported combination from local vectors without exporting any active content', () => {
  const shapes = new Set<string>();
  for (const [index, scene] of scenes.entries()) {
    const design = createComposition('2026-12-28', scene);
    const render = () => renderToStaticMarkup(h(Illustration, { design, winter: scene === 'winter',
      portrait: h('span', { 'data-portrait': 'current' }) }));
    const svg = render();
    expect(svg).toContain('data-portrait="current"');
    expect(svg).toContain('viewBox="0 0 460 120"');
    expect(svg).toBe(render());
    shapes.add(svg.split('<svg')[1].split('</svg>')[0]);
    for (const [i, accent] of motifs.entries()) {
      design.layout = layouts[(index + i) % layouts.length];
      design.palette = palettes[i % palettes.length];
      design.accents = [accent];
      const art = render();
      expect(art).toContain('data-palette="' + design.palette + '"');
      expect(art).not.toMatch(/<script|<foreignObject|(?:src|href|onload)=|url\(|undefined|NaN/iu);
    }
  }
  expect(shapes.size).toBe(scenes.length);
});

it.each(['zh-CN', 'ja-JP', 'en-US'] as const)('only opens the reviewed source on an explicit action in %s', async language => {
  lang.language = language;
  const entry = history.find(row => row.day === '12-28')!;
  act(() => { view = create(h(HomeIllustration, { portrait: null, heading: 'Start' })); });
  const source = view!.root.findByProps({ 'data-occasion': entry.id });
  expect(source.props.title).toContain(entry.title[language]);
  expect(source.props.title).toContain(entry.sourceName);
  expect(view!.root.findByProps({ 'data-scene': 'cinema' })).toBeTruthy();
  expect(openExternalUrl).not.toHaveBeenCalled();
  vi.mocked(openExternalUrl).mockRejectedValueOnce(new Error('Offline'));
  await act(async () => { source.props.onClick(); });
  expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith(entry.source);
  expect(useWorkbenchStore.getState().showToast).toHaveBeenCalledWith('occasion.linkError');
});

it('retains the portrait and invents no anniversary on an empty date', () => {
  const day = Array.from({ length: 25 }, (_, i) => 1 + i)
    .find(d => !history.some(row => row.day === '06-' + String(d).padStart(2, '0')))!;
  vi.setSystemTime(new Date(2027, 5, day, 10));
  const markup = renderToStaticMarkup(h(HomeIllustration, { portrait: 'Current', heading: 'Start' }));
  expect(markup).toContain('data-scene="studio"');
  expect(markup).toContain('Current');
  expect(markup).not.toContain('data-occasion');
  expect(openExternalUrl).not.toHaveBeenCalled();
});

it('uses the Chinese calendar only outside reviewed years and degrades when it is unavailable', () => {
  expect(calendarDay('2030-02-02')).toBe('lunar');
  expect(calendarDay('2030-02-17')).toBe('lunar');
  expect(calendarDay('2030-02-18')).toBe('studio');
  const ctor = vi.spyOn(Intl, 'DateTimeFormat');
  const lunar = { resolvedOptions: () => ({ calendar: 'chinese' }),
    formatToParts: (instant: number) => [
      { type: 'month', value: instant === Date.parse('2051-02-11') ? '1' : '12' },
      { type: 'day', value: '1' },
    ] };
  ctor.mockImplementation(() => lunar as Intl.DateTimeFormat);
  expect(calendarDay('2051-02-10')).toBe('lunar');
  expect(calendarDay('2051-02-11')).toBe('lunar');
  expect(calendarDay('2051-02-12')).toBe('studio');
  ctor.mockImplementation(() => ({ resolvedOptions: () => ({ calendar: 'gregory' }) } as Intl.DateTimeFormat));
  expect(calendarDay('2051-02-11')).toBe('studio');
  ctor.mockImplementation(() => { throw new RangeError('Calendar unavailable'); });
  expect(calendarDay('2051-02-11')).toBe('studio');
});
