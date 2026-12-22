import { describe, expect, it } from 'vitest';
import { resolveExternalProjectName } from './externalSessionProject';

describe('external session project labels', () => {
  it('prefers a named space', () => {
    expect(resolveExternalProjectName('dcc-cua', 'F:/github/dcc-cua')).toBe('dcc-cua');
  });

  it('falls back to the final project directory for root-like or empty spaces', () => {
    expect(resolveExternalProjectName('~', 'F:/github/dcc-cua')).toBe('dcc-cua');
    expect(resolveExternalProjectName('', 'C:\\work\\assaykit\\')).toBe('assaykit');
    expect(resolveExternalProjectName(null, null)).toBeUndefined();
  });
});
