import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider } from '@lobehub/ui';
import * as motion from 'motion/react-m';
import '@lobehub/ui/global.css';
import '@lobehub/ui/theme.css';
import '@lobehub/ui/css/Button.css';
import '@lobehub/ui/css/Segmented.css';
import '../../styles/tokens.css';
import { DesktopUpdateBanner } from '../../components/updater/DesktopUpdateBanner';
import { startDesktopAutoUpdateDaemon } from '../../services/desktopUpdater';
import GatewayCenter from './GatewayCenterPrototype';

function DesktopApp() {
  useEffect(() => startDesktopAutoUpdateDaemon(), []);

  useEffect(() => {
    const fonts = document.createElement('link');
    fonts.rel = 'stylesheet';
    fonts.media = 'print';
    fonts.href = 'https://fonts.googleapis.com/css2?family=Atkinson+Hyperlegible+Next:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500&family=Instrument+Sans:wght@400;500;600;700&display=swap';
    fonts.addEventListener('load', () => { fonts.media = 'all'; }, { once: true });
    document.head.append(fonts);
    return () => { fonts.remove(); };
  }, []);

  return <ConfigProvider motion={motion} locale="zh-CN" enableCustomFonts={false}>
    <DesktopUpdateBanner />
    <GatewayCenter />
  </ConfigProvider>;
}

export function mountDesktop(container: HTMLElement) {
  createRoot(container).render(<StrictMode><DesktopApp /></StrictMode>);
}
