import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import { homeSkillSync, useHomePreferences } from '../homePreferences.js';
import { presetBytes, presetFormat } from './preset.js';
import type { SkillPin } from './rules.js';
import { StagePreset } from './StagePreset';

const initialPrefs = useHomePreferences.getState();
const initialLanguage = i18n.language;
let view: ReturnType<typeof create> | undefined;

const basePin: SkillPin = {
  skillId: 'uv-pack',
  agentId: 'voxy-lead',
  host: 'maya',
  phase: 'modeling',
  group: 'shortcuts',
};

const incomingPreset = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  format: presetFormat,
  host: 'maya',
  phase: 'modeling',
  items: [
    { skillId: 'auto-retopo', group: 'shortcuts' },
    { skillId: 'uv-pack', group: 'shortcuts' },
    { skillId: 'blocked-skill', group: 'gallery' },
  ],
  ...overrides,
});

function status(skill: string) {
  if (skill === 'blocked-skill') return 'disabled' as const;
  if (skill === 'auto-retopo') return 'available' as const;
  return 'discovered' as const;
}

function renderPreset(props: Partial<Parameters<typeof StagePreset>[0]> = {}) {
  act(() => {
    view = create(createElement(StagePreset, {
      pins: useHomePreferences.getState().skillPins,
      agentId: 'voxy-lead',
      host: 'maya',
      phase: 'modeling',
      syncOwner: null,
      disabled: false,
      status,
      ...props,
    }));
  });
  return view!;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1; });
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => {}) } });
  useHomePreferences.setState({ skillPhase: 'modeling', skillPins: [basePin] });
  homeSkillSync.state.setState({ owner: undefined, status: 'local' });
});

afterEach(async () => {
  act(() => { view?.unmount(); });
  view = undefined;
  useHomePreferences.setState(initialPrefs, true);
  await i18n.changeLanguage(initialLanguage);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('StagePreset', () => {
  it('copies the current stage preset and falls back to manual selection when clipboard rejects', async () => {
    await i18n.changeLanguage('en-US');
    const select = vi.fn();
    renderPreset();
    const copyButton = () => view!.root.findAllByType('button')[0];

    await act(async () => { copyButton().props.onClick(); });
    expect(navigator.clipboard.writeText).toHaveBeenCalledOnce();
    expect(JSON.stringify(view!.toJSON())).toContain('Copied for sharing');

    vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new Error('denied'));
    act(() => { view!.root.findByType('textarea').props.onChange({ currentTarget: { value: '' } }); });
    act(() => {
      view!.unmount();
      view = create(
        createElement(StagePreset, {
          pins: [basePin], agentId: 'voxy-lead', host: 'maya', phase: 'modeling',
          syncOwner: null, disabled: false, status,
        }),
        { createNodeMock: el => (el.type === 'textarea' ? { select } : { click: vi.fn() }) },
      );
    });
    await act(async () => { view!.root.findAllByType('button')[0].props.onClick(); });
    expect(select).toHaveBeenCalledOnce();
    expect(JSON.stringify(view!.toJSON())).toContain('Copy the text manually');
  });

  it('previews, applies valid additions, rejects wrong context, and clears preview', async () => {
    await i18n.changeLanguage('en-US');
    renderPreset();
    const area = () => view!.root.findByType('textarea');

    act(() => { area().props.onChange({ currentTarget: { value: incomingPreset({ host: 'blender' }) } }); });
    expect(JSON.stringify(view!.toJSON())).toContain('Select the matching host and production stage');

    act(() => { area().props.onChange({ currentTarget: { value: 'x'.repeat(presetBytes + 1) } }); });
    expect(JSON.stringify(view!.toJSON())).toContain('Invalid preset');

    act(() => { area().props.onChange({ currentTarget: { value: incomingPreset() } }); });
    const apply = view!.root.findByProps({ 'data-apply-preset': true });
    expect(apply.props.disabled).toBe(false);
    act(() => { apply.props.onClick(); });

    expect(useHomePreferences.getState().skillPins.map(p => p.skillId)).toEqual(['uv-pack', 'auto-retopo']);
    expect(area().props.value).toBe('');

    act(() => { area().props.onChange({ currentTarget: { value: 'not-json' } }); });
    const clearButton = view!.root.findAllByType('button').find(b => b.children.includes('Clear preview'));
    expect(clearButton).toBeTruthy();
    act(() => { clearButton!.props.onClick(); });
    expect(area().props.value).toBe('');
  });

  it('handles preset file input selection for valid and invalid files and resets on account change', async () => {
    await i18n.changeLanguage('zh-CN');
    const click = vi.fn();
    act(() => {
      view = create(
        createElement(StagePreset, {
          pins: [basePin], agentId: 'voxy-lead', host: 'maya', phase: 'modeling',
          syncOwner: { account: 'acc-1', scope: 'local' } as never, disabled: false, status,
        }),
        { createNodeMock: el => (el.type === 'input' ? { click } : {}) },
      );
    });
    const openBtn = view!.root.findAllByType('button')[1];
    act(() => { openBtn.props.onClick(); });
    expect(click).toHaveBeenCalledOnce();

    const fileInput = view!.root.findByType('input');
    const event = (file: { size: number; text: () => Promise<string> }) => ({
      currentTarget: { files: [file], value: 'chosen.json' },
    });

    await act(async () => {
      fileInput.props.onChange(event({ size: 12, text: async () => 'bad' }));
    });
    expect(JSON.stringify(view!.toJSON())).toContain('方案无法识别');

    await act(async () => {
      fileInput.props.onChange(event({ size: 100, text: async () => incomingPreset() }));
    });
    expect(view!.root.findByType('textarea').props.value).toContain('auto-retopo');

    act(() => {
      view!.update(createElement(StagePreset, {
        pins: [basePin], agentId: 'voxy-lead', host: 'maya', phase: 'modeling',
        syncOwner: { account: 'acc-2', scope: 'local' } as never, disabled: false, status,
      }));
    });
    expect(view!.root.findByType('textarea').props.value).toBe('');
  });
});
