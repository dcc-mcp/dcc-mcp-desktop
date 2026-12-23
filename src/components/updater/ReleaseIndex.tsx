import { useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CardLabel, ReleaseNotesMarkdown } from './ReleaseNotesMarkdown';
import { boundedNote } from './selectReleaseNotes';

interface Section {
  title: string;
  text: string;
  items: number;
  depth: number;
}

// Only index bounded, top-level headings. Preserve ambiguous documents as a
// single Markdown tree, including fenced examples and link definitions.
export function releaseSections(notes: string): Section[] {
  const lines = boundedNote(notes)?.text.split('\n') ?? [];
  const sections: Section[] = [];
  let fence = '';
  let inListItem = false;
  let start = 0;
  let title = '';
  let items = 0;
  let depth = 0;
  function flush(end: number) {
    const sectionLines = lines.slice(start, end);
    // Preserve the blank lines that separated this section from the next one so
    // indented code and lists keep their exact Markdown block boundaries.
    let trailing = 0;
    while (sectionLines.length > 1 + trailing && !sectionLines[sectionLines.length - 1 - trailing].trim()) trailing++;
    const text = sectionLines.join('\n');
    if (text.trim() || title) sections.push({ title, text: (text ? '\n' + text : '') + '\n'.repeat(trailing), items, depth });
    items = 0;
    inListItem = false;
  }
  for (const [index, line] of lines.entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    if (/^\s{0,3}\[[^\]]+\]:/.test(line) || /^\s{0,3}\[\^[^^\]]+\]:/.test(line)) return [];
    // Count root list items (including indented root lists); nested items under
    // a list item and indented headings inside a list stay with their parent.
    if (/^(?: {0,3}| {4,})(?:[-*+]|\d+[.)])[ \t]+/.test(line) && !(inListItem && /^ {2,}/.test(line))) items++;
    if (!line.trim()) { /* blank line keeps list context */ }
    else if (/^(?: {2,}|\t)/.test(line)) { /* indented continuation */ }
    else if (/^(?:[-*+]|\d+[.)])[ \t]+/.test(line)) inListItem = true;
    else inListItem = false;
    const heading = /^ {0,3}(#{2,4})[ \t]+(.+)$/.exec(line);
    if (heading && !(inListItem && /^ {2,}/.test(line))) {
      if (sections.length >= 32 || heading[2].length > 120) return [];
      flush(index);
      title = heading[2].trim();
      start = index + 1;
      depth = heading[1].length;
      inListItem = false;
    }
  }
  flush(lines.length);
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
  const depth = Math.min(...sections.map(section => section.depth));
  const titles = sections.map(({ title }) => {
    if (!title) return t('desktopUpdate.overview');
    const key = title.toLowerCase();
    return Object.hasOwn(categories, key) ? t('desktopUpdate.' + categories[key]) : title;
  });
  return (
    <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(140px,23%)_minmax(0,1fr)] sm:gap-5">
      <nav aria-label={t('desktopUpdate.releaseSections')}
        className="dcc-scroll-thin-responsive flex max-h-[min(48vh,440px)] gap-1 overflow-x-auto border-b border-[var(--dcc-divider)] pb-2 sm:flex-col sm:overflow-x-hidden sm:overflow-y-auto sm:border-b-0 sm:border-r sm:pr-2">
        {sections.map((section, index) => (
          <button type="button" key={index} aria-controls={id + index}
            aria-current={current === index ? 'location' : undefined}
            className={'flex min-h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2 text-left text-xs hover:bg-[var(--dcc-hover)] aria-[current=location]:bg-[var(--dcc-active)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--dcc-text)] [@media(pointer:coarse)]:min-h-11 ' +
              (section.depth > depth ? 'sm:pl-5' : 'font-medium text-[var(--dcc-text)]')}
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
          const Heading = headingTag(section.depth, depth);
          return (
            <section key={index} id={id + index} tabIndex={-1} ref={node => { targets.current[index] = node; }}
              className="min-w-0 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--dcc-text)]">
              <Heading className="mb-2 flex items-baseline gap-2 text-sm font-semibold text-[var(--dcc-text)]">
                <CardLabel text={titles[index]} />
                {version && section.depth <= depth && <bdi className="shrink-0 text-xs font-normal tabular-nums text-[var(--dcc-muted)]">v{version}</bdi>}
              </Heading>
              {section.text.trim() && <ReleaseNotesMarkdown text={section.text} labels={labels} />}
            </section>
          );
        })}
      </div>
    </div>
  );
}
