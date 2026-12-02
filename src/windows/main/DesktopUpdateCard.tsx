import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, RefreshCw, Rocket } from 'lucide-react';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';

type UpdateState = 'checking' | 'current' | 'available' | 'installing' | 'error';

export default function DesktopUpdateCard() {
  const [update, setUpdate] = useState<Update | null>(null);
  const [state, setState] = useState<UpdateState>('checking');
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState('正在检查 dcc-mcp Desktop 更新…');
  const activeUpdate = useRef<Update | null>(null);

  const closeUpdate = async () => {
    const current = activeUpdate.current;
    activeUpdate.current = null;
    if (current) await current.close().catch(() => undefined);
  };

  const checkForUpdate = async () => {
    setState('checking');
    setMessage('正在检查 dcc-mcp Desktop 更新…');
    setProgress(0);
    await closeUpdate();
    try {
      const result = await check({ timeout: 10_000 });
      activeUpdate.current = result;
      setUpdate(result);
      if (result) {
        setState('available');
        setMessage(`发现版本 ${result.version}，可以直接安装。`);
      } else {
        setState('current');
        setMessage('当前已经是最新版本。');
      }
    } catch (cause) {
      setState('error');
      setMessage(cause instanceof Error ? cause.message : String(cause));
    }
  };

  useEffect(() => {
    void checkForUpdate();
    return () => {
      void closeUpdate();
    };
  }, []);

  const install = async () => {
    if (!update) return;
    setState('installing');
    setMessage('正在下载并安装更新…');
    try {
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          setProgress(1);
        } else if (event.event === 'Progress') {
          setProgress((current) => Math.min(94, current + Math.max(1, Math.round(event.data.chunkLength / 100_000))));
        } else {
          setProgress(100);
        }
      }, { restartAfterInstall: true });
      await relaunch();
    } catch (cause) {
      setState('error');
      setMessage(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const tone = state === 'error'
    ? 'border-[#5b3438] bg-[#2a1b1e] text-[#fca5a5]'
    : state === 'available' || state === 'installing'
      ? 'border-[#435a3d] bg-[#283526] text-[#d5edba]'
      : 'border-[#35434a] bg-[#202c31] text-[#c6e3e7]';

  return (
    <section className="rounded-[8px] border border-[#303037] bg-[#202023] p-3">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[12px] font-medium text-[#f4f4f5]"><span className="flex h-6 w-6 items-center justify-center rounded bg-[#30413b] text-[#c6e5b4]"><Rocket size={13} /></span>dcc-mcp Desktop</div>
          <p className="mt-1 text-[11px] leading-relaxed text-[#96969e]">自动检查签名更新，安装后由 Windows 安装器完成当前用户版本替换。</p>
        </div>
        <button type="button" onClick={() => void checkForUpdate()} disabled={state === 'checking' || state === 'installing'} className="rounded p-1.5 text-[#9b9ba3] hover:bg-[#303037] hover:text-[#f4f4f5] disabled:opacity-40" title="检查桌面更新"><RefreshCw size={14} className={state === 'checking' ? 'animate-spin' : ''} /></button>
      </div>
      <div className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded border px-2.5 py-2 text-[10px] ${tone}`}>
        <span className="min-w-0 truncate">{message}{state === 'installing' && progress > 0 ? ` · ${progress}%` : ''}</span>
        {(state === 'available' || state === 'installing') && <button type="button" disabled={state === 'installing'} onClick={() => void install()} className="flex shrink-0 items-center gap-1 rounded border border-[#57724b] px-2 py-1 text-[#e0f2c8] hover:bg-[#344832] disabled:opacity-50"><Download size={12} />{state === 'installing' ? '安装中…' : '立即更新'}</button>}
        {state === 'current' && <CheckCircle2 size={13} />}
      </div>
      {update?.body && <p className="mt-2 line-clamp-2 text-[10px] text-[#7f858c]">{update.body}</p>}
    </section>
  );
}
