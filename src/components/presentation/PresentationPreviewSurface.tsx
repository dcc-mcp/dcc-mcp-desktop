import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { PlayStreamIcon, SaveIcon } from '@auroraview/icons/ui';
import { Edit3, Maximize, MoveHorizontal, X } from 'lucide-react';
import { useResourceLabels } from '../resources/resourceLabels';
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

const SlideCanvas = memo(function SlideCanvas({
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
  onChange?: (shapeId: string, text: string) => void;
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
      className={`relative w-full overflow-hidden rounded-lg border border-[var(--dcc-card-border)] shadow-xl ${thumbnail ? '' : 'min-h-0'}`}
      style={{ backgroundColor: slide.backgroundColor, aspectRatio: `${deck.width} / ${deck.height}` }}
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
                aria-label={shape.name}
                value={shape.text}
                onChange={(event) => onChange?.(shape.id, event.target.value)}
                className="h-full w-full resize-none border border-dashed border-[var(--dcc-focus-border)]/70 bg-[var(--dcc-text)]/10 p-1 text-[inherit] outline-none"
                style={{ fontSize, color: shape.color || (slide.backgroundColor === '#ffffff' ? 'black' : 'var(--dcc-text)') }}
              />
            ) : (
              <div
                className="h-full w-full whitespace-pre-wrap break-words p-1 leading-[1.15]"
                style={{ fontSize, color: shape.color || (slide.backgroundColor === '#ffffff' ? 'black' : 'var(--dcc-text)') }}
              >
                {shape.text}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
});

/** Only text deltas survive a file switch. The original ZIP and image URLs belong to the mounted player. */
export interface PresentationDraft {
  selected: number;
  editing: boolean;
  fitWidth: boolean;
  edits: ReadonlyMap<string, ReadonlyMap<string, string>>;
  dirty: boolean;
}

interface PresentationProps {
  file?: LoadedWorkspaceFile | null;
  sourceUrl?: string;
  title: string;
  initialDraft?: PresentationDraft;
  onDraftChange?: (draft: PresentationDraft) => void;
}

const tool = 'inline-flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2 text-xs hover:bg-[var(--dcc-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dcc-focus,var(--dcc-link))] [@media(pointer:coarse)]:size-11';
const modalButton = 'grid size-11 shrink-0 place-items-center whitespace-nowrap rounded-full bg-black/60 text-xl text-white hover:bg-black disabled:opacity-40';

export function PresentationPreviewSurface(props: PresentationProps) {
  const url = props.sourceUrl || props.file?.mediaUrl || '';
  return <PresentationPlayer key={url} {...props} url={url} />;
}

function PresentationPlayer({ url, file, title, initialDraft, onDraftChange }: PresentationProps & { url: string }) {
  const labels = useResourceLabels();
  const [deck, setDeck] = useState<PptxDeck | null>(null);
  const [draft, setDraft] = useState<PresentationDraft>(() => initialDraft ?? {
    selected: 0, editing: false, fitWidth: false, edits: new Map(), dirty: false,
  });
  const [presenting, setPresenting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const player = useRef<HTMLElement>(null);
  const selectedThumb = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const fileName = file?.name || title || 'presentation.pptx';
  const titleText = fileName.replace(/\.(pptx?|potx|odp)$/i, '');

  useOverlayOcclusion(presenting);

  useEffect(() => {
    const controller = new AbortController();
    let parsed: PptxDeck | undefined;
    setFailed(false);
    async function load() {
      if (!url) throw new Error('Missing slide source');
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error('Slide request failed');
      parsed = await parsePptx(await response.arrayBuffer());
      if (controller.signal.aborted) {
        disposePptxDeck(parsed);
        return;
      }
      if (!parsed.slides.length || !(parsed.width > 0 && parsed.height > 0)) setFailed(true);
      else setDeck(parsed);
    }
    void load().catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (parsed) disposePptxDeck(parsed);
    };
  }, [url, retry]);

  const slides = useMemo(() => (deck?.slides ?? []).map((slide) => {
    const changes = draft.edits.get(slide.xmlPath);
    if (!changes) return slide;
    return { ...slide, shapes: slide.shapes.map((shape) => {
      const text = changes.get(shape.id);
      return text === undefined ? shape : { ...shape, text };
    }) };
  }), [deck, draft.edits]);
  const index = Math.min(draft.selected, Math.max(0, slides.length - 1));
  const current = slides[index];

  useEffect(() => {
    if (!presenting) selectedThumb.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [deck, index, presenting]);
  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!presenting || !modal) return;
    modal.showModal();
    modal.focus();
    return () => modal.close();
  }, [presenting]);
  useEffect(() => {
    if (!deck || !onDraftChange || !player.current) return;
    // Keep paging scoped to the player. Do not take focus from a user who moved on during parsing.
    const focused = document.activeElement;
    if (focused === document.body || focused === player.current.closest('[data-resource-preview]')) {
      player.current.focus({ preventScroll: true });
    }
  }, [deck, onDraftChange]);

  function update(patch: Partial<PresentationDraft>) {
    const next = { ...draft, ...patch };
    setDraft(next);
    onDraftChange?.(next);
  }
  function select(next: number) {
    update({ selected: Math.min(slides.length - 1, Math.max(0, next)) });
  }
  function page(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
        event.shiftKey || (event.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')) return;
    if (presenting && event.key === 'Escape') setPresenting(false);
    else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(event.key)) select(index - 1);
    else if (['ArrowRight', 'ArrowDown', 'PageDown'].includes(event.key) ||
             (event.key === ' ' && !(event.target as HTMLElement).closest('button'))) select(index + 1);
    else if (event.key === 'Home') select(0);
    else if (event.key === 'End') select(slides.length - 1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
  function updateShape(id: string, text: string) {
    const edits = new Map(draft.edits);
    edits.set(current.xmlPath, new Map(edits.get(current.xmlPath)).set(id, text));
    update({ edits, dirty: true });
  }
  function save() {
    if (!deck) return;
    try {
      downloadBlob(buildPptxBlob(deck, slides), titleText + '-edited.pptx');
      update({ dirty: false });
      setExportFailed(false);
    } catch {
      setExportFailed(true);
    }
  }

  if (failed) return (
    <div className="grid flex-1 place-items-center p-4 text-center text-sm text-[var(--dcc-secondary)]">
      <div role="alert">{labels.readFailed}
        <button type="button" className={tool} onClick={() => setRetry(retry + 1)}>{labels.retry}</button>
      </div>
    </div>
  );
  if (!deck || !current) return <div role="status" className="grid flex-1 place-items-center text-xs text-[var(--dcc-muted)]">{labels.loading}</div>;

  // Size both the preview and the modal against the available space, including portrait decks.
  const fit = { width: `min(100cqw, ${100 * deck.width / deck.height}cqh)` };
  const fitLabel = draft.fitWidth ? labels.fit : labels.width;
  const editLabel = draft.editing ? labels.done : labels.edit;
  return (
    <section ref={player} aria-label={fileName} tabIndex={0} onKeyDown={page}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--dcc-canvas)] text-[var(--dcc-text)] [container-type:inline-size] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--dcc-focus,var(--dcc-link))]">
      <header className="flex min-h-12 shrink-0 items-center gap-1 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-2">
        <div className="min-w-0 flex-1 text-xs">
          <div className="truncate font-semibold" title={fileName}>{titleText}</div>
          <div aria-live="polite" className="truncate tabular-nums text-[var(--dcc-secondary)]">{index + 1} / {slides.length}{draft.dirty && ' · ' + labels.draft}</div>
        </div>
        <button type="button" className={tool} aria-label={fitLabel} title={fitLabel} onClick={() => update({ fitWidth: !draft.fitWidth })}>
          {draft.fitWidth ? <Maximize size={15} /> : <MoveHorizontal size={15} />}
        </button>
        <button type="button" className={tool} aria-label={editLabel} aria-pressed={draft.editing} title={editLabel} onClick={() => update({ editing: !draft.editing })}>
          <Edit3 size={15} /><span className="[@container(max-width:520px)]:hidden [@media(pointer:coarse)]:hidden">{editLabel}</span>
        </button>
        <button type="button" className={tool} aria-label={labels.export} title={labels.export} onClick={save}>
          <SaveIcon decorative size={15} /><span className="[@container(max-width:520px)]:hidden [@media(pointer:coarse)]:hidden">{labels.export}</span>
        </button>
        <button type="button" className={tool + ' bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)] hover:!bg-[var(--dcc-ink-btn)] hover:opacity-90'}
          aria-label={labels.present} title={labels.present} onClick={() => setPresenting(true)}>
          <PlayStreamIcon decorative size={15} /><span className="[@container(max-width:520px)]:hidden [@media(pointer:coarse)]:hidden">{labels.present}</span>
        </button>
      </header>
      {exportFailed && <p role="alert" className="p-2 text-xs text-[var(--dcc-failed)]">{labels.exportFailed}</p>}
      <div className="flex min-h-0 flex-1 [@container(max-width:560px)]:flex-col-reverse">
        <nav aria-label={labels.slides}
          className="dcc-scroll-thin flex w-36 shrink-0 flex-col gap-2 overflow-x-hidden overflow-y-auto border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-2 [@container(max-width:560px)]:w-full [@container(max-width:560px)]:flex-row [@container(max-width:560px)]:!overflow-x-auto [@container(max-width:560px)]:overflow-y-hidden">
          {slides.map((slide, n) => (
            <button key={slide.id} ref={n === index ? selectedThumb : null} type="button" aria-current={n === index ? 'page' : undefined}
              aria-label={labels.slides + ' ' + (n + 1)} onClick={() => select(n)}
              className={`w-full shrink-0 rounded-lg p-1 text-left [@container(max-width:560px)]:w-24 ${n === index ? 'ring-2 ring-[var(--dcc-focus-border)]' : 'hover:bg-[var(--dcc-hover)]'}`}>
              <div className="mb-1 text-xs tabular-nums text-[var(--dcc-muted)]">{n + 1}</div>
              <SlideCanvas deck={deck} slide={slide} editing={false} thumbnail />
            </button>
          ))}
        </nav>
        <div className="min-h-0 min-w-0 flex-1 overflow-auto bg-[var(--dcc-viewport-bg)] p-3">
          <div className="grid h-full min-h-full w-full justify-items-center [container-type:size]">
            <div className="my-auto" style={draft.fitWidth ? { width: '100%' } : fit}>
              <SlideCanvas deck={deck} slide={current} editing={draft.editing} onChange={updateShape}
                onDoubleClick={draft.editing ? undefined : () => setPresenting(true)} />
            </div>
          </div>
        </div>
      </div>
      {presenting && (
        <dialog ref={dialog} aria-label={labels.present} onCancel={() => setPresenting(false)}
          className="fixed inset-0 m-auto h-full max-h-[calc(100vh-32px)] w-full max-w-[calc(100vw-24px)] overflow-hidden border-0 bg-black p-0 text-white backdrop:bg-black">
          <div className="grid h-full w-full place-items-center [container-type:size]" onDoubleClick={() => setPresenting(false)}>
            <div style={fit}><SlideCanvas deck={deck} slide={current} editing={false} /></div>
          </div>
          <button type="button" className={modalButton + ' absolute right-2 top-2'} aria-label={labels.exit} title={labels.exit + ' (Esc)'} onClick={() => setPresenting(false)}><X size={18} /></button>
          <button type="button" className={modalButton + ' absolute left-2 top-1/2 -translate-y-1/2'} aria-label={labels.previous} disabled={!index} onClick={() => select(index - 1)}>‹</button>
          <button type="button" className={modalButton + ' absolute right-2 top-1/2 -translate-y-1/2'} aria-label={labels.next} disabled={index === slides.length - 1} onClick={() => select(index + 1)}>›</button>
          <div aria-live="polite" className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-lg bg-black/60 px-2 py-1 text-xs tabular-nums">{index + 1} / {slides.length} · Esc</div>
        </dialog>
      )}
    </section>
  );
}
