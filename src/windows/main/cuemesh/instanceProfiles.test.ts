import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  instanceAddress, loadInstances, loadMainAgent, localInstanceId, storeInstances, storeMainAgent,
} from './instanceProfiles';

describe('CueMesh gateway addresses', () => {
  it.each([
    ['  http://127.0.0.1:7474///  ', 'http://127.0.0.1:7474'],
    ['HTTPS://LOCALHOST:443/gateways/QA///', 'https://localhost/gateways/QA'],
    ['http://[::1]:8080/service path/', 'http://[::1]:8080/service%20path'],
  ])('normalizes %s while retaining the service path', (input, expected) => {
    expect(instanceAddress(input)).toBe(expected);
  });

  it.each([
    '/relative', 'http://', 'file:///fixture', 'ws://localhost',
    'https://user@localhost', 'https://:value@localhost',
    'http://localhost/path?option=1', 'https://localhost/path#section',
  ])('rejects invalid or non-public address components in %s', input => {
    expect(() => instanceAddress(input)).toThrow();
  });
});

describe('stored CueMesh instance profiles', () => {
  const profilesKey = 'cuemesh.instances.v1';
  const primary = { id: 'studio', name: 'Studio', baseUrl: 'http://127.0.0.1:7474/api' };
  const secondary = { id: 'review', name: 'Review', baseUrl: 'https://localhost/review' };
  let storage: Map<string, string>;

  beforeEach(() => {
    storage = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('round-trips profiles independently of per-connection agent preferences', () => {
    expect(loadInstances()).toEqual([]);
    expect(loadMainAgent('studio')).toBeNull();
    storeInstances([primary, secondary]);
    storeMainAgent('studio', 'artist');
    storeMainAgent('review', 'reviewer');
    storeMainAgent('studio', 'lead');
    expect(loadInstances()).toEqual([primary, secondary]);
    expect(storage.get(profilesKey)).toBe(JSON.stringify([primary, secondary]));
    expect(loadMainAgent('studio')).toBe('lead');
    expect(loadMainAgent('review')).toBe('reviewer');
    expect(loadMainAgent('unseen')).toBeNull();
    storeInstances([]);
    expect(loadInstances()).toEqual([]);
    expect(loadMainAgent('review')).toBe('reviewer');
  });

  it('restores the first valid profile per ID, excluding reserved IDs and unrecognized fields', () => {
    storage.set(profilesKey, JSON.stringify([
      null, {}, { ...primary, id: 2 }, { ...primary, id: '' }, { ...primary, id: localInstanceId },
      { ...primary, name: 3 }, { ...primary, name: '  ' }, { ...primary, baseUrl: null },
      { ...primary, baseUrl: 'http://localhost/?unsupported' },
      { ...primary, baseUrl: primary.baseUrl + '//', extra: 'discard' },
      { ...primary, name: 'Duplicate' }, secondary,
    ]));
    expect(loadInstances()).toEqual([primary, secondary]);
  });

  it.each(['{', 'null', '{"id":"studio"}'])('ignores malformed or non-list storage (%s)', raw => {
    storage.set(profilesKey, raw);
    expect(loadInstances()).toEqual([]);
    expect(storage.get(profilesKey)).toBe(raw);
  });

  it('falls back on blocked reads and surfaces failed writes to the caller', () => {
    const unavailable = () => { throw new Error('Storage unavailable'); };
    vi.stubGlobal('localStorage', { getItem: unavailable, setItem: unavailable });
    expect(loadInstances()).toEqual([]);
    expect(loadMainAgent('studio')).toBeNull();
    expect(() => storeInstances([primary])).toThrow('Storage unavailable');
    expect(() => storeMainAgent('studio', 'lead')).toThrow('Storage unavailable');
  });
});
