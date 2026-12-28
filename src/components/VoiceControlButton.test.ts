import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();
const isTauriRuntimeMock = vi.fn(() => true);

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock('../api/workbenchCommands', () => ({
  isTauriRuntime: () => isTauriRuntimeMock(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import {
  buildVoiceControlContext,
  VoiceControlButton,
  type VoiceControlState,
} from './VoiceControlButton';

function makeState(overrides: Partial<VoiceControlState> = {}): VoiceControlState {
  return {
    activeThreadId: 'thread-1',
    threads: [{ id: 'thread-1', cuemeshSessionId: 'ses_1' }],
    instances: [],
    activeBoundDccId: null,
    pendingDccRefs: [],
    pendingDccBindings: {},
    activeAgentId: 'codex',
    leadAgentId: 'lead',
    cuemeshAgents: [{ id: 'codex', model: 'gpt-5' }],
    runtimeChangePending: false,
    pendingModelWrite: null,
    modelCatalog: {
      source: 'acp_options',
      currentModel: 'gpt-5',
      currentEffort: 'medium',
      currentTier: 'standard',
      models: [{ value: 'gpt-5', label: 'GPT-5' }],
      efforts: [],
      tiers: [],
    },
    materializeDraftThread: vi.fn(async () => 'ses_materialized'),
    ...overrides,
  };
}

describe('buildVoiceControlContext', () => {
  it('omits acceptance and returns the active session and catalog choice', async () => {
    const state = makeState();
    const ctx = await buildVoiceControlContext(
      { id: 'thread-1', agentId: 'codex', cuemeshSessionId: 'ses_1' },
      () => state,
    );
    expect(ctx).toEqual({
      session: 'ses_1',
      dccTarget: undefined,
      choice: { agent: 'codex', model: 'gpt-5', effort: 'medium', tier: 'standard' },
      models: [{ value: 'gpt-5', label: 'GPT-5' }],
    });
    expect('acceptance' in ctx).toBe(false);
  });

  it('materializes draft threads and normalizes default model to empty string', async () => {
    const materializeDraftThread = vi.fn(async (_id?: string) => 'ses_new');
    let session = 'draft-1';
    const state = makeState({
      threads: [{ id: 'thread-1', cuemeshSessionId: 'draft-1' }],
      materializeDraftThread: async (id) => {
        const next = await materializeDraftThread(id);
        session = next;
        state.threads = [{ id: 'thread-1', cuemeshSessionId: session }];
        return next;
      },
      modelCatalog: {
        source: 'acp_options',
        currentModel: 'default',
        currentEffort: '',
        currentTier: '',
        models: [{ value: 'default', label: '' }],
        efforts: [],
        tiers: [],
      },
    });
    const ctx = await buildVoiceControlContext(
      { id: 'thread-1', cuemeshSessionId: 'draft-1', isDraft: true },
      () => state,
    );
    expect(materializeDraftThread).toHaveBeenCalledWith('thread-1');
    expect(ctx.session).toBe('ses_new');
    expect(ctx.choice.model).toBe('');
    expect(ctx.models).toEqual([{ value: 'default', label: 'default' }]);
  });

  it('fails closed when model selection is pending or unavailable', async () => {
    const pending = makeState({ runtimeChangePending: true });
    await expect(
      buildVoiceControlContext({ id: 'thread-1', cuemeshSessionId: 'ses_1' }, () => pending),
    ).rejects.toThrow('model_pending');

    const unavailable = makeState({
      cuemeshAgents: [{ id: 'codex', model: '' }],
      modelCatalog: {
        source: 'default',
        currentModel: 'default',
        currentEffort: '',
        currentTier: '',
        models: [],
        efforts: [],
        tiers: [],
      },
    });
    await expect(
      buildVoiceControlContext({ id: 'thread-1', cuemeshSessionId: 'ses_1' }, () => unavailable),
    ).rejects.toThrow('model_unavailable');
  });

  it('fails closed when draft materialization returns null or selection changes', async () => {
    const missing = makeState({ materializeDraftThread: vi.fn(async () => null) });
    await expect(
      buildVoiceControlContext({ id: 'thread-1', isDraft: true, cuemeshSessionId: 'draft-1' }, () => missing),
    ).rejects.toThrow('missing_session');

    const changed = makeState();
    await expect(
      buildVoiceControlContext({ id: 'thread-1', cuemeshSessionId: 'ses_other' }, () => changed),
    ).rejects.toThrow('selection_changed');

    const unavailableTarget = makeState({ activeBoundDccId: 'missing-dcc' });
    await expect(
      buildVoiceControlContext({ id: 'thread-1', cuemeshSessionId: 'ses_1' }, () => unavailableTarget),
    ).rejects.toThrow('unavailable_target');
  });
});

describe('VoiceControlButton', () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  beforeEach(() => {
    invokeMock.mockReset();
    isTauriRuntimeMock.mockReturnValue(true);
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    });
  });

  it('renders nothing outside Tauri on Windows', () => {
    isTauriRuntimeMock.mockReturnValue(false);
    const prevAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    let renderer: ReactTestRenderer | undefined;
    try {
      act(() => {
        renderer = create(
          React.createElement(VoiceControlButton, {
            disabled: false,
            context: async () => ({
              session: 'ses_1',
              choice: { agent: 'codex', model: '', effort: '', tier: '' },
              models: [],
            }),
          }),
        );
      });
      expect(renderer!.toJSON()).toBeNull();
    } finally {
      renderer?.unmount();
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevAct;
      if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    }
  });

  it('invokes open_voice_control and maps known error codes', async () => {
    const prevAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const onError = vi.fn();
    const payload = {
      session: 'ses_1',
      choice: { agent: 'codex', model: 'gpt-5', effort: '', tier: '' },
      models: [{ value: 'gpt-5', label: 'GPT-5' }],
    };
    let renderer: ReactTestRenderer | undefined;
    try {
      act(() => {
        renderer = create(
          React.createElement(VoiceControlButton, {
            disabled: false,
            context: async () => payload,
            onError,
          }),
        );
      });

      const button = renderer!.root.findByType('button');
      invokeMock.mockResolvedValueOnce(undefined);
      await act(async () => {
        button.props.onClick();
      });
      expect(invokeMock).toHaveBeenCalledWith('open_voice_control', { request: payload });

      const cases: Array<[string, string]> = [
        ['install_required', 'composer.voiceInstall'],
        ['already_running', 'composer.voiceActive'],
        ['shared_endpoint', 'composer.voiceLocalOnly'],
        ['launch_failed', 'composer.voiceUnavailable'],
      ];
      for (const [code, expectedKey] of cases) {
        invokeMock.mockRejectedValueOnce(code);
        await act(async () => {
          button.props.onClick();
        });
        const status = renderer!.root.findByProps({ role: 'status' });
        expect(status.children).toEqual([expectedKey]);
        expect(status.props.className).toContain('sr-only');
        expect(button.props.title).toBe(expectedKey);
        expect(onError).toHaveBeenLastCalledWith(expectedKey);
      }
    } finally {
      act(() => {
        renderer?.unmount();
      });
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevAct;
      if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    }
  });
});
