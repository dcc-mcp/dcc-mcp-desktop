import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection, DccInstance } from './client';
import type { BackendSkill, DccChoice, SkillTarget } from './dccTurnSkills';

const listDccSkillsMock = vi.hoisted(() => vi.fn());
const useOverlayOcclusionMock = vi.hoisted(() => vi.fn());

vi.mock('./client', () => ({
  mapDccInventory: (data: { instances?: DccInstance[] }) => data.instances ?? [],
  read: vi.fn(),
}));

vi.mock('../../../lib/useOverlayOcclusion', () => ({
  useOverlayOcclusion: (open: boolean) => useOverlayOcclusionMock(open),
}));

vi.mock('./dccTurnSkills', async () => {
  const actual = await vi.importActual<typeof import('./dccTurnSkills')>('./dccTurnSkills');
  return {
    ...actual,
    listDccSkills: (connection: Connection, target: SkillTarget) => listDccSkillsMock(connection, target),
  };
});

import { DccSkillPicker } from './DccSkillPicker';

const connection = { id: 'conn-1' } as unknown as Connection;
const targetA: DccInstance = {
  id: '90127a48-9620-4c28-902d-24b3fd489035',
  app: 'blender',
  label: 'Studio A',
  host_pid: 88,
  gateway_id: 'desk',
} as DccInstance;
const targetB: DccInstance = {
  id: '1dbc62ad-e7ab-4508-ad95-b95bed87f484',
  app: 'maya',
  label: 'Studio B',
  host_pid: 99,
  gateway_id: 'desk',
} as DccInstance;

const skills: BackendSkill[] = [
  { name: 'blender-camera', loaded: true, available: true, status: 'loaded' },
  { name: 'blender-light', loaded: false, available: true, status: 'discovered' },
  { name: 'blender-broken', loaded: false, available: false, status: 'unavailable' },
];

let detailsRef: { open: boolean };
let view: ReactTestRenderer | undefined;

function renderPicker(overrides: Partial<Parameters<typeof DccSkillPicker>[0]> = {}) {
  const onChoose = overrides.onChoose ?? vi.fn();
  const element = createElement(DccSkillPicker, {
    connection,
    instances: [targetA, targetB],
    current: targetA.id,
    disabled: false,
    onChoose,
    ...overrides,
  });
  act(() => {
    view = create(element, {
      createNodeMock: node => {
        if (node.type === 'details') return detailsRef;
        return {};
      },
    });
  });
  return { onChoose };
}

function toggleOpen(open: boolean, bubbled = false) {
  const details = view!.root.findByType('details');
  detailsRef.open = open;
  const currentTarget = { open };
  act(() => {
    details.props.onToggle({
      currentTarget,
      target: bubbled ? {} : currentTarget,
    });
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  detailsRef = { open: false };
  listDccSkillsMock.mockReset();
  useOverlayOcclusionMock.mockReset();
});

afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  vi.unstubAllGlobals();
});

describe('DccSkillPicker', () => {
  it('renders nothing when there are no live targets and no active choice', () => {
    renderPicker({ instances: [] });
    expect(view!.toJSON()).toBeNull();
  });

  it('shows stale warning when the selected choice target is no longer active', () => {
    const choice: DccChoice = {
      target: { id: targetA.id, app: targetA.app, label: targetA.label, host_pid: 777, gateway_id: 'desk' },
      name: 'blender-camera',
    };
    renderPicker({ choice, current: targetB.id });
    const summary = view!.root.findByProps({ className: 'cm-turn-skill-summary' });
    expect(summary.children).toEqual(['目标已变化']);
    expect(view!.root.findByProps({ role: 'alert' }).children).toEqual(['请重新选择实例，或清除本轮技能。']);
  });

  it('loads catalog on open, filters skills, switches preview instance, and selects or clears a choice', async () => {
    listDccSkillsMock.mockResolvedValueOnce(skills);
    const { onChoose } = renderPicker();

    toggleOpen(true, true);
    expect(listDccSkillsMock).not.toHaveBeenCalled();

    toggleOpen(true);
    expect(useOverlayOcclusionMock).toHaveBeenLastCalledWith(true);
    await flush();

    expect(view!.root.findAllByType('li')).toHaveLength(3);

    const search = view!.root.findByProps({ type: 'search' });
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    act(() => {
      search.props.onKeyDown({ key: 'Enter', preventDefault, stopPropagation });
      search.props.onChange({ currentTarget: { value: 'light' } });
    });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(view!.root.findAllByType('li')).toHaveLength(1);

    const radio = view!.root.findByProps({ type: 'radio' });
    act(() => {
      radio.props.onChange();
    });
    expect(onChoose).toHaveBeenCalledWith({
      target: targetA,
      name: 'blender-light',
    });
    expect(detailsRef.open).toBe(false);

    act(() => {
      search.props.onChange({ currentTarget: { value: 'no-such-skill' } });
    });
    expect(view!.root.findByProps({ role: 'status' }).children).toEqual(['没有匹配的技能']);

    listDccSkillsMock.mockResolvedValueOnce([]);
    const select = view!.root.findByType('select');
    act(() => {
      select.props.onChange({ currentTarget: { value: targetB.id } });
    });
    expect(view!.root.findByProps({ className: 'cm-turn-skill-hint' })).toBeTruthy();
    await flush();

    const autoButton = view!.root.findByType('button');
    act(() => {
      autoButton.props.onClick();
    });
    expect(onChoose).toHaveBeenLastCalledWith(undefined);
  });

  it('displays error notice on catalog failure and skips selection when disabled', async () => {
    listDccSkillsMock.mockRejectedValueOnce(new Error('offline'));
    const { onChoose } = renderPicker({ disabled: true });

    toggleOpen(true);
    await flush();

    expect(view!.root.findByProps({ className: 'cm-turn-skill-warning' }).children).toEqual([
      '无法确认目录，请检查连接后重新打开。',
    ]);

    act(() => {
      view!.root.findByType('button').props.onClick();
    });
    expect(onChoose).not.toHaveBeenCalled();
  });

  it('ignores stale catalog resolutions after unmount', async () => {
    let resolve!: (rows: BackendSkill[]) => void;
    listDccSkillsMock.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    renderPicker();

    toggleOpen(true);
    act(() => view!.unmount());
    view = undefined;
    await act(async () => {
      resolve(skills);
      await Promise.resolve();
    });
  });
});
