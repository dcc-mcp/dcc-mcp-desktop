import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, CircleCheck, RefreshCw, X } from 'lucide-react';
import {
  evaluateDccOnboarding,
  scanDccInstallations,
  type DccObservation,
  type OnboardingDecision,
} from '../../api/tauriCommands';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { DetectedDcc } from '../../types/dcc';
import { DccBrandLogo } from '../DccBrandLogo';
import { onboardingChoices, resolveChoice, type Choice } from './onboardingTargets';

const steps = [
  ['detect', '检测软件'], ['select', '选择目标'], ['connect', '连接实例'], ['verify', '验证连接'],
] as const;
const control = 'inline-flex min-h-11 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3 text-sm focus-visible:outline-2 disabled:opacity-50';
const secondary = control + ' text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]';
const primary = control + ' bg-[var(--dcc-text)] font-medium text-[var(--dcc-canvas)] hover:opacity-90';

export default function DccOnboarding({ onClose }: { onClose: () => void }) {
  useOverlayOcclusion(true);
  const dialog = useRef<HTMLDialogElement>(null);
  const instances = useWorkbenchStore((s) => s.instances);
  const windows = useWorkbenchStore((s) => s.runningDccWindows);
  const bind = useWorkbenchStore((s) => s.setActiveBoundDccId);
  const openSetup = useWorkbenchStore((s) => s.openDccSetupDrawer);
  const [installed, setInstalled] = useState<DetectedDcc[]>([]);
  const [scanFailed, setScanFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [scanning, setScanning] = useState(true);
  const choices = useMemo(() => onboardingChoices(installed, windows, instances), [installed, windows, instances]);
  const [chosen, setChosen] = useState<Choice | null>(() => {
    const bound = useWorkbenchStore.getState().activeBoundDccId;
    return choices.find((choice) => choice.target?.id === bound) ?? null;
  });
  const current = resolveChoice(choices, chosen);
  const [result, setResult] = useState<{ snapshot: DccObservation; decision: OnboardingDecision } | null>(null);
  const [error, setError] = useState('');
  const [verifying, setVerifying] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

  useEffect(() => {
    let active = true;
    setScanning(true);
    setScanFailed(false);
    void scanDccInstallations().then(
      (items) => { if (active) setInstalled(items); },
      () => { if (active) { setInstalled([]); setScanFailed(true); } },
    ).finally(() => { if (active) setScanning(false); });
    void useWorkbenchStore.getState().refreshLiveDccs();
    return () => { active = false; };
  }, [refresh]);

  useEffect(() => {
    if (current?.target && current.key !== chosen?.key) {
      setChosen(current);
      bind(current.target.id);
    }
  }, [current, chosen, bind]);

  // Scene changes and unrelated hosts must not invalidate a successful handshake.
  const detected = choices.length > 0;
  const selected = Boolean(current || chosen?.target);
  const { id, dccApp, port, pid, hostPid, launchId } = current?.target ?? {};
  const snapshot = useMemo<DccObservation>(() => ({
    detected, selected,
    target: id ? { id, dccApp, port, pid, hostPid, launchId } : null,
  }), [detected, selected, id, dccApp, port, pid, hostPid, launchId]);
  const decision = result?.snapshot === snapshot ? result.decision : null;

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
        setError('未收到目标实例的有效回复。请检查适配器，重新检测后再试。');
      }
    } catch (cause) {
      if (generation !== request.current) return;
      setResult(null);
      setError(String(cause).includes('local_profile_required')
        ? '此引导只验证本机实例。请先在网关中心切换到本地配置。'
        : '暂时无法读取连接状态，请检查本地网关后重新检测。');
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
  const step = complete ? steps.length : steps.findIndex(([id]) => id === decision?.step_id);
  const app = current?.app ?? chosen?.app;
  const lost = chosen?.target && !current;
  const waiting = !choices.length && scanning;

  return (
    <dialog onDoubleClick={(event) => event.stopPropagation()} ref={dialog} aria-labelledby="dcc-onboarding-title" onCancel={onClose}
      onKeyDown={(event) => event.stopPropagation()}
      className="m-auto max-h-[90vh] w-[480px] max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl border border-[var(--dcc-divider)] bg-[var(--dcc-popover)] p-0 text-sm leading-relaxed text-[var(--dcc-text)] shadow-xl backdrop:bg-black/40">
      <div className="flex flex-col gap-4 p-4 sm:p-6">
        <header className="flex items-center justify-between gap-3">
          <h2 id="dcc-onboarding-title" className="min-w-0 truncate text-xl font-semibold">连接创作软件</h2>
          <button type="button" aria-label="关闭新手引导" className={secondary} onClick={onClose}><X size={18} /></button>
        </header>
        <ol className="grid grid-cols-4 gap-2 text-xs" aria-label="连接进度">
          {steps.map(([id, label], index) => (
            <li key={id} aria-current={step === index ? 'step' : undefined}
              className={index <= step ? 'text-[var(--dcc-text)]' : 'text-[var(--dcc-muted)]'}>
              <div className={'mb-2 h-1 rounded-full ' + (index < step ? 'bg-[var(--dcc-connected)]'
                : index === step ? 'bg-[var(--dcc-text)]' : 'bg-[var(--dcc-divider)]')} />
              <span className="flex items-center gap-1">
                {index < step && <Check aria-label="已完成" size={12} />}
                <span className="min-w-0 truncate">{label}</span>
              </span>
            </li>
          ))}
        </ol>
        <div role="status" aria-live="polite">
          {complete ? (
            <p className="flex items-center gap-2 font-medium">
              <CircleCheck className="shrink-0 text-[var(--dcc-connected)]" size={18} />
              连接验证通过，可以开始对话了。
            </p>
          ) : (
            <p>{waiting ? '正在检测本机软件…' : lost
              ? '原实例已断开。请重新连接，或在列表中选择其他实例。'
              : decision?.status === 'active' ? decision.instruction : !error && '正在读取连接状态…'}</p>
          )}
        </div>
        {choices.length > 0 && (
          <label className="flex min-w-0 items-center gap-2 rounded-lg border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-3">
            {app && <DccBrandLogo dccApp={app} size={20} />}
            <select aria-label="目标软件或实例" className="min-h-11 min-w-0 flex-1 truncate bg-[var(--dcc-card)] text-sm"
              value={current?.key ?? ''} onChange={(event) => select(event.target.value)}>
              <option value="" disabled>选择软件或实例</option>
              {choices.map((choice) => <option key={choice.key} value={choice.key}>{choice.label}</option>)}
            </select>
          </label>
        )}
        {scanFailed && <p role="alert">无法扫描本机安装目录，仍可选择已发现的实例。</p>}
        {error && <p role="alert" className="border-l-2 border-[var(--dcc-warning)] pl-3">{error}</p>}
        <footer className="flex flex-wrap items-center justify-end gap-2">
          <button type="button" className={secondary + ' mr-auto'} onClick={() => {
            onClose();
            window.dispatchEvent(new CustomEvent('dcc:toggle-teaching-flow'));
          }}>工作台导览</button>
          {!complete && (
            <button type="button" className={secondary} disabled={scanning || verifying}
              onClick={() => setRefresh((count) => count + 1)}>
              <RefreshCw size={14} />{scanning ? '检测中' : '重新检测'}
            </button>
          )}
          {app && !complete && (step === 2 || error || lost) && (
            <button type="button" className={step === 3 ? secondary : primary} onClick={() => {
              onClose();
              void openSetup(app);
            }}>连接设置</button>
          )}
          {step === 3 && current?.target && (
            <button type="button" className={primary} disabled={verifying} onClick={() => void evaluate(true)}>
              {verifying ? '验证中…' : '验证连接'}
            </button>
          )}
          {complete && <button type="button" className={primary} onClick={onClose}>完成</button>}
        </footer>
      </div>
    </dialog>
  );
}
