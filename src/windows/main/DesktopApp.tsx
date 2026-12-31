import { lazy, StrictMode, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider } from '@lobehub/ui';
import { ChatIcon } from '@auroraview/icons/ui';
import { Copy, Minus, Square, X } from 'lucide-react';
import * as motion from 'motion/react-m';
import '@lobehub/ui/global.css';
import '@lobehub/ui/theme.css';
import '@lobehub/ui/css/Button.css';
import '@lobehub/ui/css/Segmented.css';
import '../../styles/tokens.css';
import '../../i18n';
import {
  subscribeWindowMaximized,
  windowClose,
  windowMinimize,
  windowToggleMaximize,
} from '../../api/workbenchCommands';
import { DesktopUpdateIndicator } from '../../components/updater/DesktopUpdateIndicator';
import { UpdateReleaseModal } from '../../components/updater/UpdateReleaseModal';
import { RootErrorBoundary } from '../../components/RootErrorBoundary';
import { isTauriShell, switchWorkbenchMode } from '../../platform/platformAdapter';
import { startDesktopAutoUpdateDaemon } from '../../services/desktopUpdater';
import { StartupCommit } from './StartupCommit';

const LazyGatewayCenter = lazy(() => import('./GatewayCenterPrototype'));

function DesktopApp() {
  const nativeTauri = isTauriShell();
  const [maximized, setMaximized] = useState(false);
  useEffect(() => startDesktopAutoUpdateDaemon(), []);

  useEffect(() => {
    if (!nativeTauri) return;
    const unlistenPromise = subscribeWindowMaximized(setMaximized);
    return () => {
      void unlistenPromise.then((fn) => fn());
    };
  }, [nativeTauri]);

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
            DCC Buddy · Gateway Center
          </span>
          <div className="flex items-center gap-0.5">
            <DesktopUpdateIndicator />
            <button
              type="button"
              onClick={() => switchWorkbenchMode('personal')}
              className="mr-1 flex h-[22px] items-center gap-1 rounded border border-[#2d2d34] bg-[#1b1b1f] px-2 text-[11px] text-[#b4b4bc] hover:bg-[#26262c] hover:text-[#f0f0f2]"
              title="返回 DCC Buddy 主工作台"
            >
              <ChatIcon decorative size={11.5} />
              <span>返回 DCC Buddy 工作台</span>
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
      <UpdateReleaseModal />
      <div className="min-h-0 flex-1">
        <Suspense
          fallback={
            <div className="grid h-full place-items-center bg-[var(--dcc-canvas)] text-[12px] text-[var(--dcc-muted)]">
              正在按需加载 Gateway Center 控制台…
            </div>
          }
        >
          <LazyGatewayCenter />
        </Suspense>
      </div>
    </div>
  </ConfigProvider>;
}

export function mountDesktop(container: HTMLElement, onCommit: () => void) {
  createRoot(container).render(
    <StrictMode>
      <StartupCommit onCommit={onCommit}>
        <RootErrorBoundary surface="gateway-center">
          <DesktopApp />
        </RootErrorBoundary>
      </StartupCommit>
    </StrictMode>,
  );
}
