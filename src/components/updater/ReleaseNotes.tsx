import { useId, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopUpdateNotesI18n } from '../../services/desktopUpdater';
import { selectReleaseNotes } from './selectReleaseNotes';
import { ReleaseNotesMarkdown, ReleaseNotesSummary } from './ReleaseNotesMarkdown';

interface ReleaseNotesProps {
  version: string;
  notes: string | null;
  notesI18n?: DesktopUpdateNotesI18n | null;
  defaultExpanded?: boolean;
}

/** Key by release channel and target version at each call site. No fetch on language change. */
export function ReleaseNotes({ version, notes, notesI18n, defaultExpanded = false }: ReleaseNotesProps) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const id = useId();
  const selected = useMemo(
    () => selectReleaseNotes(i18n.language, notesI18n, notes),
    [i18n.language, notesI18n, notes],
  );
  return (
    <div className="min-w-0 text-[12px] leading-relaxed text-[var(--dcc-secondary)]">
      <div className="flex flex-wrap items-center gap-x-3">
        <h3>
          <button type="button" id={`${id}-label`} data-testid="release-notes-toggle"
            aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}
            className="inline-flex min-h-8 items-center gap-1 rounded font-semibold text-[var(--dcc-text)] hover:underline focus-visible:outline-offset-2">
            {t('desktopUpdate.whatsNew', { version })}
            {expanded ? <ChevronUp size={13} aria-hidden /> : <ChevronDown size={13} aria-hidden />}
          </button>
        </h3>
        {selected.fallback && (
          <span data-testid="release-notes-fallback" className="text-[11px] text-[var(--dcc-muted)]">
            {selected.language
              ? t('desktopUpdate.fallbackLanguage', { language: t(`desktopUpdate.languages.${selected.language}`) })
              : t('desktopUpdate.originalNotes')}
          </span>
        )}
      </div>
      <div id={id} role="region" aria-labelledby={`${id}-label`} tabIndex={0} hidden={!expanded}
        data-testid="release-notes-body" lang={selected.language}
        className="max-h-44 space-y-1.5 overflow-y-auto break-words pr-2 [overflow-wrap:anywhere]">
        {expanded && (selected.text ? <ReleaseNotesMarkdown text={selected.text} labels={{
          table: t('desktopUpdate.markdown.table'), complete: t('desktopUpdate.markdown.complete'),
          incomplete: t('desktopUpdate.markdown.incomplete'), simplified: t('desktopUpdate.markdown.simplified'),
        }} /> : <p>{t('desktopUpdate.emptyNotes')}</p>)}
      </div>
      {expanded && selected.truncated && <p className="text-[var(--dcc-muted)]">{t('desktopUpdate.shortenedNotes')}</p>}
      {!expanded && <p lang={selected.language} className="line-clamp-1 break-all text-[var(--dcc-secondary)]">
        {selected.text ? <ReleaseNotesSummary text={selected.text} /> : t('desktopUpdate.emptyNotes')}
      </p>}
    </div>
  );
}
