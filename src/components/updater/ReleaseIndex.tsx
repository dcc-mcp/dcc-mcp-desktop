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
  let start = 0;
  let title = '';
  let items = 0;
  let depth = 0;
  function flush(end: number) {
    const text = lines.slice(start, end).join('\n').trim();
    if (text || title) sections.push({ title, text, items, depth });
    items = 0;
  }
  for (const [index, line] of lines.entries()) {
    const marker = /^ {0,3}(\x60{3,}|~{3,})(.*)/.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    if (/^\[[^\]]+\]:/.test(line)) return [];
    const heading = /^ {0,3}(#{2,4})[ \t]+(.+)$/.exec(line);
    if (heading) {
      if (sections.length >= 32 || heading[2].length > 120) return [];
      flush(index);
      title = heading[2].trim();
      start = index + 1;
      depth = heading[1].length;
    } else if (/^(?:[-*+]|\d+[.)])[ \t]+/.test(line)) items++;
  }
  flush(lines.length);
  return sections;
}

const categories: Record<string, string> = {
  features: 'features', 'new features': 'features', 'bug fixes': 'fixes', fixes: 'fixes',
  'performance improvements': 'performance', improvements: 'improvements',
};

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
  const depth = Math.min(...sections.filter(section => section.title).map(section => section.depth));
  const titles = sections.map(({ title }) => {
    if (!title) return t('desktopUpdate.overview');
    const key = title.toLowerCase();
    return Object.hasOwn(categories, key) ? t('desktopUpdate.' + categories[key]) : title;
  });
  return (
    <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(140px,23%)_minmax(0,1fr)] sm:gap-5">
      <nav aria-label={t('desktopUpdate.releaseSections')}
        className="dcc-scroll-thin flex max-h-[min(48vh,440px)] gap-1 overflow-x-auto border-b border-[var(--dcc-divider)] pb-2 sm:flex-col sm:overflow-y-auto sm:border-b-0 sm:border-r sm:pr-2">
        {sections.map((section, index) => (
          <button type="button" key={index} aria-controls={id + index}
            aria-current={current === index ? 'location' : undefined}
            className={'flex min-h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2 text-left text-xs hover:bg-[var(--dcc-hover)] aria-[current=location]:bg-[var(--dcc-active)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--dcc-focus-border)] [@media(pointer:coarse)]:min-h-11 ' +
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
          const top = event.currentTarget.getBoundingClientRect().top;
          const first = targets.current.findIndex(section => section && section.getBoundingClientRect().bottom > top);
          if (first >= 0) setCurrent(first);
        }}>
        {sections.map((section, index) => (
          <section key={index} id={id + index} tabIndex={-1} ref={node => { targets.current[index] = node; }}
            className="min-w-0 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--dcc-focus-border)]">
            <h4 className="mb-2 flex items-baseline gap-2 text-sm font-semibold text-[var(--dcc-text)]">
              <CardLabel text={titles[index]} />
              {version && section.depth <= depth && <bdi className="shrink-0 text-xs font-normal tabular-nums text-[var(--dcc-muted)]">v{version}</bdi>}
            </h4>
            {section.text && <ReleaseNotesMarkdown text={section.text} labels={labels} />}
          </section>
        ))}
      </div>
    </div>
  );
}
