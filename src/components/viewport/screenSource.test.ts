import { describe, expect, it } from 'vitest';
import { resolveScreenSource } from './screenSource';

describe('resolveScreenSource', () => {
  it('labels a gateway or LAN instance as remote', () => {
    expect(resolveScreenSource({ source: 'cuemesh_gateway', transport: 'cuemesh_gateway' })).toBe('remote');
    expect(resolveScreenSource({ source: 'LAN host', transport: 'mcp' })).toBe('remote');
  });

  it('keeps an unmarked host as local', () => {
    expect(resolveScreenSource({ source: 'local', transport: 'mcp' })).toBe('local');
    expect(resolveScreenSource()).toBe('local');
  });
});
