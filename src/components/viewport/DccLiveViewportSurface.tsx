import { useEffect, useMemo, useState } from 'react';
import { Camera, Columns2, ExternalLink, Pause, Play } from 'lucide-react';
import { cuemeshClient } from '../../api/cuemeshClient';
import { DccBrandLogo } from '../DccBrandLogo';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { DccLiveFramePayload, RightTab } from '../../types/workbench';

export function DccLiveViewportSurface({ tab }: { tab: RightTab }) {
  const {
    instances,
    openDccLiveViewportTab,
    snapLocalDccWindow,
    showToast,
  } = useWorkbenchStore();

  const targetDcc = (tab.dccApp || instances[0]?.dccApp || 'maya').toLowerCase();
  const [frame, setFrame] = useState<DccLiveFramePayload | null>(null);
  const [streaming, setStreaming] = useState(true);
  const [loading, setLoading] = useState(true);

  const dccChoices = useMemo(() => {
    const base = ['maya', 'blender', 'houdini', 'unreal', 'krita'];
    for (const inst of instances) {
      const k = inst.dccApp.toLowerCase();
      if (!base.includes(k)) base.unshift(k);
    }
    return base;
  }, [instances]);

  const fetchFrame = async () => {
    const data = await cuemeshClient.getDccLiveFrame(targetDcc);
    setFrame(data);
    setLoading(false);
  };

  useEffect(() => {
    setLoading(true);
    void fetchFrame();
    if (!streaming) return;
    const timer = window.setInterval(() => {
      void fetchFrame();
    }, 1800);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetDcc, streaming]);

  const handleCaptureToChat = () => {
    if (!frame?.frameUrl) return;
    const dataUrl = frame.frameUrl;
    const base64Data =
      dataUrl.startsWith('data:') && dataUrl.includes(',') ? dataUrl.split(',')[1]! : '';
    const label = `${targetDcc}_live_viewport_${Date.now().toString(36)}.jpg`;
    useWorkbenchStore.setState((s) => ({
      pendingImages: [
        ...s.pendingImages,
        {
          id: `img_dcc_${Date.now()}`,
          name: label,
          mimeType: 'image/jpeg',
          dataUrl,
          base64Data,
          kind: 'viewport',
        },
      ],
      railView: 'home',
    }));
    showToast(`已截取 ${targetDcc.toUpperCase()} 当前视口画面到输入框`);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#111216]">
      <div className="flex h-[42px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 text-[11.5px] select-none">
        <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto">
          {dccChoices.map((dccKey) => {
            const active = dccKey === targetDcc;
            const online = instances.some((i) => i.dccApp.toLowerCase() === dccKey && i.online);
            return (
              <button
                key={dccKey}
                type="button"
                onClick={() => openDccLiveViewportTab(dccKey)}
                className={`inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11px] transition-colors ${
                  active
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'border-transparent text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-secondary)]'
                }`}
              >
                <DccBrandLogo dccApp={dccKey} size={12} />
                <span className="capitalize">{dccKey}</span>
                {online && <span className="h-1.5 w-1.5 rounded-full bg-[#22c55e]" />}
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setStreaming((v) => !v)}
            title={streaming ? '暂停 DWM 实时画面流' : '开启 DWM 实时画面流'}
            className={`inline-flex h-[26px] items-center gap-1 rounded-[7px] border px-2 text-[10.5px] ${
              streaming
                ? 'border-[#22c55e]/40 bg-[#22c55e]/10 text-[#22c55e]'
                : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)]'
            }`}
          >
            {streaming ? <Pause size={10.5} /> : <Play size={10.5} />}
            <span>{streaming ? 'LIVE' : '已暂停'}</span>
          </button>

          <button
            type="button"
            onClick={() => void snapLocalDccWindow(targetDcc, 'snap-side-by-side')}
            title="将本机 DCC 原生窗口磁吸分屏至屏幕右侧 62%，享受 0.0ms 原生键鼠与压感手感"
            className="inline-flex h-[26px] items-center gap-1 rounded-[7px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-active)]"
          >
            <Columns2 size={11.5} />
            <span>磁吸分屏 (0ms 原生)</span>
          </button>

          <button
            type="button"
            onClick={() => void snapLocalDccWindow(targetDcc, 'focus-dcc')}
            title="唤起目标 DCC 原生窗口至前台"
            className="grid h-[26px] w-[26px] place-items-center rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
          >
            <ExternalLink size={11.5} />
          </button>

          {frame?.frameUrl && (
            <button
              type="button"
              onClick={handleCaptureToChat}
              className="inline-flex h-[26px] items-center gap-1 rounded-[7px] bg-[var(--dcc-send-bg)] px-2.5 text-[11px] font-medium text-[var(--dcc-send-fg)]"
            >
              <Camera size={11.5} />
              <span>截帧对话</span>
            </button>
          )}
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto p-4">
        {loading && !frame ? (
          <div className="text-[12.5px] text-white/70">
            正在通过非侵入 DWM 通道连接 {targetDcc.toUpperCase()} 窗口视口…
          </div>
        ) : frame?.frameUrl ? (
          <>
            <img
              src={frame.frameUrl}
              alt={frame.windowTitle || targetDcc}
              className="max-h-full max-w-full rounded-[11px] border border-white/10 bg-[#181920] object-contain shadow-2xl"
            />
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-3 text-[11px] text-white/65">
              <span className="font-mono-tabular">
                {frame.source === 'win32_dwm'
                  ? `● DWM 非侵入实时窗口流 · ${frame.windowTitle} (PID ${frame.pid})`
                  : `○ 当前本机未打开 ${targetDcc.toUpperCase()} 前台窗口 · 展示最近视口快照 (${frame.snapshotName || 'latest'})`}
              </span>
              <span className="text-white/45">
                零 SetParent 句柄注入 · DCC 崩溃风险 0% · 支持后续无缝切换远端 WebRTC 云节点
              </span>
            </div>
          </>
        ) : (
          <div className="max-w-[380px] space-y-2 rounded-[13px] border border-white/10 bg-[#181920] p-5 text-center text-[12.5px] text-white/80">
            <div className="font-semibold">{targetDcc.toUpperCase()} 尚未启动前台窗口</div>
            <div className="text-[11.5px] text-white/55">
              启动 {targetDcc.toUpperCase()} 后，此处将自动通过 Windows DWM 非侵入采集实时视口画面，也可点击右上角「磁吸分屏」一键并排操作。
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
