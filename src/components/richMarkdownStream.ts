import { useEffect, useState } from 'react';
import { useSmoothStreamedText } from '../hooks/useSmoothStreamedText';

const CHUNK_SIZE = 2048;

// Only seal runs of unindented prose, ATX headings and pipe-led table lines.
// An ambiguous line ends the fast path: the rest stays ONE Markdown document.
// In particular, never restart the scan inside a fence, HTML block, list or quote.
const ambiguousLine = /^[^\p{L}#|\n]/mu;

export function markdownParts(text: string): string[] {
  // Definitions and footnotes can change the interpretation of earlier blocks.
  if (text.length < CHUNK_SIZE || /\]:|\[\^|\r|\uFEFF/.test(text)) return [text];

  const firstAmbiguous = text.search(ambiguousLine);
  const limit = firstAmbiguous === -1 ? text.length : firstAmbiguous;
  const parts: string[] = [];
  let start = 0;
  while (start + CHUNK_SIZE <= limit) {
    const blank = text.indexOf('\n\n', start + CHUNK_SIZE - 2);
    if (blank === -1 || blank + 2 > limit || blank + 2 >= text.length) break;
    // Each part must actually produce a block. Blank-only parts would add
    // spurious newlines when joining the rendered fragments.
    const part = text.slice(start, blank + 2);
    if (!part.trim()) return [text];
    parts.push(part);
    start = blank + 2;
  }
  // Preprocessing can turn the final token into whitespace.
  if (start && !text.slice(start).trim()) return [text];
  parts.push(text.slice(start));
  return parts;
}

interface Snapshot {
  input: string;
  visible: string;
  active: boolean;
}

export function useMarkdownSnapshot(input: string, streaming: boolean): string {
  const active = streaming && typeof window !== 'undefined';
  const short = input.length < CHUNK_SIZE;
  // Don't drive the reveal animation and the expensive parser on separate clocks.
  const smooth = useSmoothStreamedText(short ? input : '', active && short);
  const [frame, setFrame] = useState<Snapshot>(() => ({ input, visible: input, active }));

  // Compare against the *received* text, not only the last published prefix.
  // A rewrite of a pending suffix must be visible in this render, before effects.
  const append = active && frame.active && frame.input.length > 0 && input.startsWith(frame.input);
  let visible = input;
  if (append) {
    visible = short && smooth.length >= frame.visible.length ? smooth : frame.visible;
  }
  if (frame.input !== input || frame.visible !== visible || frame.active !== active) {
    setFrame({ input, visible, active });
  }

  const pending = active && !short && visible !== input;
  const interval = input.length < 8192 ? 80 : input.length < 32768 ? 160 : 240;
  // A flush can commit alongside the next append, leaving pending true.
  // Re-arm on visible progress, not on each incoming token.
  useEffect(() => {
    if (!pending) return;
    // A continuous stream must not postpone the trailing update indefinitely.
    // Read the latest input at dispatch, never a captured token from an older turn.
    const timer = window.setTimeout(() => {
      setFrame(latest => ({ ...latest, visible: latest.input }));
    }, interval);
    return () => window.clearTimeout(timer);
  }, [pending, interval, visible]);

  return visible;
}
