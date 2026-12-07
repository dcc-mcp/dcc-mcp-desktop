document.documentElement.dataset.theme = 'dark';

const container = document.getElementById('root');
if (container) {
  const qs = new URLSearchParams(window.location.search);
  const surface = (qs.get('surface') || '').toLowerCase();
  const isPersonalStudio =
    qs.get('workbench') === 'personal' ||
    Boolean(qs.get('dccHost')) ||
    surface === 'auroraview' ||
    surface === 'dcc-dock';
  const isPetWindow = qs.get('window') === 'pet';

  if (isPetWindow) {
    void Promise.all([
      import('./styles/tokens.css'),
      import('react'),
      import('react-dom/client'),
      import('./windows/pet/PetApp'),
    ]).then(([, React, ReactDOM, { default: PetApp }]) => {
      ReactDOM.createRoot(container).render(React.createElement(PetApp));
    });
  } else if (isPersonalStudio) {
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
