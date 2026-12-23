import { useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import remarkGfm from 'remark-gfm';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { CardLabel, ReleaseNotesMarkdown, requiresPlainText } from './ReleaseNotesMarkdown';
import { boundedNote } from './selectReleaseNotes';

interface Section {
  title: string;
  key: string;
  text: string;
  items: number;
  depth: number;
}

// Split on document-level headings from the same parser as the renderer, so
// indented code, definitions, nested headings and root lists keep their authored
// meaning. Ambiguous documents stay as one Markdown tree.
const parser = unified().use(remarkParse).use(remarkGfm);

type MdastNode = { type: string; value?: string; alt?: string | null; depth?: number; children?: MdastNode[] };
type PositionedNode = MdastNode & { position?: { start: { offset?: number }; end: { offset?: number } } };

// Serialize inline mdast back to display-only Markdown: preserve image alt text,
// emphasis, inline code and escaped literals so CardLabel never misparses them.
// Plain text (for category lookup) shares the same traversal without markers.
const escapedLiteral = /[\\`*_{}[\]()#+\-.!|<>~]/g;

function headingText(node: MdastNode, plain: boolean): string {
  switch (node.type) {
    case 'text': {
      const value = String(node.value ?? '');
      return plain ? value : value.replace(escapedLiteral, '\\$&');
    }
    case 'inlineCode': {
      const value = String(node.value ?? '');
      return plain ? value : '`' + value.replace(/`/g, '\\$&') + '`';
    }
    case 'image':
    case 'imageReference':
      return String(node.value ?? node.alt ?? '');
    case 'break':
      return ' ';
    case 'strong': {
      const children = (node.children ?? []).map(child => headingText(child, plain)).join('');
      return plain ? children : '**' + children + '**';
    }
    case 'emphasis': {
      const children = (node.children ?? []).map(child => headingText(child, plain)).join('');
      return plain ? children : '*' + children + '*';
    }
    case 'delete': {
      const children = (node.children ?? []).map(child => headingText(child, plain)).join('');
      return plain ? children : '~~' + children + '~~';
    }
    default:
      return 'children' in node ? node.children.map(child => headingText(child, plain)).join('') : '';
  }
}

export function releaseSections(notes: string): Section[] {
  const text = boundedNote(notes)?.text;
  if (!text || requiresPlainText(text)) return [];
  let root: { children: PositionedNode[] };
  try {
    root = parser.parse(text);
  } catch {
    return [];
  }
  const children = root.children;
  if (children.length > 400 || children.some((child) => child.position?.start.offset == null || child.position?.end.offset == null)) return [];
  const headings: Array<{ title: string; key: string; depth: number; child: number; offset: number }> = [];
  let preamble = '';
  const hasDefinition = (node: PositionedNode): boolean => {
    if (node.type === 'definition' || node.type === 'footnoteDefinition') return true;
    return node.children?.some(hasDefinition) ?? false;
  };
  for (const [index, child] of children.entries()) {
    // Definitions can resolve across sections anywhere in the tree; split only
    // documents that keep all definitions local to a single section.
    if (hasDefinition(child)) return [];
    if (child.type !== 'heading' || !child.depth || child.depth < 2 || child.depth > 4) continue;
    const title = headingText(child, false).trim();
    const key = headingText(child, true).trim().replace(/\s+/g, ' ');
    if (!title || title.length > 120) return [];
    const offset = child.position!.start.offset!;
    if (!headings.length && offset > 0) {
      preamble = text.slice(0, child.position!.start.offset);
    }
    headings.push({ title, key, depth: child.depth, child: index, offset });
  }
  if (headings.length < 2 || headings.length > 32) return [];
  const sections: Section[] = [];
  if (preamble.trim()) sections.push({ title: '', key: '', text: preamble, items: 0, depth: 0 });
  for (const [index, heading] of headings.entries()) {
    const endChild = index + 1 < headings.length ? headings[index + 1].child : children.length;
    const endOffset = index + 1 < headings.length
      ? headings[index + 1].offset
      : children[children.length - 1].position!.end.offset!;
    // Use the parsed heading span (ATX line or both Setext lines) so its
    // trailing underline never leaks into the section body, then skip the
    // newline that terminates the heading line.
    const headingEnd = children[heading.child].position!.end.offset!;
    const bodyStart = Math.min(headingEnd + (text[headingEnd] === '\n' ? 1 : 0), endOffset);
    // A root list may be indented; only its direct items are top-level entries.
    const items = children.slice(heading.child + 1, endChild).reduce(
      (count, child) => count + (child.type === 'list' ? child.children.length : 0), 0);
    sections.push({ title: heading.title, key: heading.key, depth: heading.depth, items, text: text.slice(bodyStart, endOffset) });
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
  const titles = sections.map(({ title, key }) => {
    if (!title) return t('desktopUpdate.overview');
    const category = categories[key.toLowerCase()];
    return category ? t('desktopUpdate.' + category) : title;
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
            <span className="min-w-0 flex-1 truncate"><CardLabel text={titles[index]} /></span>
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
                <CardLabel text={titles[index]} />
                {version && (!section.title || section.depth <= titleDepth) && <bdi className="shrink-0 text-xs font-normal tabular-nums text-[var(--dcc-muted)]">v{version}</bdi>}
              </Heading>
              {section.text.trim() && <ReleaseNotesMarkdown text={section.text} labels={labels} headingLevel={titleDepth} />}
            </section>
          );
        })}
      </div>
    </div>
  );
}
