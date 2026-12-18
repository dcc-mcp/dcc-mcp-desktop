import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { ArrowRightLeft, Cable, X } from 'lucide-react';
import { version } from '../package.json';
import { getAvailableLocales, setAppLocale } from './i18n';
import { quitApp } from './api/tauriCommands';
import type { BuddyInstance, LiveDccEndpoint } from './types/workbench';
import ConnectionForm from './components/teaching/ConnectionForm';
import WeComPractice from './components/teaching/WeComPractice';
import { secondary } from './components/teaching/GuideHeading';
import './styles/tokens.css';

function LocalConnection({ onClose }: { onClose: () => void }) {
  const [instances, setInstances] = useState<BuddyInstance[]>([]);
  const [active, bind] = useState<string | null>(null);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      const endpoints = await invoke<LiveDccEndpoint[]>('guide_instances');
      if (request !== generation.current) return;
      setInstances(endpoints.map((e) => ({
        id: e.id, name: e.name, dccApp: e.dcc_app, version: e.version, scene: '',
        protocol: e.protocol, port: String(e.port), pid: e.pid, hostPid: e.host_pid,
        launchId: e.launch_id, online: true, nodes: [], loadedSkills: [],
      })));
      if (endpoints.length === 1) bind((id) => id ?? endpoints[0].id);
    } catch {
      if (request === generation.current) setInstances([]);
    }
  }, []);
  useEffect(() => {
    const timer = window.setInterval(refresh, 3000);
    return () => { window.clearInterval(timer); generation.current++; };
  }, [refresh]);
  return <ConnectionForm instances={instances} windows={[]} activeId={active} bind={bind}
    refreshInstances={refresh} onClose={onClose} />;
}

function GuidePreview() {
  const { t, i18n } = useTranslation();
  const [mode, setMode] = useState<'connection' | 'practice' | null>(null);
  useEffect(() => { void invoke('complete_startup'); }, []);
  const close = () => setMode(null);
  return <main className="flex h-full flex-col overflow-y-auto bg-[var(--dcc-canvas)] text-[var(--dcc-text)]">
    <header className="flex shrink-0 items-center gap-3 border-b border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] px-5 py-3">
      <strong className="min-w-0 flex-1 truncate">DCC Buddy <span className="text-xs font-normal text-[var(--dcc-secondary)]">v{version} · {t('desktopGuide.previewLabel')}</span></strong>
      <select aria-label={t('desktopGuide.language')} className="rounded-lg border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-2 py-1 text-sm"
        value={i18n.language} onChange={(e) => void setAppLocale(e.target.value)}>
        {getAvailableLocales().map((item) => <option key={item.code} value={item.code}>{item.nativeName}</option>)}
      </select>
      <button type="button" className={secondary} onClick={() => void quitApp()} aria-label={t('desktopGuide.exit')}>
        <X size={16} />{t('desktopGuide.exit')}
      </button>
    </header>
    <div className="m-auto w-full max-w-[560px] space-y-5 p-6">
      <h1 className="text-[28px] font-semibold leading-9">{t('desktopGuide.entry')}</h1>
      {!mode && <p className="text-sm leading-6 text-[var(--dcc-secondary)]">{t('desktopGuide.intro')}</p>}
      {mode ? (
        <section className="space-y-4 rounded-xl border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-5">
          {mode === 'practice' ? <WeComPractice onClose={close} /> : <>
            <LocalConnection onClose={close} />
            <button className={secondary} type="button" onClick={close}>{t('desktopGuide.close')}</button>
          </>}
        </section>
      ) : (
        <div className="grid gap-3">
          {(['practice', 'connection'] as const).map((id) => {
            const Icon = id === 'practice' ? ArrowRightLeft : Cable;
            return <button key={id} type="button" onClick={() => setMode(id)}
              className="flex min-h-16 w-full items-center gap-3 rounded-xl border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-4 text-left hover:bg-[var(--dcc-hover)]">
              <Icon size={20} className="shrink-0 text-[var(--dcc-secondary)]" />
              <span className="min-w-0 flex-1 py-3 text-base font-medium">
                {t('desktopGuide.' + (id === 'practice' ? 'practice.entry' : 'connection'))}
                {id === 'practice' && <span className="mt-1 block text-sm font-normal leading-5 text-[var(--dcc-secondary)]">
                  {t('desktopGuide.practice.notice')}
                </span>}
              </span>
            </button>;
          })}
        </div>
      )}
    </div>
  </main>;
}

createRoot(document.getElementById('root')!).render(<GuidePreview />);
