import { it, expect } from 'vitest';
import { createComposition, parseComposition, readArtRequest } from '../../../lib/homeArt';

it('generates reproducible, date-specific designs entirely offline', () => {
  for (const scene of ['winter', 'lunar', 'studio', 'sky', 'cinema', 'design', 'sound', 'computing'] as const) {
    const art = createComposition('2026-12-28', scene);
    expect(art).toEqual(createComposition('2026-12-28', scene));
    expect(parseComposition(art)).toEqual(art);
    expect(new Set(art.accents).size).toBe(art.accents.length);
  }
  expect(createComposition('2027-02-07', 'lunar').palette).toBe('vermilion');
  expect(createComposition('2027-01-01', 'winter').palette).toBe('ice');
  const variations = Array.from({ length: 14 }, (_, day) => {
    const { layout, accents } = createComposition('2027-01-' + (10 + day), 'studio');
    return JSON.stringify([layout, accents]);
  });
  expect(new Set(variations).size).toBeGreaterThanOrEqual(7);
});

it('accepts only bounded first-party drawing instructions', () => {
  const original = createComposition('2028-02-29', 'cinema');
  const message = { operation: 'compose', ...original };
  expect(readArtRequest({ operation: 'inspect' })).toEqual({ operation: 'inspect' });
  expect(readArtRequest(message)).toEqual(message);
  for (const patch of [
    { date: '2027-02-29' }, { date: '2026-11-31' }, { date: '2026-1-2' },
    { operation: 'inspect' }, { operation: 'wrong' }, { scene: 'user' }, { palette: '#ccc' },
    { layout: 'constructor' }, { title: 'Unverified' }, { html: '<b>new</b>' }, { script: 'skip' },
    { url: 'https://example.invalid/' }, { accents: ['star', 'star'] }, { accents: [] },
    { accents: ['star', 'cloud', 'leaf', 'blossom'] }, { accents: ['__proto__'] }, { accents: 'star' },
  ]) expect(readArtRequest({ ...message, ...patch })).toBeNull();
  for (const params of [undefined, null, 4, [], {}, { operation: 'inspect', extra: true }]) {
    expect(readArtRequest(params)).toBeNull();
  }
});
