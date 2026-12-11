import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { resolveWorkbenchEntrySurface } from './platform/platformAdapter';

document.documentElement.dataset.theme = 'dark';

const STARTUP_PRELOAD_BUDGET_MS = 3200;

const isTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const waitForNextPaint = () =>
  new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => resolve());
    });
  });

const emitStartupProgress = (stage: string, label: string, progress: number) => {
  if (!isTauri()) return;
  void emit('startup-progress', { stage, label, progress }).catch(() => {});
};

const revealMainWindow = async () => {
  if (!isTauri()) return;
  emitStartupProgress('ready', 'Workspace ready', 100);
  await waitForNextPaint();
  void invoke('complete_startup').catch(() => {});
};

const container = document.getElementById('root');
if (container) {
  const entrySurface = resolveWorkbenchEntrySurface();

  if (entrySurface === 'pet') {
    void Promise.all([
      import('./styles/tokens.css'),
      import('react'),
      import('react-dom/client'),
      import('./windows/pet/PetApp'),
    ]).then(([, React, ReactDOM, { default: PetApp }]) => {
      ReactDOM.createRoot(container).render(React.createElement(PetApp));
    });
  } else if (entrySurface === 'personal') {
    emitStartupProgress('modules', 'Loading core modules and workspace state...', 38);
    void Promise.all([
      import('./styles/tokens.css'),
      import('./i18n'),
      import('react'),
      import('react-dom/client'),
      import('./stores/useWorkbenchStore'),
      import('./windows/main/MainWorkbench'),
    ])
      .then(async ([, , React, ReactDOM, { useWorkbenchStore }, { default: MainWorkbench }]) => {
        emitStartupProgress('workspace', 'Syncing workspace threads, DCC instances, and memory...', 68);
        try {
          await Promise.race([
            useWorkbenchStore.getState().bootstrapEcosystem(),
            new Promise<void>((resolve) => window.setTimeout(resolve, STARTUP_PRELOAD_BUDGET_MS)),
          ]);
        } catch {
          // Proceed with cached/default state so offline startup never stalls.
        }
        ReactDOM.createRoot(container).render(React.createElement(MainWorkbench));
        await revealMainWindow();
      })
      .catch(async (error: unknown) => {
        console.error('Personal workbench startup failed', error);
        await revealMainWindow();
      });
  } else {
    void import('./windows/main/DesktopApp')
      .then(async ({ mountDesktop }) => {
        mountDesktop(container);
        await revealMainWindow();
      })
      .catch(async (error: unknown) => {
        console.error('Desktop startup failed', error);
        const message = document.getElementById('desktop-startup');
        if (message) message.textContent = 'Startup failed. Please reopen DCC Buddy.';
        await revealMainWindow();
      });
  }
}
