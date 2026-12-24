import { useEffect, useMemo, useRef, useState } from 'react';
import { Edit3, Play, Save, X } from 'lucide-react';
import type { LoadedWorkspaceFile } from '../../types/workbench';
import {
  buildPptxBlob,
  disposePptxDeck,
  EMU_PER_INCH,
  parsePptx,
  type PptxDeck,
  type PptxShape,
  type PptxSlide,
} from '../../lib/pptx';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Convert an OOXML point size to rendered CSS pixels based on the slide's
 * physical width (EMU / EMU_PER_INCH) and the actual canvas container width.
 */
export function computeSlideFontSizePx(
  fontSizePt: number | undefined,
  deckWidthEmu: number,
  containerWidthPx: number,
  thumbnail = false,
): number {
  const pt = fontSizePt && fontSizePt > 0 ? fontSizePt : 16;
  const deckWidthInches = deckWidthEmu > 0 ? deckWidthEmu / EMU_PER_INCH : 13.3333;
  const safeContainerPx = containerWidthPx > 0 ? containerWidthPx : thumbnail ? 140 : 960;
  const px = (pt / 72) * (safeContainerPx / deckWidthInches);
  return Math.max(thumbnail ? 2 : 8, px);
}

function shapeStyle(shape: PptxShape, deck: PptxDeck): React.CSSProperties {
  return {
    left: `${(shape.x / deck.width) * 100}%`,
    top: `${(shape.y / deck.height) * 100}%`,
    width: `${(shape.width / deck.width) * 100}%`,
    height: `${(shape.height / deck.height) * 100}%`,
  };
}

