import { useEffect, useState } from 'react';
import { Minimize2, Power, ShieldCheck, X } from 'lucide-react';
import { isTauriRuntime, quitApp, windowHide } from '../../api/workbenchCommands';
import { playUiSound } from '../../lib/uiSounds';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

async function performGracefulPetQuit(): Promise<void> {
  notifyModal('closed');
  useWorkbenchStore.getState().setExitingState('quitting');
  playUiSound('call-end');
  await new Promise<void>((resolve) => window.setTimeout(resolve, 420));
  await quitApp();
}

export type DesktopCloseBehavior = 'ask' | 'minimize_to_tray' | 'quit_app';

const CLOSE_BEHAVIOR_KEY = 'dcc_buddy_close_behavior_v1';

type ModalMode = 'closed' | 'close_choice' | 'confirm_quit';

let currentModalMode: ModalMode = 'closed';
const modalListeners = new Set<(mode: ModalMode) => void>();
const prefListeners = new Set<(pref: DesktopCloseBehavior) => void>();

function notifyModal(mode: ModalMode): void {
  currentModalMode = mode;
  for (const fn of modalListeners) {
    fn(mode);
  }
}

export function getDesktopCloseBehavior(): DesktopCloseBehavior {
  if (typeof window === 'undefined') return 'ask';
  try {
    const raw = localStorage.getItem(CLOSE_BEHAVIOR_KEY);
    if (raw === 'minimize_to_tray' || raw === 'quit_app' || raw === 'ask') {
      return raw;
    }
  } catch {
    // Ignore storage read issues
  }
  return 'ask';
}

export function setDesktopCloseBehavior(next: DesktopCloseBehavior): void {
  try {
    localStorage.setItem(CLOSE_BEHAVIOR_KEY, next);
  } catch {
    // Ignore storage write issues
  }
  for (const fn of prefListeners) {
    fn(next);
  }
}

export function requestDesktopWindowClose(): void {
  if (!isTauriRuntime()) {
    window.close();
    return;
  }
  const behavior = getDesktopCloseBehavior();
  if (behavior === 'minimize_to_tray') {
    windowHide();
    return;
  }
  if (behavior === 'quit_app') {
    void performGracefulPetQuit();
    return;
  }
  notifyModal('close_choice');
}

export function openDesktopQuitConfirm(): void {
  if (!isTauriRuntime()) {
    window.close();
    return;
  }
  notifyModal('confirm_quit');
}

export function closeDesktopExitModal(): void {
  notifyModal('closed');
}

export function useDesktopExitModalOpen(): boolean {
  const [open, setOpen] = useState<boolean>(() => currentModalMode !== 'closed');
  useEffect(() => {
    const listener = (mode: ModalMode) => setOpen(mode !== 'closed');
    modalListeners.add(listener);
    return () => {
      modalListeners.delete(listener);
    };
  }, []);
  return open;
}

