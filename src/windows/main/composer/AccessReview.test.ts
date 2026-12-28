import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { AccessReview, type AccessReviewRequest } from './AccessReview';

const mocks = vi.hoisted(() => ({ confirm: vi.fn(), checked: vi.fn(), occlusion: vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../../stores/sessionPolicy', () => ({
  confirmFullAccess: mocks.confirm, fullAccessConfirmed: mocks.checked,
}));
vi.mock('../../../lib/useOverlayOcclusion', () => ({ useOverlayOcclusion: mocks.occlusion }));

const close = vi.fn();
const focus = vi.fn();
let view: ReactTestRenderer;
let current: ReturnType<typeof vi.fn>;
let request: AccessReviewRequest;
const fake = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
const action = () => view.root.findByProps({ 'data-confirm-access': true });
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', { visibilityState: 'visible', hasFocus: () => true });
  current = vi.fn(() => true);
  request = {
    scope: { connectionRevision: 7, agentId: 'lead', sessionId: 'room' },
    policy: { revision: 4 } as AccessReviewRequest['policy'],
    current: () => current(),
  };
  mocks.checked.mockReturnValue(true);
  mocks.confirm.mockResolvedValue({ status: 'ready', policy: request.policy, error: null });
  act(() => { view = create(createElement(AccessReview, { request, close }), {
    createNodeMock: el => el.type === 'dialog' ? fake : { focus },
  }); });
});
afterEach(() => {
  act(() => view.unmount());
  vi.unstubAllGlobals();
});

it('starts with focus on cancel and all three scopes visible', () => {
  expect(focus).toHaveBeenCalledOnce();
  expect(view.root.findAllByType('li')).toHaveLength(3);
  expect(mocks.occlusion).toHaveBeenCalledWith(true);
  expect(mocks.confirm).not.toHaveBeenCalled();
  act(() => view.root.findAllByType('button')[0].props.onClick());
  expect(close).toHaveBeenCalledWith('cancelled');
  expect(mocks.confirm).not.toHaveBeenCalled();
});

it('treats a native Escape as cancellation', () => {
  act(() => view.root.findByType('dialog').props.onCancel({ preventDefault: vi.fn() }));
  expect(close).toHaveBeenCalledWith('cancelled');
  expect(mocks.confirm).not.toHaveBeenCalled();
});

it('only accepts one deliberate click and waits for a matching readback', async () => {
  act(() => { action().props.onClick(); action().props.onClick(); });
  expect(mocks.confirm).toHaveBeenCalledExactlyOnceWith(request.scope, request.policy, expect.any(Function));
  await act(async () => { await Promise.resolve(); });
  expect(close).toHaveBeenCalledExactlyOnceWith('confirmed');
});

it.each(['thread', 'background', 'hidden', 'failed', 'unverified', 'conflict'])('fails closed after %s', async reason => {
  if (reason === 'thread') current.mockReturnValue(false);
  if (reason === 'background') vi.stubGlobal('document', { visibilityState: 'visible', hasFocus: () => false });
  if (reason === 'hidden') vi.stubGlobal('document', { visibilityState: 'hidden', hasFocus: () => true });
  if (reason === 'failed') mocks.confirm.mockRejectedValueOnce(new Error('offline'));
  if (reason === 'unverified') mocks.checked.mockReturnValue(false);
  if (reason === 'conflict') mocks.confirm.mockResolvedValueOnce({ status: 'ready', error: 'conflict' });
  await act(async () => { action().props.onClick(); });
  expect(close).toHaveBeenCalledExactlyOnceWith('unavailable');
  if (['thread', 'background', 'hidden'].includes(reason)) expect(mocks.confirm).not.toHaveBeenCalled();
  else expect(mocks.confirm).toHaveBeenCalledOnce();
});
