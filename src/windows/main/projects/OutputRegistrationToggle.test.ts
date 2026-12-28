import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { registrationScope, useLibraryRegistration } from '../../../stores/libraryRegistration';
import { cuemeshClient } from '../../../api/cuemeshClient';
import { OutputRegistrationToggle } from './OutputRegistrationToggle';

const account = vi.hoisted(() => vi.fn());
vi.mock('../../../api/libraryIndex', () => ({ libraryAccount: account }));
const original = useWorkbenchStore.getState();
let view: ReactTestRenderer;
const toast = vi.fn();
const target = { id: 'local', cuemeshSessionId: 'room', agentId: 'lead',
  title: 'Demo', turns: [], running: false, updatedAt: '', eventCursor: 0, projectDir: '/demo' };
const trigger = () => view.root.findByProps({ 'data-testid': 'project-register-outputs' });
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network call'); }));
  vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(17);
  vi.clearAllMocks();
  account.mockResolvedValue('account');
  useWorkbenchStore.setState({ activeThreadId: target.id, activeAgentId: target.agentId, threads: [target],
    liveRosterRevision: 17, cuemeshOnline: true, showToast: toast });
  act(() => { view = create(createElement(OutputRegistrationToggle)); });
});
afterEach(() => {
  act(() => view.unmount());
  useLibraryRegistration.setState({ choices: new Map() });
  useWorkbenchStore.setState(original, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function click() {
  await act(async () => { trigger().props.onClick(); await Promise.resolve(); });
}

it('requires explicit selection and keeps prior outputs accessible on disable', async () => {
  expect(trigger().props['aria-checked']).toBe(false);
  expect(account).not.toHaveBeenCalled();
  await click();
  expect(account).toHaveBeenCalledOnce();
  expect(trigger().props['aria-checked']).toBe(true);
  act(() => useWorkbenchStore.setState({ threads: [{ ...target, worktreePath: '/separate' }] }));
  expect(trigger().props['aria-checked']).toBe(false);
  act(() => useWorkbenchStore.setState({ threads: [target] }));
  expect(trigger().props['aria-checked']).toBe(true);
  await click();
  expect(trigger().props['aria-checked']).toBe(false);
  expect(useLibraryRegistration.getState().choices.has(registrationScope(target, 17, 'lead').key)).toBe(false);
  expect(account).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});
it('cannot carry consent across stale or offline views', async () => {
  act(() => useWorkbenchStore.setState({ liveRosterRevision: 16 }));
  expect(trigger().props.disabled).toBe(true);
  await click();
  expect(account).not.toHaveBeenCalled();
  act(() => useWorkbenchStore.setState({ liveRosterRevision: 17 }));
  account.mockImplementationOnce(async () => {
    useWorkbenchStore.setState({ threads: [{ ...target, projectDir: '/other' }] });
    return 'account';
  });
  await click();
  expect(trigger().props['aria-checked']).toBe(false);
  expect(useLibraryRegistration.getState().choices.size).toBe(0);
});
it('does not claim success on a refused account check', async () => {
  account.mockRejectedValueOnce(new Error('private'));
  await click();
  expect(toast).toHaveBeenCalledOnce();
  expect(JSON.stringify(toast.mock.calls)).not.toContain('private');
  expect(trigger().props['aria-checked']).toBe(false);
  expect(trigger().props.disabled).toBe(false);
});
