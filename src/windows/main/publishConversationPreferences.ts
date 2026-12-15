import { workbenchPreferences, type ConversationPreferences } from '../../vendor/conversation/preferences';

type WriteSettings = (value: ConversationPreferences) => Promise<void>;

/** Serialize native writes so a slow save cannot overwrite a later change. */
export function preferencePublisher(write: WriteSettings, failed: () => void) {
  let latest = 0;
  let sending = Promise.resolve();
  let saved: string | undefined;
  return (values: Parameters<typeof workbenchPreferences>[0]) => {
    const safe = workbenchPreferences(values);
    if (!safe) return Promise.resolve();
    const revision = ++latest;
    const key = JSON.stringify(safe);
    sending = sending.then(async () => {
      if (revision !== latest || saved === key) return;
      try {
        await write(safe);
        saved = key;
      } catch {
        failed();
      }
    });
    return sending;
  };
}

export const publishConversationPreferences = preferencePublisher(async preferences => {
  const {invoke} = await import('@tauri-apps/api/core');
  await invoke('sync_assistant_preferences', {preferences});
}, () => console.warn('Assistant display preferences could not be synchronized.'));
