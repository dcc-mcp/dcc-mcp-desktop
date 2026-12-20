import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { ReleaseNotesMarkdown } from './updater/ReleaseNotesMarkdown';
import { boundedNote } from './updater/selectReleaseNotes';

/** Read-only card content never dispatches chat actions or fetches linked images. */
export const CardMarkdown = memo(function CardMarkdown({ text }: { text?: string | null }) {
  const { t } = useTranslation();
  const note = boundedNote(text);
  if (!note) return null;
  return (
    <>
      <ReleaseNotesMarkdown text={note.text} labels={{
        table: t('desktopUpdate.markdown.table'),
        complete: t('desktopUpdate.markdown.complete'),
        incomplete: t('desktopUpdate.markdown.incomplete'),
        simplified: t('desktopUpdate.markdown.simplified'),
      }} />
      {note.truncated && <p className="mt-1 text-xs text-[var(--dcc-muted)]">{t('cards.shortened')}</p>}
    </>
  );
});
