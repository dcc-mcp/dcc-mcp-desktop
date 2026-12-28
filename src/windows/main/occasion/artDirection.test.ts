import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useHomePreferences } from '../homePreferences';
import { composeHomeArt } from './artDirection';

const initial = useHomePreferences.getState();
const read = { operation: 'inspect' };
const message = {
  operation: 'compose', date: '2027-02-06', scene: 'lunar',
  palette: 'ochre', layout: 'cascade', accents: ['blossom', 'ribbon'],
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2027, 1, 6, 14, 0, 0));
  useHomePreferences.setState({ snow: 'subtle' });
});
afterEach(() => { useHomePreferences.setState(initial, true); vi.useRealTimers(); });

it('scopes a composition to the live agent, connection and local day with no generated text', () => {
  expect(composeHomeArt(read, 'lead', 23).result).toMatchObject({ date: '2027-02-06', scene: 'lunar', authored: false });
  const response = composeHomeArt(message, 'lead', 23);
  expect(response.result).toMatchObject({ authored: true, palette: 'ochre', accents: ['blossom', 'ribbon'] });
  response.result!.accents.splice(0);
  expect(composeHomeArt(read, 'lead', 23).result?.accents).toEqual(['blossom', 'ribbon']);
  expect(composeHomeArt(read, 'lead', 24).result?.authored).toBe(false);
  expect(composeHomeArt(read, 'other', 23).result?.authored).toBe(false);
  vi.setSystemTime(new Date(2027, 1, 7));
  expect(composeHomeArt(read, 'lead', 23).result?.authored).toBe(false);
  expect(composeHomeArt(message, 'lead', 23).error).toBe('stale');
});

it('cannot replace the occasion, override Off, or inject content', () => {
  expect(composeHomeArt(message, 'lead', undefined).error).toBe('denied');
  expect(composeHomeArt({ ...message, scene: 'studio' }, 'lead', 50).error).toBe('stale');
  expect(composeHomeArt({ ...message, text: 'invented fact' }, 'lead', 50).error).toBe('invalid_params');
  useHomePreferences.setState({ snow: 'off' });
  expect(composeHomeArt(read, 'lead', 50).error).toBe('disabled');
  expect(composeHomeArt(message, 'lead', 50).error).toBe('disabled');
  useHomePreferences.setState({ snow: 'subtle' });
  expect(composeHomeArt(read, 'lead', 50).result?.authored).toBe(false);
});
