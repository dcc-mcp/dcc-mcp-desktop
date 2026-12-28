import { expect, it } from 'vitest';
import { panelHeight } from './panelHeight';

it.each(['stackedSidebarHeightPx', 'stackedPreviewHeightPx'] as const)('clamps %s without losing the saved split', key => {
  expect(panelHeight(880, key).value).toBe(352);
  const preferred = 510;
  const cramped = panelHeight(370, key, undefined, preferred);
  expect(cramped.value).toBe(cramped.max);
  expect(370 - cramped.value).toBeGreaterThanOrEqual(200);
  expect(panelHeight(920, key, undefined, preferred).value).toBe(preferred);
  expect(panelHeight(0, key, undefined, preferred).value).toBe(0);
  expect(panelHeight(380, key, undefined, -2).value).toBe(96);
});

it('reserves the send bar when a tall manual editor or a long draft meets a short window', () => {
  const height = (room: number, natural: number, choice?: number) => panelHeight(room, 'composerHeightPx', natural, choice).value;
  expect(height(900, 4)).toBe(26);
  expect(height(900, 700)).toBe(180);
  expect(height(900, 52, 298)).toBe(298);
  expect(height(244, 700, 298)).toBe(88);
  expect(height(0, 700)).toBe(26);
  expect(height(900, 52, 298)).toBe(298);
});
