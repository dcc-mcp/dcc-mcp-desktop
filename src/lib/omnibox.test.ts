import { describe, expect, it } from 'vitest';
import { formatOmniboxUrl } from './omnibox';

describe('formatOmniboxUrl', () => {
  it('collapses scheme and trailing slash when unfocused and compact', () => {
    expect(formatOmniboxUrl('https://example.com/', false, false)).toBe('example.com');
    expect(formatOmniboxUrl('http://localhost:5173/a/', false, false)).toBe('localhost:5173/a');
  });

  it('keeps the exact URL when focused', () => {
    expect(formatOmniboxUrl('https://example.com/', true, false)).toBe('https://example.com/');
  });

  it('keeps the exact URL when show-full is on', () => {
    expect(formatOmniboxUrl('https://example.com/', false, true)).toBe('https://example.com/');
  });

  it('leaves non-http values untouched', () => {
    expect(formatOmniboxUrl('about:blank', false, false)).toBe('about:blank');
  });
});
