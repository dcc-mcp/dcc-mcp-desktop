import { splitMarkdownBlocks } from '@auroraview/agent-ui/performance';
import { useEffect, useState } from 'react';
import { useSmoothStreamedText } from '../vendor/conversation/useSmoothStreamedText';

const CHUNK_SIZE = 2048;
const desktopPace = { drainWindowSeconds: 0.08, maxCharsPerSecond: 8000 };

// Only seal runs of unindented prose, ATX headings and pipe-led table lines.
// An ambiguous line ends the fast path: the rest stays ONE Markdown document.
// In particular, never restart the scan inside a fence, HTML block, list or quote.
const ambiguousLine = /^[^\p{L}#|\n]/mu;

export function markdownParts(text: string): string[] {
  // Definitions and footnotes can change the interpretation of earlier blocks.
  if (text.length < CHUNK_SIZE || /\]:|\[\^|\r|\uFEFF/.test(text)) return [text];

  // A flat list followed by a table is an unambiguous top-level boundary.
  // Let Agent UI choose settled chunks, keeping loose list items together.
  if (/^[-*+] /m.test(text) && /^\|/m.test(text)) {
    const complex = text.search(/^(?![-*+] |[\p{L}#|]|$)/mu);
    const end = complex < 0 ? text.length : complex;
    const { settled, tail } = splitMarkdownBlocks(text.slice(0, end));
    if (settled.length && tail) {
      const blocks = [...settled, tail + text.slice(end)];
      const groups: string[] = [];
      let group = blocks[0];
      for (const block of blocks.slice(1)) {
        const separator = group.lastIndexOf('\n\n');
        const last = separator < 0 ? group : group.slice(separator + 2);
        if (block.startsWith('|') || last.startsWith('|')) {
          groups.push(group);
          group = block;
        } else group += '\n\n' + block;
      }
      if (groups.length) return [...groups, group];
    }
  }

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

type InlineDelimiter = '***' | '**' | '*' | '~~' | '__';

interface OpenDelimiter {
  marker: InlineDelimiter;
  contentStart: number;
}

/**
 * Complete unambiguous trailing inline Markdown constructs (`**`, `*`, `~~`, `__`,
 * inline code spans, and `[label](url` links) while a reply is actively streaming
 * so tokens do not flicker as raw markers before their closing delimiter arrives.
 *
 * Rules:
 * - Never modifies content inside an open fenced code block or indented code block.
 * - Operates only on the final active paragraph so completed earlier blocks stay untouched.
 * - Never closes bare dangling openers with no inner text (e.g. `"hello **"`).
 * - Called only while `streaming === true`; finished messages always render verbatim.
 */
export function completeStreamingInlineMarkdown(text: string): string {
  if (!text) return text;

  // 1. Scan lines to track fenced code blocks and find the start of the last paragraph.
  let inFence: { char: '`' | '~'; len: number } | null = null;
  let lastParagraphStart = 0;
  let sawBlankSinceParagraph = false;
  let lineStart = 0;

  while (lineStart <= text.length) {
    const nl = text.indexOf('\n', lineStart);
    const lineEnd = nl === -1 ? text.length : nl;
    const line = text.slice(lineStart, lineEnd);

    if (inFence) {
      const closeMatch = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (
        closeMatch &&
        closeMatch[1][0] === inFence.char &&
        closeMatch[1].length >= inFence.len
      ) {
        inFence = null;
        sawBlankSinceParagraph = true;
      }
    } else {
      const openMatch = line.match(/^ {0,3}(`{3,}|~{3,})/);
      if (openMatch) {
        const marker = openMatch[1];
        const rest = line.slice(openMatch[0].length);
        // CommonMark: backtick info strings cannot contain backticks.
        if (marker[0] === '~' || !rest.includes('`')) {
          inFence = { char: marker[0] as '`' | '~', len: marker.length };
        }
      } else if (line.trim().length === 0) {
        sawBlankSinceParagraph = true;
      } else if (sawBlankSinceParagraph) {
        lastParagraphStart = lineStart;
        sawBlankSinceParagraph = false;
      }
    }

    if (nl === -1) break;
    lineStart = nl + 1;
  }

  // Never rewrite text inside an open fenced code block.
  if (inFence) return text;

  const tail = text.slice(lastParagraphStart);
  if (!tail.trim()) return text;

  // Never rewrite a 4-space / tab indented code block paragraph.
  const nonEmptyTailLines = tail.split('\n').filter((l) => l.trim().length > 0);
  if (
    nonEmptyTailLines.length > 0 &&
    nonEmptyTailLines.every((l) => /^(?: {4}|\t)/.test(l))
  ) {
    return text;
  }

  // 2. Scan inline constructs across the active trailing paragraph.
  let openCode: { len: number; contentStart: number } | null = null;
  let openBracket: { isImage: boolean; index: number } | null = null;
  let openLinkDest: { isImage: boolean; destStart: number; parenDepth: number } | null = null;
  const delimStack: OpenDelimiter[] = [];
  let partialSuffix = '';

  const isLineStartAt = (idx: number): boolean => {
    let j = idx - 1;
    while (j >= 0 && tail[j] === ' ') j -= 1;
    return j < 0 || tail[j] === '\n';
  };

  let i = 0;
  while (i < tail.length) {
    const ch = tail[i];

    // Escaped character outside inline code.
    if (!openCode && ch === '\\' && i + 1 < tail.length) {
      i += 2;
      continue;
    }

    // Inline code spans (highest precedence; suppress inner emphasis & links).
    if (ch === '`') {
      let runEnd = i;
      while (runEnd < tail.length && tail[runEnd] === '`') runEnd += 1;
      const runLen = runEnd - i;

      if (openCode) {
        if (runLen === openCode.len) {
          openCode = null;
        }
      } else {
        // Avoid auto-closing a nascent line-start code fence like "`" or "``" at EOF.
        const nascentFenceAtEof = runEnd === tail.length && isLineStartAt(i);
        if (!nascentFenceAtEof) {
          openCode = { len: runLen, contentStart: runEnd };
        }
      }
      i = runEnd;
      continue;
    }

    if (openCode) {
      i += 1;
      continue;
    }

    // Inside `[label](url...` destination.
    if (openLinkDest) {
      if (ch === '\n') {
        openLinkDest = null;
      } else if (ch === '(') {
        openLinkDest.parenDepth += 1;
      } else if (ch === ')') {
        openLinkDest.parenDepth -= 1;
        if (openLinkDest.parenDepth <= 0) {
          openLinkDest = null;
        }
      }
      i += 1;
      continue;
    }

    // Link / image opener `[` or `![`.
    if (ch === '!' && tail[i + 1] === '[') {
      openBracket = { isImage: true, index: i };
      i += 2;
      continue;
    }
    if (ch === '[') {
      openBracket = { isImage: false, index: i };
      i += 1;
      continue;
    }
    if (ch === ']' && openBracket) {
      if (tail[i + 1] === '(') {
        openLinkDest = {
          isImage: openBracket.isImage,
          destStart: i + 2,
          parenDepth: 1,
        };
        openBracket = null;
        i += 2;
        continue;
      }
      openBracket = null;
      i += 1;
      continue;
    }

    // Strikethrough `~~` (and half-arrived trailing `~` for `~~strike~`).
    if (ch === '~') {
      let runEnd = i;
      while (runEnd < tail.length && tail[runEnd] === '~') runEnd += 1;
      const runLen = runEnd - i;
      const top = delimStack[delimStack.length - 1];

      if (runLen === 2) {
        if (top?.marker === '~~' && tail.slice(top.contentStart, i).trim().length > 0) {
          delimStack.pop();
        } else if (runEnd < tail.length && !/\s/.test(tail[runEnd])) {
          delimStack.push({ marker: '~~', contentStart: runEnd });
        }
      } else if (
        runLen === 1 &&
        runEnd === tail.length &&
        top?.marker === '~~' &&
        tail.slice(top.contentStart, i).trim().length > 0 &&
        !/\s/.test(tail[i - 1] || '')
      ) {
        delimStack.pop();
        partialSuffix += '~';
      }
      i = runEnd;
      continue;
    }

    // Double underscore `__` with strict word-boundary checks so snake_case is untouched.
    if (ch === '_' && tail[i + 1] === '_' && tail[i + 2] !== '_') {
      const prev = i > 0 ? tail[i - 1] : '';
      const next = tail[i + 2] ?? '';
      const top = delimStack[delimStack.length - 1];
      if (
        top?.marker === '__' &&
        tail.slice(top.contentStart, i).trim().length > 0 &&
        !/\s/.test(prev) &&
        !/[A-Za-z0-9]/.test(next)
      ) {
        delimStack.pop();
      } else if (
        !/[A-Za-z0-9]/.test(prev) &&
        next.length > 0 &&
        !/\s/.test(next)
      ) {
        delimStack.push({ marker: '__', contentStart: i + 2 });
      }
      i += 2;
      continue;
    }

    // Asterisk emphasis/strong (`*`, `**`, `***`).
    if (ch === '*') {
      let runEnd = i;
      while (runEnd < tail.length && tail[runEnd] === '*') runEnd += 1;
      const runLen = runEnd - i;
      const prev = i > 0 ? tail[i - 1] : '';
      const next = tail[runEnd] ?? '';

      // Skip markdown horizontal rules / unordered list bullets (`* item`).
      const isBullet = runLen === 1 && isLineStartAt(i) && (next === ' ' || next === '\t');
      if (isBullet) {
        i = runEnd;
        continue;
      }

      const canClose = i > 0 && !/\s/.test(prev);
      const canOpen = next.length > 0 && !/\s/.test(next);

      if (canClose && delimStack.length > 0) {
        let remaining = runLen;
        while (remaining > 0 && delimStack.length > 0) {
          const top = delimStack[delimStack.length - 1];
          const topLen = top.marker === '***' ? 3 : top.marker === '**' ? 2 : top.marker === '*' ? 1 : 0;
          if (topLen === 0 || tail.slice(top.contentStart, i).trim().length === 0) break;
          if (remaining >= topLen) {
            delimStack.pop();
            remaining -= topLen;
          } else if (runEnd === tail.length) {
            // Half-arrived closing delimiter right at EOF (e.g. `**bold*` or `***both**`).
            delimStack.pop();
            partialSuffix += '*'.repeat(topLen - remaining);
            remaining = 0;
          } else {
            break;
          }
        }
        if (remaining > 0 && canOpen) {
          if (remaining >= 3) delimStack.push({ marker: '***', contentStart: runEnd });
          else if (remaining === 2) delimStack.push({ marker: '**', contentStart: runEnd });
          else if (remaining === 1) delimStack.push({ marker: '*', contentStart: runEnd });
        }
      } else if (canOpen) {
        if (runLen === 3) delimStack.push({ marker: '***', contentStart: runEnd });
        else if (runLen === 2) delimStack.push({ marker: '**', contentStart: runEnd });
        else if (runLen === 1) delimStack.push({ marker: '*', contentStart: runEnd });
      }

      i = runEnd;
      continue;
    }

    i += 1;
  }

  // 3. Emit synthetic closing delimiters in LIFO order.
  let suffix = partialSuffix;

  if (openCode) {
    if (tail.slice(openCode.contentStart).trim().length > 0) {
      suffix += '`'.repeat(openCode.len);
    }
    return suffix ? text + suffix : text;
  }

  if (openLinkDest) {
    const dest = tail.slice(openLinkDest.destStart);
    // Do not invent a closing delimiter for a host action or a local file.
    if (!/\s/.test(dest) && /^<?(?:https?:\/\/|data:image\/)/i.test(dest)) {
      suffix += ')'.repeat(openLinkDest.parenDepth);
    }
  }

  for (let idx = delimStack.length - 1; idx >= 0; idx -= 1) {
    const entry = delimStack[idx];
    if (tail.slice(entry.contentStart).trim().length > 0) {
      suffix += entry.marker;
    }
  }

  return suffix ? text + suffix : text;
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
  const smooth = useSmoothStreamedText(short ? input : '', active && short, desktopPace);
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
