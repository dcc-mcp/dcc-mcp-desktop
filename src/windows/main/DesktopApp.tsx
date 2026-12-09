import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider } from '@lobehub/ui';
import { Copy, MessageCircle, Minus, Square, X } from 'lucide-react';
import * as motion from 'motion/react-m';
import '@lobehub/ui/global.css';
import '@lobehub/ui/theme.css';
import '@lobehub/ui/css/Button.css';
import '@lobehub/ui/css/Segmented.css';
import '../../styles/tokens.css';
import {
  subscribeBuddyIdentityChanged,
  subscribeWindowMaximized,
  windowClose,
  windowMinimize,
  windowToggleMaximize,
} from '../../api/workbenchCommands';
import { DesktopUpdateBanner } from '../../components/updater/DesktopUpdateBanner';
import { isTauriShell, switchWorkbenchMode } from '../../platform/platformAdapter';
import { startDesktopAutoUpdateDaemon } from '../../services/desktopUpdater';
import { loadStoredBuddyIdentity } from '../../utils/buddyIdentity';
import GatewayCenter from './GatewayCenterPrototype';

function DesktopApp() {
  const nativeTauri = isTauriShell();
  const [maximized, setMaximized] = useState(false);
  const [buddyName, setBuddyName] = useState<string>(() => loadStoredBuddyIdentity().name);
  useEffect(() => startDesktopAutoUpdateDaemon(), []);

  useEffect(() => {
    const unlistenIdentity = subscribeBuddyIdentityChanged((report) => {
      if (report?.config?.name) {
        setBuddyName(report.config.name);
      }
    });
    return () => {
      void unlistenIdentity.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    if (!nativeTauri) return;
    const unlistenPromise = subscribeWindowMaximized(setMaximized);
    return () => {
      void unlistenPromise.then((fn) => fn());
    };
  }, [nativeTauri]);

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
    <div className="flex h-full w-full flex-col overflow-hidden">
      {nativeTauri && (
        <header
          className="flex h-[32px] shrink-0 items-center justify-between border-b border-[#222225] bg-[#111113] pl-3 pr-1 select-none"
          data-tauri-drag-region
          onDoubleClick={(ev) => {
            if ((ev.target as HTMLElement)?.closest('button')) return;
            windowToggleMaximize();
          }}
        >
          <span className="text-[12px] font-medium text-[#b4b4bc]" data-tauri-drag-region>
            {buddyName} · Gateway Center
          </span>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => switchWorkbenchMode('personal')}
              className="mr-1 flex h-[22px] items-center gap-1 rounded border border-[#2d2d34] bg-[#1b1b1f] px-2 text-[11px] text-[#b4b4bc] hover:bg-[#26262c] hover:text-[#f0f0f2]"
              title={`返回 ${buddyName} 主工作台`}
            >
              <MessageCircle size={11.5} />
              <span>返回 {buddyName} 工作台</span>
            </button>
            <button
              type="button"
              onClick={windowMinimize}
              aria-label="Minimize"
              className="grid h-[26px] w-[34px] place-items-center rounded text-[#8e8e93] hover:bg-[#222225] hover:text-[#f0f0f2]"
            >
              <Minus size={12.5} />
            </button>
            <button
              type="button"
              onClick={windowToggleMaximize}
              aria-label={maximized ? 'Restore' : 'Maximize'}
              title={maximized ? '还原窗口' : '最大化窗口'}
              className="grid h-[26px] w-[34px] place-items-center rounded text-[#8e8e93] hover:bg-[#222225] hover:text-[#f0f0f2]"
            >
              {maximized ? <Copy size={10.5} /> : <Square size={10.5} />}
            </button>
            <button
              type="button"
              onClick={windowClose}
              aria-label="Close"
              className="grid h-[26px] w-[34px] place-items-center rounded text-[#8e8e93] hover:bg-[#ef4444] hover:text-white"
            >
              <X size={13.5} />
            </button>
          </div>
        </header>
      )}
      <DesktopUpdateBanner />
      <div className="min-h-0 flex-1">
        <GatewayCenter />
      </div>
    </div>
  </ConfigProvider>;
}

export function mountDesktop(container: HTMLElement) {
  createRoot(container).render(<StrictMode><DesktopApp /></StrictMode>);
}
