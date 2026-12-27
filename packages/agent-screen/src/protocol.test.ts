import { describe, expect, it } from 'vitest';
import {
  DISPLAY_TTL_MS,
  advanceScreenFrame,
  availableScreenActions,
  isCurrentScreen,
  needsHumanHandoff,
  normalizeScreenStage,
  resolveIsolatedScreenScope,
  sameScreenBinding,
  sameScreenScope,
} from './protocol';
import type { ScreenChannelInfo, ScreenFrame } from './types';

const INSTANCE = '0123456789abcdef0123456789abcdef';
const NOW = 1_760_000_000_000;

function makeInfo(overrides: Partial<ScreenChannelInfo> = {}): ScreenChannelInfo {
  return {
    version: 1,
    provider: 'dcc-cua',
    application: 'Blender',
    runtime: '1.33.0',
    instance: INSTANCE,
    pid: 123,
    hwnd: 456,
    display: ':0',
    owner: 'agent',
    recording: true,
    seq: 1,
    epoch: 1,
    sentMs: NOW,
    width: 800,
    height: 600,
    stage: 'building',
    progress: 40,
    ack: null,
    controls: true,
    ...overrides,
  };
}

function makeFrame(overrides: Partial<ScreenFrame> = {}): ScreenFrame {
  return {
    ...makeInfo(),
    jpeg: '/9j/4AAQSkZJRg==',
    ...overrides,
  };
}

describe('agent-screen protocol guards', () => {
  it('validates isolated monitor scope strictly', () => {
    expect(resolveIsolatedScreenScope(`?window=monitor&session=${INSTANCE}`)).toEqual({
      account: 'local',
      workspace: 'isolated',
      session: INSTANCE,
    });
    expect(resolveIsolatedScreenScope(`?session=${INSTANCE.toUpperCase()}`)).toBeNull();
    expect(resolveIsolatedScreenScope('?session=not-hex')).toBeNull();
  });

  it('compares scopes and bindings strictly', () => {
    const scope = { account: 'a', workspace: 'w', session: 's' };
    expect(sameScreenScope(scope, { ...scope })).toBe(true);
    expect(sameScreenScope(scope, { ...scope, session: 's2' })).toBe(false);
    expect(sameScreenScope(null, null)).toBe(true);
    expect(sameScreenScope(scope, null)).toBe(false);

    const info = makeInfo();
    expect(sameScreenBinding(info, { ...info })).toBe(true);
    expect(sameScreenBinding(info, { ...info, hwnd: 999 })).toBe(false);
  });

  it('rejects expired or future-skewed frames', () => {
    expect(isCurrentScreen(makeInfo({ sentMs: NOW - DISPLAY_TTL_MS }), NOW)).toBe(true);
    expect(isCurrentScreen(makeInfo({ sentMs: NOW - DISPLAY_TTL_MS - 1 }), NOW)).toBe(false);
    expect(isCurrentScreen(makeInfo({ sentMs: NOW + 1000 }), NOW)).toBe(true);
    expect(isCurrentScreen(makeInfo({ sentMs: NOW + 1001 }), NOW)).toBe(false);
  });

  it('reuses prior jpeg on same-sequence frame updates while updating controls and windows', () => {
    const binding = makeInfo();
    const prior = makeFrame({ seq: 5, controls: true });
    const sameSeq = makeFrame({
      seq: 5,
      jpeg: null,
      controls: false,
      windows: [{ id: 'w1', title: 'Scene.blend', application: 'Blender' }],
    });
    const next = advanceScreenFrame(binding, prior, sameSeq, NOW);
    expect(next.jpeg).toBe(prior.jpeg);
    expect(next.controls).toBe(false);
    expect(next.windows).toEqual([{ id: 'w1', title: 'Scene.blend', application: 'Blender' }]);
  });

  it('derives actions by owner, recording, controls, and application stage', () => {
    expect(availableScreenActions(makeInfo({ owner: 'agent' }), NOW)).toEqual(['pause']);
    expect(availableScreenActions(makeInfo({ owner: 'paused' }), NOW)).toEqual(['take', 'resume']);
    expect(availableScreenActions(makeInfo({ owner: 'human', stage: 'building' }), NOW)).toEqual(['resume']);
    expect(availableScreenActions(makeInfo({ owner: 'human', stage: 'verified', application: 'Blender' }), NOW)).toEqual([
      'front',
      'side',
      'perspective',
      'resume',
    ]);
    expect(availableScreenActions(makeInfo({ owner: 'human', stage: 'verified', application: 'Maya' }), NOW)).toEqual([
      'resume',
    ]);
    expect(availableScreenActions(makeInfo({ recording: false }), NOW)).toEqual([]);
    expect(availableScreenActions(makeInfo({ controls: false }), NOW)).toEqual([]);
  });

  it('normalizes unknown stages and identifies human attention states', () => {
    expect(normalizeScreenStage('planning')).toBe('planning');
    expect(normalizeScreenStage('custom-stage')).toBe('running');
    expect(needsHumanHandoff(null)).toBe(false);
    expect(needsHumanHandoff({ owner: 'agent', stage: 'building' })).toBe(false);
    expect(needsHumanHandoff({ owner: 'paused', stage: 'building' })).toBe(true);
    expect(needsHumanHandoff({ owner: 'human', stage: 'verified' })).toBe(true);
    expect(needsHumanHandoff({ owner: 'agent', stage: 'clarify' })).toBe(true);
  });
});