function SlideCanvas({
  deck,
  slide,
  editing,
  onChange,
  onDoubleClick,
  thumbnail = false,
}: {
  deck: PptxDeck;
  slide: PptxSlide;
  editing: boolean;
  onChange: (shapeId: string, text: string) => void;
  onDoubleClick?: () => void;
  thumbnail?: boolean;
}) {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [canvasWidth, setCanvasWidth] = useState(thumbnail ? 140 : 960);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return undefined;
    const updateWidth = () => {
      const nextWidth = el.getBoundingClientRect().width;
      if (nextWidth > 0) setCanvasWidth(nextWidth);
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={canvasRef}
      className={`relative aspect-video w-full overflow-hidden rounded-[10px] border border-[var(--dcc-card-border)] shadow-xl ${thumbnail ? '' : 'min-h-0'}`}
      style={{ background: slide.backgroundColor }}
      onDoubleClick={onDoubleClick}
    >
      {slide.shapes.map((shape) => {
        const fontSize = `${computeSlideFontSizePx(shape.fontSizePt, deck.width, canvasWidth, thumbnail)}px`;
        return (
          <div key={shape.id} className="absolute overflow-hidden" style={shapeStyle(shape, deck)}>
            {shape.kind === 'image' && shape.imageUrl ? (
              <img src={shape.imageUrl} alt={shape.name} className="h-full w-full object-contain" draggable={false} />
            ) : editing ? (
              <textarea
                value={shape.text}
                onChange={(event) => onChange(shape.id, event.target.value)}
                className="h-full w-full resize-none border border-dashed border-[var(--dcc-focus-border)]/70 bg-[var(--dcc-text)]/10 p-1 text-[inherit] outline-none"
                style={{ fontSize, color: shape.color || 'var(--dcc-text)' }}
              />
            ) : (
              <div
                className="h-full w-full whitespace-pre-wrap break-words p-1 leading-[1.15]"
                style={{ fontSize, color: shape.color || 'var(--dcc-text)' }}
              >
                {shape.text}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function PresentationPreviewSurface({
  file,
  sourceUrl,
  title,
}: {
  file?: LoadedWorkspaceFile | null;
  sourceUrl?: string;
  title: string;
}) {
  const [deck, setDeck] = useState<PptxDeck | null>(null);
  const [slides, setSlides] = useState<PptxSlide[]>([]);
  const [selected, setSelected] = useState(0);
  const [editing, setEditing] = useState(false);
  const [presenting, setPresenting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useOverlayOcclusion(presenting);

  const url = sourceUrl || file?.mediaUrl || '';
  const fileName = file?.name || title || 'presentation.pptx';

  useEffect(() => {
    let cancelled = false;
    setSelected(0);
    setEditing(false);
    setPresenting(false);
    setLoading(true);
    setError(null);
    setDeck(null);
    setSlides([]);
    if (!url) {
      setLoading(false);
      setError('没有可读取的 PPTX 地址');
      return undefined;
    }
    void fetch(url)
      .then((response) => {
        if (!response.ok) throw new Error(`PPTX 读取失败（HTTP ${response.status}）`);
        return response.arrayBuffer();
      })
      .then((buffer) => parsePptx(buffer))
      .then((parsed) => {
        if (cancelled) {
          disposePptxDeck(parsed);
          return;
        }
        setDeck(parsed);
        setSlides(parsed.slides);
        setLoading(false);
      })
      .catch((cause) => {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : String(cause));
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [url]);

  useEffect(() => () => {
    if (deck) disposePptxDeck(deck);
  }, [deck]);

  useEffect(() => {
    if (!presenting) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setPresenting(false);
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault();
        setSelected((index) => Math.max(0, index - 1));
      } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === ' ') {
        event.preventDefault();
        setSelected((index) => Math.min(Math.max(0, slides.length - 1), index + 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [presenting, slides.length]);

  const safeIndex = slides.length > 0 ? Math.min(selected, slides.length - 1) : 0;
  const current = slides[safeIndex];
  const updateShape = (shapeId: string, text: string) => {
    setSlides((currentSlides) => currentSlides.map((slide, index) => index === safeIndex
      ? { ...slide, shapes: slide.shapes.map((shape) => shape.id === shapeId ? { ...shape, text } : shape) }
      : slide));
  };
  const save = () => {
    if (!deck) return;
    downloadBlob(buildPptxBlob(deck, slides), fileName.replace(/\.(pptx?|potx|odp)$/i, '') + '-edited.pptx');
  };
  const titleText = useMemo(() => fileName.replace(/\.(pptx?|potx|odp)$/i, ''), [fileName]);

  if (loading) return <div className="grid flex-1 place-items-center bg-[var(--dcc-canvas)] text-[12px] text-[var(--dcc-muted)]">正在解析 PPTX 幻灯片…</div>;
  if (error || !deck || !current) return <div className="grid flex-1 place-items-center bg-[var(--dcc-canvas)] p-6 text-center text-[12px] text-[var(--dcc-muted)]"><div><div className="mb-2 text-[var(--dcc-text)]">无法打开演示文稿</div><div>{error || '没有可显示的幻灯片'}</div></div></div>;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)] text-[var(--dcc-text)]">
      <header className="flex h-[46px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3">
        <div className="min-w-0"><div className="truncate text-[12.5px] font-semibold">{titleText}</div><div className="text-[10.5px] text-[var(--dcc-muted)]">{slides.length} 张幻灯片 · 资料空间</div></div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button type="button" onClick={() => setEditing((value) => !value)} className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] px-2.5 text-[11px] ${editing ? 'bg-[var(--dcc-focus-border)] text-white' : 'border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)]'}`} title="编辑幻灯片"><Edit3 size={12} /><span>{editing ? '完成编辑' : '编辑'}</span></button>
          <button type="button" onClick={() => setPresenting(true)} className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] bg-[var(--dcc-ink-btn)] px-2.5 text-[11px] text-[var(--dcc-ink-btn-fg)]" title="开始演示"><Play size={12} /><span>演示</span></button>
          <button type="button" onClick={save} className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] text-[var(--dcc-secondary)]" title="下载编辑后的 PPTX"><Save size={12} /><span>保存</span></button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <aside className="dcc-scroll-thin w-[156px] shrink-0 space-y-2 overflow-y-auto border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-2">
          {slides.map((slide, index) => <button key={slide.id} type="button" onClick={() => setSelected(index)} className={`w-full rounded-[8px] p-1 text-left ${index === safeIndex ? 'bg-[var(--dcc-focus-border)]/20 ring-2 ring-[var(--dcc-focus-border)]' : 'hover:bg-[var(--dcc-hover)]'}`}><div className="mb-1 text-[10px] text-[var(--dcc-muted)]">{index + 1}</div><SlideCanvas deck={deck} slide={slide} editing={false} onChange={() => undefined} thumbnail /></button>)}
        </aside>
        <main className="flex min-w-0 flex-1 items-center justify-center overflow-auto bg-[var(--dcc-viewport-bg)] p-5">
          <div className="w-full max-w-[1100px]"><SlideCanvas deck={deck} slide={current} editing={editing} onChange={updateShape} onDoubleClick={() => setPresenting(true)} /></div>
        </main>
      </div>
      {presenting && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/95 p-8"
          role="dialog"
          aria-label="演示模式"
          onDoubleClick={() => setPresenting(false)}
        >
          <button type="button" onClick={() => setPresenting(false)} className="absolute right-5 top-5 grid h-9 w-9 place-items-center rounded-full bg-white/10 text-white" title="退出演示" aria-label="退出演示"><X size={17} /></button>
          <button type="button" onClick={() => setSelected((index) => Math.max(0, index - 1))} onDoubleClick={(event) => event.stopPropagation()} className="absolute left-5 top-1/2 h-12 w-12 -translate-y-1/2 rounded-full bg-white/10 text-2xl text-white" aria-label="上一页">‹</button>
          <div className="w-[min(90vw,1400px)]" onDoubleClick={(event) => { event.stopPropagation(); setPresenting(false); }}>
            <SlideCanvas deck={deck} slide={current} editing={false} onChange={() => undefined} onDoubleClick={() => setPresenting(false)} />
          </div>
          <button type="button" onClick={() => setSelected((index) => Math.min(slides.length - 1, index + 1))} onDoubleClick={(event) => event.stopPropagation()} className="absolute right-5 top-1/2 h-12 w-12 -translate-y-1/2 rounded-full bg-white/10 text-2xl text-white" aria-label="下一页">›</button>
          <div className="absolute bottom-4 font-mono-tabular text-[11px] text-white/70">{safeIndex + 1} / {slides.length} · 双击画面或按 Esc 退出演示</div>
        </div>
      )}
    </div>
  );
}
