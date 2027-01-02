import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EngineConfirmation } from './EngineConfirmation';
import type { EngineContext, EngineSelection } from '../../../stores/engineSelection';

vi.mock('react-i18next', async original => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

let view: ReturnType<typeof create> | undefined;
const candidate: EngineSelection = {
  engine: 'codex',
  owner: { sessionId: 'ses_1', agentId: 'lead' },
  label: 'Codex',
} as unknown as EngineSelection;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(() => {
  act(() => { view?.unmount(); });
  view = undefined;
  vi.unstubAllGlobals();
});

it('passes recent context only when selected and supports Escape to cancel', () => {
  const back = vi.fn();
  const confirm = vi.fn<(context: EngineContext) => void>();
  act(() => {
    view = create(h(EngineConfirmation, {
      name: 'lead', from: 'claude-code', candidate, back, confirm, busy: false,
    }));
  });
  const checkbox = view!.root.findByType('input');
  expect(checkbox.props.checked).toBe(false);
  act(() => view!.root.findByProps({ 'data-testid': 'engine-accept' }).props.onClick());
  expect(confirm).toHaveBeenCalledWith('none');
  act(() => checkbox.props.onChange({ target: { checked: true } }));
  act(() => view!.root.findByProps({ 'data-testid': 'engine-accept' }).props.onClick());
  expect(confirm).toHaveBeenLastCalledWith('recent');
  act(() => view!.root.findByProps({ 'data-testid': 'engine-confirm' }).props.onKeyDown({
    key: 'Escape', nativeEvent: { isComposing: false }, stopPropagation: vi.fn(), preventDefault: vi.fn(),
  }));
  expect(back).toHaveBeenCalledTimes(1);
});
