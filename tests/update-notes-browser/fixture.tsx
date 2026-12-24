import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/styles/tokens.css';
import { getAvailableLocales, setAppLocale } from '../../src/i18n';
import { DesktopUpdateCard } from '../../src/windows/main/DesktopUpdateCard';
import { DesktopUpdateBanner } from '../../src/components/updater/DesktopUpdateBanner';
import { __setUpdaterInvokeForTests } from '../../src/services/desktopUpdater';
declare global {
  interface Window {
    __generatedUpdaterManifest?: {manifestText: string; sha256: string};
    __consumedManifestHash?: string;
  }
}

// This is the documented updater test transport, not Tauri identity emulation.
// Only a read can succeed. The fixture has no transport that installs or restarts.
const audit: { command: string; channel: unknown }[] = [];
const edition = new URLSearchParams(location.search).get('edition') || 'translated';
const literal = '<img src="https://notes-example.invalid/pixel.png" alt="example">';
const sample = (text: string) => `${text}\n\n- **Fixture** · ${literal}\n- [Sample link](https://notes-example.invalid/release) · ![Sample media](https://notes-example.invalid/cover.png)`;
const notes = {
  'en-US': sample('Review queued changes before updating.'),
  'zh-CN': sample('更新前可先查看已排队的更改。'),
  'ja-JP': sample('更新前にキュー内の変更を確認できます。'),
};
__setUpdaterInvokeForTests(async <T,>(command: string, args?: Record<string, unknown>) => {
  audit.push({ command, channel: args?.channel });
  if (command !== 'check_desktop_app_update') throw Error(`Unsupported fixture command: ${command}`);
  if (edition === 'maintained' || edition === 'gfm') {
    // A pure wire-format adapter, not an implementation of native version resolution or signature checking.
    const generated = window.__generatedUpdaterManifest;
    if (!generated) throw new Error('Missing prepared manifest bytes');
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(generated.manifestText)))].map(b=>b.toString(16).padStart(2,'0')).join('');
    if (hash !== generated.sha256) throw new Error('Emitted manifest bytes changed');
    window.__consumedManifestHash = hash;
    const parsed = JSON.parse(generated.manifestText);
    return {channel:'stable',available:true,currentVersion:edition==='maintained'?'0.1.2':'0.1.3',availableVersion:parsed.version,
      endpoint:'https://update-notes.invalid/fixture-manifest',noReleasePublished:false,pubDate:parsed.pub_date,
      notes:parsed.notes,notesI18n:parsed.notes_i18n} as T;
  }
  const response = {
    channel: 'stable', available: true, currentVersion: '0.1.3', availableVersion: '0.1.4',
    endpoint: 'https://update-notes.invalid/fixture-manifest', noReleasePublished: false,
    pubDate: '2026-11-18T10:00:00Z', notes: edition === 'empty' ? null : 'Legacy release summary.',
    notesI18n: edition === 'translated' ? notes : edition === 'english' ? { 'en-US': notes['en-US'] } : {},
  };
  return response as T;
});
Object.defineProperty(window, '__updateFixtureAudit', {get: () => audit.map(item => ({ ...item }))});

function Fixture() {
  const [open, setOpen] = useState(false);
  return <main className="mx-auto min-h-screen max-w-4xl space-y-4 bg-[var(--dcc-canvas)] p-6 text-[var(--dcc-text)]">
    <header className="flex flex-wrap items-center gap-4 text-sm" aria-label="Fixture controls">
      <strong>Updater UI fixture</strong>
      <label>Fixture language <select defaultValue={document.documentElement.lang} onChange={e => void setAppLocale(e.target.value)}>
        {getAvailableLocales().map(l => <option value={l.code} key={l.code}>{l.nativeName}</option>)}
      </select></label>
      <button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)}>{open ? 'Hide fixture settings' : 'Open fixture settings'}</button>
    </header>
    <DesktopUpdateBanner />
    {open && <DesktopUpdateCard />}
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
