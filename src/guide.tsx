import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { ArrowRightLeft, Cable, MessagesSquare, X } from 'lucide-react';
import GuideCoach from './components/teaching/GuideCoach';
import { GuideMarker } from './components/teaching/GuideMarker';
import LiveConnection from './components/teaching/LiveConnection';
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
  const [mode, setMode] = useState<'connection' | 'practice' | 'live' | null>(
    query.get('live') === '1' ? 'live' : null);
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
          {mode === 'live' ? <LiveConnection onClose={close} /> : mode === 'practice' ? <WeComPractice onClose={close} /> : <>
            <LocalConnection onClose={close} />
            <button className={secondary} type="button" onClick={close}>{t('desktopGuide.close')}</button>
          </>}
        </section>
      ) : (
        <div className="grid gap-3">
          <button type="button" onClick={() => setMode('live')}
            className="flex min-h-16 w-full items-center gap-3 rounded-xl border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-4 text-left hover:bg-[var(--dcc-hover)]">
            <MessagesSquare size={20} className="shrink-0 text-[var(--dcc-link)]" />
            <span className="min-w-0 flex-1 py-3 text-base font-medium">
              {t('desktopGuide.live.entry')}
              <span className="mt-1 block text-sm font-normal leading-5 text-[var(--dcc-secondary)]">
                {t('desktopGuide.live.summary')}
              </span>
            </span>
          </button>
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

// Only reachable in a separate debug preview. This host contains no accounts,
// remote input, DCC bindings or connections. Its two anchors are layout fixtures.
function CoachFixture() {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void invoke('complete_startup');
    void invoke('live_guide', { command: { op: 'fixture' } }).catch(() => setFailed(true));
  }, []);
  return <main className="relative h-screen w-full bg-[var(--dcc-canvas)] text-[var(--dcc-text)]">
    <header className="flex items-center justify-between border-b border-[var(--dcc-divider)] p-5">
      <strong>DCC Buddy · 小 C 跟随测试</strong>
      <button className={secondary} onClick={() => void quitApp()}>关闭测试</button>
    </header>
    <p role="status" className="p-5 text-sm text-[var(--dcc-secondary)]">
      {failed ? '测试未接管窗口，已停止。' : '独立测试宿主 · 模拟位置 · 不连接企业微信'}
    </p>
    {['工作台', '智能机器人'].map((name, index) =>
      <div key={name} className="absolute flex h-12 w-32 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-lg border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)]"
        style={{ left: index ? '80%' : '20%', top: '50%' }}>{name}</div>)}
  </main>;
}

const query = new URLSearchParams(globalThis.location?.search ?? '');
if (query.get('companion') === '1') {
  for (const node of [document.documentElement, document.body, document.getElementById('root')]) {
    if (node?.style) node.style.background = 'transparent';
  }
}
createRoot(document.getElementById('root')!).render(query.get('fixture') === '1' ? <CoachFixture /> : query.get('companion') === '1'
  ? <><GuideCoach language={query.get('lang') ?? 'en-US'} /><GuideMarker language={query.get('lang') ?? 'en-US'} /></>
  : <GuidePreview />);
