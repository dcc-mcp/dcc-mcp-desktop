import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import {
  evaluateDccOnboarding,
  scanDccInstallations,
  type DccObservation,
  type OnboardingDecision,
} from '../../api/tauriCommands';
import { GuideHeading, primary, secondary } from './GuideHeading';
import type { BuddyInstance, RunningDccWindow } from '../../types/workbench';
import type { DetectedDcc } from '../../types/dcc';
import { DccBrandLogo } from '../DccBrandLogo';
import { onboardingChoices, resolveChoice, type Choice } from './onboardingTargets';

const steps = ['detect', 'select', 'connect', 'verify'] as const;

export interface ConnectionActions {
  onLive?: () => void;
  onPractice?: () => void;
  onClose: () => void;
  onComplete?: () => void;
  onRelease?: () => void;
}

interface ConnectionProps extends ConnectionActions {
  instances: BuddyInstance[];
  windows: RunningDccWindow[];
  activeId: string | null;
  bind: (id: string) => void;
  refreshInstances: () => Promise<void>;
  openSetup?: (app: string) => Promise<void>;
}

export default function ConnectionForm({
  onClose, onComplete, onRelease, onPractice, onLive, instances, windows, activeId, bind, openSetup, refreshInstances,
}: ConnectionProps) {
  const { t } = useTranslation();
  const [installed, setInstalled] = useState<DetectedDcc[]>([]);
  const [scanFailed, setScanFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [scanning, setScanning] = useState(true);
  const choices = useMemo(() => onboardingChoices(installed, windows, instances, t), [installed, windows, instances, t]);
  const [chosen, setChosen] = useState<Choice | null>(() => {
    const bound = activeId;
    return choices.find((choice) => choice.target?.id === bound) ?? null;
  });
  const current = resolveChoice(choices, chosen);
  const lastBinding = useRef(activeId);
  useEffect(() => {
    const previous = lastBinding.current;
    lastBinding.current = activeId;
    if (previous === activeId || !activeId) return;
    if (!chosen) {
      const bound = choices.find((choice) => choice.target?.id === activeId);
      if (bound && !openSetup) setChosen(bound);
      return;
    }
    if (!chosen.target) return;
    if (choices.some((choice) => choice.key === chosen.key)) {
      setChosen(choices.find((choice) => choice.target?.id === activeId) ?? null);
    }
  }, [activeId, chosen, choices, openSetup]);
  const [result, setResult] = useState<{ snapshot: DccObservation; decision: OnboardingDecision } | null>(null);
  const [error, setError] = useState('');
  const [verifying, setVerifying] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    let active = true;
    setScanning(true);
    setScanFailed(false);
    void scanDccInstallations().then(
      (items) => { if (active) setInstalled(items); },
      () => { if (active) { setInstalled([]); setScanFailed(true); } },
    ).finally(() => { if (active) setScanning(false); });
    void refreshInstances().catch(() => { if (active) setError('gatewayError'); });
    return () => { active = false; };
  }, [refresh, refreshInstances]);

  const wasLost = useRef(false);
  useEffect(() => {
    if (!current?.target) {
      wasLost.current = Boolean(chosen?.target);
      return;
    }
    if (current.key !== chosen?.key || wasLost.current) {
      setChosen(current);
      bind(current.target.id);
    }
    wasLost.current = false;
  }, [current, chosen, bind]);

  // Scene changes and unrelated hosts must not invalidate a successful handshake.
  const detected = choices.length > 0;
  const selected = Boolean(current || chosen?.target);
  const { id, dccApp, port, pid, hostPid, launchId } = current?.target ?? {};
  const snapshot = useMemo<DccObservation>(() => ({
    detected, selected,
    target: id ? { id, dccApp, port, pid, hostPid, launchId } : null,
  }), [detected, selected, id, dccApp, port, pid, hostPid, launchId, activeId]);
  const decision = result?.snapshot === snapshot && (!id || id === activeId)
    ? result.decision : null;

  const evaluate = useCallback(async (verify: boolean) => {
    const generation = ++request.current;
    setVerifying(verify);
    setError('');
    if (!verify) setResult(null);
    try {
      const next = await evaluateDccOnboarding(snapshot, verify);
      if (generation !== request.current) return;
      setResult({ snapshot, decision: next });
      if (verify && next.status === 'active') {
        setError('noReply');
      }
    } catch (cause) {
      if (generation !== request.current) return;
      setResult(null);
      setError(String(cause).includes('local_profile_required')
        ? 'localOnly'
        : 'gatewayError');
    } finally {
      if (generation === request.current) setVerifying(false);
    }
  }, [snapshot]);

  useEffect(() => {
    void evaluate(false);
    return () => { request.current++; };
  }, [evaluate, refresh]);

  function select(key: string) {
    const choice = choices.find((item) => item.key === key) ?? null;
    setChosen(choice);
    if (choice?.target) bind(choice.target.id);
  }

  const complete = decision?.status === 'completed';
  const step = complete ? steps.length : steps.findIndex((id) => id === decision?.step_id);
  const app = current?.app ?? chosen?.app;
  const lost = chosen?.target && !current;
  const waiting = !choices.length && scanning;

  const heading = t('desktopGuide.' + (complete ? 'verified' : lost ? 'reconnect' : steps[step] ?? 'connection'));
  const label = complete ? t('desktopGuide.completed') : step >= 0
    ? t('desktopGuide.step', { current: step + 1, total: steps.length }) : t('desktopGuide.entry');

  return (
    <div className="flex flex-col gap-3">
      <GuideHeading label={label} title={heading} />
      <p role="status" className="text-[var(--dcc-secondary)]">
        {complete ? t('desktopGuide.success') :
          waiting ? t('desktopGuide.scanning') : lost
            ? t('desktopGuide.lost')
            : decision?.status === 'active' ? t('desktopGuide.' + decision.step_id + 'Hint', { defaultValue: decision.instruction }) : !error && t('desktopGuide.loading')}
      </p>
      {choices.length > 0 && (
        <label className="flex min-w-0 items-center gap-2 rounded-lg border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-2">
          {app && <DccBrandLogo dccApp={app} size={18} />}
          <select aria-label={t('desktopGuide.target')} className="min-h-9 min-w-0 flex-1 truncate bg-[var(--dcc-canvas)] text-[13px] [@media(pointer:coarse)]:min-h-11"
            value={current?.key ?? ''} onChange={(event) => select(event.target.value)}>
            <option value="" disabled>{t('desktopGuide.choose')}</option>
            {choices.map((choice) => <option key={choice.key} value={choice.key}>{choice.label}</option>)}
          </select>
        </label>
      )}
      {!openSetup && !current?.target && !scanning && <p className="text-xs leading-5 text-[var(--dcc-secondary)]">{t('desktopGuide.fixtureHint')}</p>}
      {scanFailed && <p role="alert">{t('desktopGuide.scanError')}</p>}
      {error && <p role="alert" className="border-l-2 border-[var(--dcc-warning)] pl-3">{t('desktopGuide.' + error)}</p>}
      {onLive && <button type="button" className={secondary + ' self-start font-medium'} onClick={onLive}>
        {t('desktopGuide.live.entry')}
      </button>}
      {onPractice && (
        <button type="button" className={secondary + ' self-start'} onClick={onPractice}>
          {t('desktopGuide.practice.entry')}
        </button>
      )}
      {onRelease && (
        <button type="button" className="self-start whitespace-nowrap text-xs text-[var(--dcc-secondary)] hover:underline"
          onClick={onRelease}>{t('desktopGuide.preview')}</button>
      )}
      <footer className="flex flex-wrap items-center justify-end gap-1">
        {openSetup && <button type="button" className={secondary + ' mr-auto'} onClick={() => {
          onClose();
          window.dispatchEvent(new CustomEvent('dcc:toggle-teaching-flow'));
        }}>{t('desktopGuide.tour')}</button>}
        {!complete && (
          <button type="button" className={secondary} disabled={scanning || verifying}
            aria-label={t('desktopGuide.rescan')} title={t('desktopGuide.rescan')} onClick={() => setRefresh((count) => count + 1)}>
            <RefreshCw size={14} />
            {(step !== 3 || !error) && t(scanning ? 'desktopGuide.scanBusy' : 'desktopGuide.rescan')}
          </button>
        )}
        {openSetup && app && !complete && (step === 2 || error || lost) && (
          <button type="button" className={step === 3 ? secondary : primary} onClick={() => {
            onClose();
            void openSetup(app);
          }}>{t('desktopGuide.setup')}</button>
        )}
        {step === 3 && current?.target && (
          <button type="button" className={primary} disabled={verifying} onClick={() => void evaluate(true)}>
            {t(verifying ? 'desktopGuide.checking' : 'desktopGuide.verify')}
          </button>
        )}
        {complete && <button type="button" className={primary} onClick={onComplete ?? onClose}>{t('desktopGuide.done')}</button>}
      </footer>
    </div>
  );
}
