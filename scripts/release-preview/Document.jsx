import { renderToStaticMarkup } from 'react-dom/server';
import { ReleaseNotesMarkdown } from '../../src/components/updater/ReleaseNotesMarkdown';
import { selectReleaseNotes } from '../../src/components/updater/selectReleaseNotes';
import './document.css';

function LocalePanel({ version, manifest, catalog: { locale, name, copy } }) {
  const note = selectReleaseNotes(locale, manifest.notes_i18n, manifest.notes);
  const source = !note.text ? 'No notes' : !note.language ? 'Changelog fallback'
    : note.language === locale ? 'Authored' : note.language === 'en-US' ? 'English fallback' : `${note.language} fallback`;
  const origin = note.language ? `release-notes/${version}/${note.language}.md`
    : note.text ? `CHANGELOG.md · v${version}` : 'No authored note or matching changelog section.';
  return <details className="locale-panel" data-locale={locale} open>
    <summary>
      <span className="locale-name" lang={locale}>{name}</span>{' '}
      <code>{locale}</code>{' '}<span className="source">{source}</span>
    </summary>
    <div className="proof">
      <h3 lang={locale}>{copy.whatsNew.replace('{{version}}', version)}</h3>
      {note.text ? <div lang={note.language || ''}>
        <ReleaseNotesMarkdown text={note.text} labels={copy.markdown} />
      </div> : <p lang={locale}>{copy.emptyNotes}</p>}
      {note.truncated && <p className="shortened" lang={locale}>{copy.shortenedNotes}</p>}
    </div>
    <p className="origin"><span>Source</span> {origin}</p>
  </details>;
}

export function renderDocument({ version, manifest, catalogs, css }) {
  return '<!doctype html>\n' + renderToStaticMarkup(<html lang="en"><head>
    <meta charSet="utf-8" />
    <meta httpEquiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>{`DCC Buddy · Release preview · v${version}`}</title>
    <style>{css}</style>
  </head><body><main>
    <header>
      <p className="eyebrow">DCC Buddy Desktop · Maintainer preview</p>
      <h1>Release notes <span>v{version}</span></h1>
      <p>This is what readers see for each app language. Compare the wording and check where each note comes from.</p>
    </header>
    <section aria-labelledby="locales-title"><h2 id="locales-title">Language previews</h2>
      {catalogs.map((catalog) => <LocalePanel key={catalog.locale} catalog={catalog} version={version} manifest={manifest} />)}
    </section>
    <footer><h2>Release history</h2><p>The full release history lives on GitHub. This offline file shows only v{version}; it does not open history, publish notes or install an update.</p></footer>
  </main></body></html>);
}
