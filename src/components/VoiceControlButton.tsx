import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../api/workbenchCommands';
import type { LiveDccTarget } from '@dcc-mcp/live-call/types';
import { captureCallBinding } from '../lib/liveCallBinding';
import { resolveDispatchCatalog } from '../lib/runOptions';
import { isDraftThreadId } from '../lib/threadLifecycle';
import type { SessionModelCatalog } from '../types/workbench';
import { SkydiveMark } from './SkydiveMark';

export interface VoiceContext {
  choice: { agent: string; model: string; effort: string; tier: string };
  session: string | null;
  dccTarget?: LiveDccTarget;
  models: { value: string; label: string }[];
}

export interface VoiceControlThread {
  id: string;
  agentId?: string | null;
  cuemeshSessionId?: string | null;
  isDraft?: boolean;
}

type BindingSelection = Parameters<typeof captureCallBinding>[0] extends () => infer S ? S : never;

export type VoiceControlState = BindingSelection & {
  activeAgentId?: string | null;
  leadAgentId?: string | null;
  cuemeshAgents: { id: string; model?: string | null }[];
  runtimeChangePending: boolean;
  pendingModelWrite?: string | null;
  modelCatalog: SessionModelCatalog;
  materializeDraftThread: (draftThreadId?: string) => Promise<string | null>;
};

export async function buildVoiceControlContext(
  activeThread: VoiceControlThread | null | undefined,
  getState: () => VoiceControlState,
): Promise<VoiceContext> {
  const binding = captureCallBinding(getState);
  if (!binding) throw new Error('unavailable_target');
  let session = activeThread?.cuemeshSessionId ?? null;
  if (activeThread && (activeThread.isDraft || isDraftThreadId(session))) {
    session = (await getState().materializeDraftThread(activeThread.id)) ?? null;
    if (!session) throw new Error('missing_session');
  }
  if (!binding.stillCurrent(session)) throw new Error('selection_changed');
  const state = getState();
  const recipient = activeThread?.agentId || state.activeAgentId || state.leadAgentId || 'codex';
  const profile = state.cuemeshAgents.find((agent) => agent.id === recipient);
  if (state.runtimeChangePending || state.pendingModelWrite === recipient) {
    throw new Error('model_pending');
  }
  const catalog = resolveDispatchCatalog(state.modelCatalog, profile?.model);
  if (!catalog) throw new Error('model_unavailable');
  return {
    session,
    dccTarget: binding.dccTarget,
    choice: {
      agent: recipient,
      model: catalog.currentModel === 'default' ? '' : catalog.currentModel || '',
      effort: catalog.currentEffort || '',
      tier: catalog.currentTier || '',
    },
    models: catalog.models.slice(0, 256).map(({ value, label }) => ({ value, label: label || value })),
  };
}

interface Props {
  disabled: boolean;
  context: () => Promise<VoiceContext>;
  onError?: (message: string) => void;
}

export function VoiceControlButton({ disabled, context, onError }: Props) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!isTauriRuntime() || !navigator.userAgent.includes('Windows')) return null;

  const launch = async () => {
    if (busy || disabled) return;
    setBusy(true);
    setError('');
    try {
      const request = await context();
      await invoke('open_voice_control', { request });
    } catch (cause) {
      const key = String(cause);
      const message = t(key === 'install_required' ? 'composer.voiceInstall'
        : key === 'already_running' ? 'composer.voiceActive'
        : key === 'shared_endpoint' ? 'composer.voiceLocalOnly'
        : 'composer.voiceUnavailable');
      setError(message);
      onError?.(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void launch()}
      aria-label={t('composer.voiceControl')}
      title={error || t('composer.voiceControl')}
      disabled={disabled || busy}
      aria-busy={busy}
      className="grid size-[30px] shrink-0 place-items-center whitespace-nowrap rounded-full text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] disabled:opacity-50"
    >
      {error ? <CircleAlert size={15} className="shrink-0 text-[var(--dcc-warning)]" /> : <SkydiveMark size={15} />}
      {error && <span role="status" className="sr-only">{error}</span>}
    </button>
  );
}
