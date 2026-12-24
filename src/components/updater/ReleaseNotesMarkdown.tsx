import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Nodes, Root } from 'mdast';
import { boundedNote } from './selectReleaseNotes';
import './releaseNotesMarkdown.css';

const MAX_NODES = 1200;
const MAX_DEPTH = 16;
const MAX_TABLE_COLUMNS = 32;

export interface ReleaseMarkdownLabels {
  table: string;
  complete: string;
  incomplete: string;
  simplified: string;
}
const englishLabels: ReleaseMarkdownLabels = {
  table: 'Release notes table', complete: 'Completed', incomplete: 'Not completed',
  simplified: 'This section is shown as plain text.',
};

function excerpt(text: string) {
  const codepoints = [...text];
  return codepoints.length > 180 ? codepoints.slice(0, 180).join('') + '…' : text;
}

function readableText(text: string) {
  return text.replace(/(?:\b(?:[a-z][\w+.-]*:\/\/|www\.)\S+|\b[\w.+-]+@[\w.-]+\.[a-z]{2,})/gi, '')
    .replace(/\s+/g, ' ').trim();
}

// Limit parser work as well as *output*: even 16 KiB could consist solely of syntax.
// For exceptional delimiter density, preserve the original as escaped, plain text.
export function requiresPlainText(text: string) {
  if ((text.match(/[<>*_~`\[\]|()!#\\]/g)?.length ?? 0) > 2000) return true;
  return text.split('\n').some((line) => {
    let quotes = 0, indent = 0;
    for (const char of line) {
      if (char === '>') {
        if (++quotes >= 24) return true;
      } else if (/\s/u.test(char)) {
        if (quotes === 0 && ++indent >= 96) return true;
      } else {
        break;
      }
    }
    return false;
  });
}

function safeExcerpt(text: string) {
  // Fallback used only for an unusually complex document. Never preview raw Markdown or destinations.
  const line = text.split('\n').find((value) => /^[\p{L}\p{N}][^<>*_~`\[\]|()#!\\]+$/u.test(value.trim()) && !/\b(?:\w+:|www\.)/i.test(value));
  return line ? excerpt(line.trim()) : '';
}

function prose(node: Nodes): string {
  switch (node.type) {
    case 'text':
    case 'inlineCode': return node.value;
    case 'image':
    case 'imageReference': return node.alt ?? '';
    case 'break': return ' ';
    default: return 'children' in node ? node.children.map(prose).join('') : '';
  }
}

/** Enforce a budget before remark-rehype recursively builds/pads the DOM, and optionally
 * replace this same parsed tree with its first useful prose line for the collapsed banner. */
function releaseDocument(options: { summary: boolean; text: string; labels: ReleaseMarkdownLabels; headingLevel?: number }) {
  return (root: Root) => {
    let count = 0, paddedCells = 0, firstHeading = '', firstCode = '', summary = '';
    let firstLevel = options.headingLevel || 0;
    const pending: [Nodes, number][] = [[root, 0]];
    let complex = false;
    while (pending.length) {
      const [node, depth] = pending.pop()!;
      const columns = node.type === 'table' ? node.align?.length || 1 : 0;
      if (node.type === 'table') paddedCells += node.children.length * columns;
      if (++count > MAX_NODES || depth > MAX_DEPTH || columns > MAX_TABLE_COLUMNS || paddedCells > MAX_NODES / 2) {
        complex = true;
        break;
      }
      if (node.type === 'heading') {
        if (!firstLevel) firstLevel = node.depth;
        // The disclosure is h3. Normalize an author's first heading (often ###) to h4.
        node.depth = Math.max(4, Math.min(6, 4 + node.depth - firstLevel)) as 4 | 5 | 6;
      }
      if ('children' in node) {
        for (let i = node.children.length - 1; i >= 0; i--) pending.push([node.children[i], depth + 1]);
      }
    }
    if (complex) {
      root.children = options.summary
        ? [{ type: 'text', value: safeExcerpt(options.text) }]
        : [{ type: 'paragraph', children: [{ type: 'text', value: options.labels.simplified }] }, { type: 'code', value: options.text }];
      return;
    }
    if (options.summary) {
      function find(node: Nodes): void {
        if (summary) return;
        if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'tableCell') {
          const text = readableText(prose(node));
          if (node.type === 'heading') firstHeading ||= text;
          else summary = text;
        } else if (node.type === 'code') {
          firstCode ||= readableText(node.value.split('\n', 1)[0]);
        } else if ('children' in node && node.type !== 'footnoteDefinition') {
          for (const child of node.children) find(child);
        }
      }
      find(root);
      root.children = [{ type: 'text', value: excerpt(summary || firstHeading || firstCode) }];
    }
  };
}

// An explicit HTML vocabulary, no raw HTML plugins or rich chat handlers. Anchor URLs and
// image sources are never passed to a DOM element (even during SSR resource preloading).
const allowedElements = ['p', 'h4', 'h5', 'h6', 'ol', 'ul', 'li', 'pre', 'code', 'blockquote',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'em', 'strong', 'del', 'br', 'hr', 'a', 'img', 'input'];
function components(labels: ReleaseMarkdownLabels): Components {
  return {
    a: ({ children }) => <>{children}</>,
    img: ({ alt }) => <>{alt || ''}</>,
    input: ({ checked }) => <span className="release-notes-task" role="img"
      aria-label={checked ? labels.complete : labels.incomplete}>{checked ? '☑' : '☐'}</span>,
    table: ({ children }) => <div className="release-notes-table-wrap" role="region" tabIndex={0}
      aria-label={labels.table}><table>{children}</table></div>,
  };
}

interface MarkdownProps { text: string; labels?: ReleaseMarkdownLabels; headingLevel?: number }

const inlineElements = ['em', 'strong', 'del', 'code', 'br', 'a', 'img'];

function renderNotes({ text, labels = englishLabels, headingLevel }: MarkdownProps, summary: boolean, inline = false) {
  const bounded = boundedNote(text)?.text || '';
  if (requiresPlainText(bounded)) {
    return summary || inline ? safeExcerpt(bounded) : <><p>{labels.simplified}</p><pre><code>{bounded}</code></pre></>;
  }
  return <ReactMarkdown remarkPlugins={[remarkGfm, [releaseDocument, { summary, text: bounded, labels, headingLevel }]]}
    allowedElements={inline ? inlineElements : allowedElements} unwrapDisallowed components={components(labels)} urlTransform={() => ''}>
    {bounded}
  </ReactMarkdown>;
}

/** Shared display-only renderer for the updater and the offline, SSR maintainer preview. */
export function ReleaseNotesMarkdown(props: MarkdownProps) {
  return <div className="release-notes-markdown">{renderNotes(props, false)}</div>;
}

export function ReleaseNotesSummary({ text }: { text: string }) {
  return <>{renderNotes({ text }, true)}</>;
}

/** Inline-only markup for labels nested in buttons and headings. */
export function CardLabel({ text }: { text: string }) {
  return <span className="release-notes-markdown">{renderNotes({ text }, false, true)}</span>;
}
