document.documentElement.dataset.theme = 'dark';

const container = document.getElementById('root');
if (container) {
  void import('./windows/main/DesktopApp')
    .then(({ mountDesktop }) => mountDesktop(container))
    .catch((error: unknown) => {
      console.error('Desktop startup failed', error);
      const message = document.getElementById('desktop-startup');
      if (message) message.textContent = '启动失败，请重新打开 DCC-MCP Desktop。';
    });
}
