import { resolveWorkbenchEntrySurface } from './platform/platformAdapter';

document.documentElement.dataset.theme = 'dark';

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
    void Promise.all([
      import('./styles/tokens.css'),
      import('./i18n'),
      import('react'),
      import('react-dom/client'),
      import('./windows/main/MainWorkbench'),
    ]).then(([, , React, ReactDOM, { default: MainWorkbench }]) => {
      ReactDOM.createRoot(container).render(React.createElement(MainWorkbench));
    });
  } else {
    void import('./windows/main/DesktopApp')
      .then(({ mountDesktop }) => mountDesktop(container))
      .catch((error: unknown) => {
        console.error('Desktop startup failed', error);
        const message = document.getElementById('desktop-startup');
        if (message) message.textContent = '启动失败，请重新打开 DCC Buddy。';
      });
  }
}
