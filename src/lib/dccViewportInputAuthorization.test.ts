import { describe, expect, it } from 'vitest';
import { DCC_VIEWPORT_INPUT_UNAVAILABLE, isDccViewportInputAuthorized } from './dccViewportInputAuthorization';

const valid = {
  provider: 'dcc-cua' as const,
  runtimeVersion: '1.33.0',
  taskId: 'task-1',
  processId: 123,
  windowHandle: 456,
  observationId: 'observation-1',
  accessibilityStateId: 'state-1',
  desktopUnobscured: true,
};

describe('DCC viewport input authorization', () => {
  it('fails closed without the exact task binding', () => {
    expect(isDccViewportInputAuthorized(null, 123)).toBe(false);
    expect(DCC_VIEWPORT_INPUT_UNAVAILABLE).toContain('DCC-CUA');
  });

  it('requires process identity and fresh observation identifiers', () => {
    expect(isDccViewportInputAuthorized(valid, 123)).toBe(true);
    expect(isDccViewportInputAuthorized(valid, 124)).toBe(false);
    expect(isDccViewportInputAuthorized({ ...valid, windowHandle: 0 }, 123)).toBe(false);
    expect(isDccViewportInputAuthorized({ ...valid, observationId: '' }, 123)).toBe(false);
    expect(isDccViewportInputAuthorized({ ...valid, desktopUnobscured: false }, 123)).toBe(false);
  });
});