export function DesktopExitPromptModal() {
  const [mode, setMode] = useState<ModalMode>(() => currentModalMode);
  const [rememberChoice, setRememberChoice] = useState(false);
  const [quitting, setQuitting] = useState(false);

  useEffect(() => {
    const listener = (next: ModalMode) => {
      setMode(next);
      if (next !== 'closed') {
        setRememberChoice(false);
        setQuitting(false);
      }
    };
    modalListeners.add(listener);
    return () => {
      modalListeners.delete(listener);
    };
  }, []);

  if (mode === 'closed') {
    return null;
  }

  const handleMinimizeToTray = () => {
    if (mode === 'close_choice' && rememberChoice) {
      setDesktopCloseBehavior('minimize_to_tray');
    }
    notifyModal('closed');
    windowHide();
  };

  const handleFullQuit = async () => {
    if (mode === 'close_choice' && rememberChoice) {
      setDesktopCloseBehavior('quit_app');
    }
    setQuitting(true);
    await performGracefulPetQuit();
  };

  return (
    <div
      onClick={() => !quitting && notifyModal('closed')}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="dcc-exit-dialog-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[432px] rounded-[16px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-5 text-[var(--dcc-text)]"
        style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <h2
              id="dcc-exit-dialog-title"
              className="text-[15.5px] font-semibold tracking-[-0.01em] text-[var(--dcc-text)]"
            >
              {mode === 'confirm_quit' ? '彻底退出 DCC Buddy？' : '关闭 DCC Buddy 窗口'}
            </h2>
            <p className="text-[12.5px] leading-[1.55] text-[var(--dcc-muted)]">
              {mode === 'confirm_quit'
                ? '退出时将通过 sidecarkit 统一关闭本客户端托管的 CueMesh、网关及子进程树，不会影响正在运行的 DCC 软件或外部独立服务。'
                : '请选择关闭窗口时的行为（随时可在「设置」中修改）：'}
            </p>
          </div>
          <button
            type="button"
            disabled={quitting}
            onClick={() => notifyModal('closed')}
            aria-label="取消关闭"
            className="rounded-lg p-1 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <X size={15} />
          </button>
        </div>

        {mode === 'close_choice' && (
          <label className="mt-3.5 flex cursor-pointer items-center gap-2 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2 text-[12px] text-[var(--dcc-secondary)] select-none">
            <input
              type="checkbox"
              checked={rememberChoice}
              onChange={(e) => setRememberChoice(e.target.checked)}
              className="accent-[var(--dcc-text)]"
            />
            <span>记住我的选择，下次点击关闭按钮时直接执行</span>
          </label>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {mode === 'close_choice' ? (
            <button
              type="button"
              disabled={quitting}
              onClick={handleMinimizeToTray}
              className="inline-flex h-[34px] items-center gap-1.5 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3.5 text-[12.5px] font-medium text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
            >
              <Minimize2 size={13.5} />
              <span>最小化到托盘</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={quitting}
              onClick={() => notifyModal('closed')}
              className="inline-flex h-[34px] items-center rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3.5 text-[12.5px] font-medium text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
            >
              取消
            </button>
          )}

          <button
            type="button"
            disabled={quitting}
            onClick={() => void handleFullQuit()}
            className="inline-flex h-[34px] items-center gap-1.5 rounded-[10px] bg-[var(--dcc-ink-btn)] px-3.5 text-[12.5px] font-medium text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            <Power size={13.5} />
            <span>{quitting ? '正在安全关闭服务…' : '彻底退出并关闭托管服务'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export function DesktopCloseBehaviorCard() {
  const [behavior, setBehaviorState] = useState<DesktopCloseBehavior>(() =>
    getDesktopCloseBehavior(),
  );

  useEffect(() => {
    const listener = (next: DesktopCloseBehavior) => setBehaviorState(next);
    prefListeners.add(listener);
    return () => {
      prefListeners.delete(listener);
    };
  }, []);

  if (!isTauriRuntime()) {
    return null;
  }

  const options: Array<{ id: DesktopCloseBehavior; title: string; desc: string }> = [
    {
      id: 'ask',
      title: '每次询问 (默认)',
      desc: '点击右上角关闭按钮时弹出提示，自由选择最小化到托盘或彻底退出。',
    },
    {
      id: 'minimize_to_tray',
      title: '最小化到系统托盘',
      desc: '保持 CueMesh、配对服务与本地网关在后台常驻，可从托盘随时唤醒。',
    },
    {
      id: 'quit_app',
      title: '彻底退出并关闭托管服务',
      desc: '通过 sidecarkit 统一排空并回收所有本客户端拉起的子服务与进程树。',
    },
  ];

  return (
    <section className="space-y-3 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--dcc-text)]">
            <ShieldCheck size={15} className="text-[var(--dcc-secondary)]" />
            <span>窗口关闭行为与服务生命周期托管 (sidecarkit 0.3.0)</span>
          </h2>
          <p className="mt-0.5 text-[11.5px] text-[var(--dcc-muted)]">
            支持新版本自动接管旧客户端实例，并在退出时安全清理托管的 CueMesh、网关及子进程树，不影响外部 DCC 软件。
          </p>
        </div>

        <button
          type="button"
          onClick={openDesktopQuitConfirm}
          className="inline-flex h-[30px] items-center gap-1.5 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-3.5 text-[12px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
        >
          <Power size={12.5} />
          <span>立即彻底退出</span>
        </button>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-3">
        {options.map((opt) => {
          const active = behavior === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => setDesktopCloseBehavior(opt.id)}
              className={`flex flex-col justify-between gap-1.5 rounded-[12px] border p-3 text-left transition-colors ${
                active
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] hover:bg-[var(--dcc-hover)]'
              }`}
            >
              <span className="text-[12.5px] font-semibold text-[var(--dcc-text)]">
                {opt.title}
              </span>
              <span className="text-[11px] leading-[1.45] text-[var(--dcc-muted)]">
                {opt.desc}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
