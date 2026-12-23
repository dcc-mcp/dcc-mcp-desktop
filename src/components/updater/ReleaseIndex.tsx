import { useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import remarkGfm from 'remark-gfm';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import type { Nodes, Root } from 'mdast';
import { CardLabel, ReleaseNotesMarkdown, prose, requiresPlainText } from './ReleaseNotesMarkdown';
import { boundedNote } from './selectReleaseNotes';

interface Section {
  title: string;
  label?: string;
  text: string;
  items: number;
  depth: number;
}

// Split on document-level headings from the same parser as the renderer, so
// indented code, definitions, nested headings and root lists keep their authored
// meaning. Ambiguous documents stay as one Markdown tree.
const parser = unified().use(remarkParse).use(remarkGfm);

// Definitions resolve across the whole document in CommonMark/GFM even when
// nested inside a blockquote or list item, so any definition forces one tree.
function hasSharedDefinitions(root: Root): boolean {
  const pending: Nodes[] = [root];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type === 'definition' || node.type === 'footnoteDefinition') return true;
    if ('children' in node) pending.push(...node.children);
  }
  return false;
}

// Extract the authored inline Markdown inside a heading span (excluding ATX
// markers and Setext underlines). `prose` is only used for category lookup.
function headingInline(heading: Nodes, source: string): string {
  const span = source.slice(heading.position?.start.offset ?? 0, heading.position?.end.offset ?? source.length);
  return span.replace(/^\s*#{1,6}\s+/, '').replace(/\s+#+[ \t]*$/, '')
    .replace(/^([\s\S]+?)[ \t]*\r?\n[ \t]*-+[ \t]*(?:\r?\n|$)/, '$1').trim();
}

export function releaseSections(notes: string): Section[] {
  const text = boundedNote(notes)?.text;
  if (!text || requiresPlainText(text)) return [];
  let root: Root;
  try {
    root = parser.parse(text);
  } catch {
    return [];
  }
  const children = root.children;
  if (children.length > 400 || children.some((child) => !child.position) || hasSharedDefinitions(root)) return [];
  const headings: Array<{ title: string; label: string; depth: number;
    child: number; start: number; end: number }> = [];
  let preamble = '';
  for (const [index, child] of children.entries()) {
    if (child.type !== 'heading' || child.depth < 2 || child.depth > 4) continue;
    const title = prose(child).trim();
    if (!title || title.length > 120) return [];
    if (!headings.length && child.position!.start.offset > 0) {
      preamble = text.slice(0, child.position!.start.offset);
    }
    headings.push({ title, label: headingInline(child, text), depth: child.depth, child: index,
      start: child.position!.start.offset, end: child.position!.end.offset });
  }
  if (headings.length < 2 || headings.length > 32) return [];
  const sections: Section[] = [];
  if (preamble.trim()) sections.push({ title: '', text: preamble, items: 0, depth: 0 });
  for (const [index, heading] of headings.entries()) {
    const endChild = index + 1 < headings.length ? headings[index + 1].child : children.length;
    const endOffset = index + 1 < headings.length
      ? headings[index + 1].start
      : children[children.length - 1].position!.end.offset;
    // Drop the heading AST span (ATX marker/text or both Setext lines) so the
    // outer <Heading> renders it exactly once. Keep the trailing newline that
    // separates it from the body, including when the title is the last line.
    const bodyStart = heading.end + (text[heading.end] === '\n' ? 1
      : text[heading.end] === '\r' && text[heading.end + 1] === '\n' ? 2 : 0);
    // A root list may be indented; only its direct items are top-level entries.
    const items = children.slice(heading.child + 1, endChild).reduce(
      (count, child) => count + (child.type === 'list' ? child.children.length : 0), 0);
    sections.push({ title: heading.title, label: heading.label, depth: heading.depth,
      items, text: text.slice(bodyStart, endOffset) });
  }
  return sections;
}

const categories: Record<string, string> = {
  features: 'features', 'new features': 'features', 'bug fixes': 'fixes', fixes: 'fixes',
  'performance improvements': 'performance', improvements: 'improvements',
};

const headingTags = { 4: 'h4', 5: 'h5', 6: 'h6' } as const;

function headingTag(depth: number, minDepth: number): 'h4' | 'h5' | 'h6' {
  return headingTags[Math.max(4, Math.min(6, 4 + depth - minDepth)) as 4 | 5 | 6];
}

export function ReleaseIndex({ text, version }: { text: string; version: string }) {
  const { t } = useTranslation();
  const id = useId();
  const [current, setCurrent] = useState(0);
  const targets = useRef<Array<HTMLElement | null>>([]);
  const sections = useMemo(() => releaseSections(text), [text]);
  const labels = {
    table: t('desktopUpdate.markdown.table'),
    complete: t('desktopUpdate.markdown.complete'),
    incomplete: t('desktopUpdate.markdown.incomplete'),
    simplified: t('desktopUpdate.markdown.simplified'),
  };
  if (sections.length < 2) return <ReleaseNotesMarkdown text={text} labels={labels} />;
  const titled = sections.filter((section) => section.title);
  const titleDepth = titled.length ? Math.min(...titled.map((section) => section.depth)) : 4;
  const labelsBySection = sections.map(({ title }) => {
    if (!title) return t('desktopUpdate.overview');
    const key = title.toLowerCase();
    return Object.hasOwn(categories, key) ? t('desktopUpdate.' + categories[key]) : '';
  });
  return (
    <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(140px,23%)_minmax(0,1fr)] sm:gap-5">
      <nav aria-label={t('desktopUpdate.releaseSections')}
        className="dcc-scroll-thin-responsive flex max-h-[min(48vh,440px)] gap-1 overflow-x-auto border-b border-[var(--dcc-divider)] pb-2 sm:flex-col sm:overflow-x-hidden sm:overflow-y-auto sm:border-b-0 sm:border-r sm:pr-2">
        {sections.map((section, index) => (
          <button type="button" key={index} aria-controls={id + index}
            aria-current={current === index ? 'location' : undefined}
            className={'flex min-h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2 text-left text-xs hover:bg-[var(--dcc-hover)] aria-[current=location]:bg-[var(--dcc-active)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--dcc-text)] [@media(pointer:coarse)]:min-h-11 ' +
              (section.depth > titleDepth ? 'sm:pl-5' : 'font-medium text-[var(--dcc-text)]')}
            onClick={() => {
              const target = targets.current[index];
              if (!target) return;
              setCurrent(index);
              target.focus({ preventScroll: true });
              target.scrollIntoView({ block: 'start', inline: 'nearest' });
            }}>
            <span className="min-w-0 flex-1 truncate"><CardLabel text={labelsBySection[index] || section.label || ''} /></span>
            {section.items > 0 && <span className="shrink-0 tabular-nums text-[var(--dcc-muted)]">{section.items}</span>}
          </button>
        ))}
      </nav>
      <div className="dcc-scroll-thin max-h-[min(48vh,440px)] min-w-0 space-y-4 overflow-y-auto pr-2"
        onScroll={(event) => {
          const container = event.currentTarget;
          if (container.scrollTop + container.clientHeight >= container.scrollHeight - 1) {
            setCurrent(sections.length - 1);
            return;
          }
          const top = container.getBoundingClientRect().top;
          const first = targets.current.findIndex(section => section && section.getBoundingClientRect().bottom > top);
          if (first >= 0) setCurrent(first);
        }}>
        {sections.map((section, index) => {
          const Heading = section.title
            ? headingTag(section.depth, titleDepth)
            : 'h4';
          return (
            <section key={index} id={id + index} tabIndex={-1} ref={node => { targets.current[index] = node; }}
              className="min-w-0 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--dcc-text)]">
              <Heading className="mb-2 flex items-baseline gap-2 text-sm font-semibold text-[var(--dcc-text)]">
                <CardLabel text={labelsBySection[index] || section.label || ''} />
                {version && (!section.title || section.depth <= titleDepth) && <bdi className="shrink-0 text-xs font-normal tabular-nums text-[var(--dcc-muted)]">v{version}</bdi>}
              </Heading>
              {section.text.trim() && <ReleaseNotesMarkdown text={section.text} labels={labels} titleDepth={titleDepth} />}
            </section>
          );
        })}
      </div>
    </div>
  );
}
