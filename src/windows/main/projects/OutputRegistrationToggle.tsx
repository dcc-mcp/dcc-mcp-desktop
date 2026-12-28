import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Library } from 'lucide-react';
import { cuemeshClient } from '../../../api/cuemeshClient';
import { registrationScope, useLibraryRegistration } from '../../../stores/libraryRegistration';
import { useWorkbenchStore, type WorkbenchState } from '../../../stores/useWorkbenchStore';

function activeScope(state: WorkbenchState) {
  const thread = state.threads.find(item => item.id === state.activeThreadId);
  return registrationScope(thread, cuemeshClient.getConnectionRevision(),
    state.activeAgentId || state.leadAgentId, state.draftWorktreePath || state.draftProjectDir || '');
}

export function OutputRegistrationToggle() {
  const { t } = useTranslation();
  const state = useWorkbenchStore();
  const scope = activeScope(state);
  const enabled = useLibraryRegistration(s => s.choices.has(scope.key));
  const [pending, setPending] = useState(false);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const connected = state.cuemeshOnline && state.liveRosterRevision === scope.connection;
  async function toggle() {
    const prefs = useLibraryRegistration.getState();
    if (enabled) {
      prefs.disable(scope);
      return;
    }
    const current = () => {
      const now = useWorkbenchStore.getState();
      return alive.current && now.cuemeshOnline && now.liveRosterRevision === scope.connection &&
        activeScope(now).key === scope.key;
    };
    if (pending || !connected || !current()) return;
    setPending(true);
    try {
      const { libraryAccount } = await import('../../../api/libraryIndex');
      const account = await libraryAccount(current);
      if (current()) prefs.enable(scope, account);
    } catch {
      if (current()) useWorkbenchStore.getState().showToast(t('registration.error'));
    } finally {
      if (alive.current) setPending(false);
    }
  }
  return <button type="button" role="switch" aria-checked={enabled} aria-busy={pending}
    data-testid="project-register-outputs" aria-label={t('registration.title')}
    disabled={pending || (!enabled && !connected)} onClick={() => void toggle()}>
    <Library size={16} aria-hidden />
    <span className="dcc-context-description">
      <span>{t('registration.title')}</span>
      <small>{t(connected ? scope.project ? 'registration.project' : 'registration.chat' : 'registration.disabled')}</small>
    </span>
    <span className="dcc-registration-track" aria-hidden="true"><span /></span>
  </button>;
}
