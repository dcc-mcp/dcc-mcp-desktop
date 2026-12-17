import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  evaluateDccOnboarding,
  scanDccInstallations,
  type DccObservation,
  type OnboardingDecision,
} from '../../api/tauriCommands';
import { GuideHeading, primary, secondary } from './GuideHeading';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { DetectedDcc } from '../../types/dcc';
import { DccBrandLogo } from '../DccBrandLogo';
import { onboardingChoices, resolveChoice, type Choice } from './onboardingTargets';

const steps = [
  ['detect', '检测软件'], ['select', '选择目标'], ['connect', '连接实例'], ['verify', '验证连接'],
] as const;

interface ConnectionActions {
  onClose: () => void;
  onComplete?: () => void;
  onRelease?: () => void;
}

export default function DccOnboarding({ onClose, onComplete, onRelease }: ConnectionActions) {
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

  const heading = complete ? '连接验证通过' : lost ? '重新连接实例' : steps[step]?.[1] ?? '连接创作软件';
  const label = complete ? '已完成' : step >= 0 ? `第 ${step + 1} / ${steps.length} 步` : '新手引导';

  return (
    <div className="flex flex-col gap-3">
      <GuideHeading label={label} title={heading} />
      <p role="status" className="text-[var(--dcc-secondary)]">
        {complete ? '已收到目标实例的回复。现在可以在对话中引用它了。' :
          waiting ? '正在检测本机软件…' : lost
            ? '原实例已断开。请重新连接，或在列表中选择其他实例。'
            : decision?.status === 'active' ? decision.instruction : !error && '正在读取连接状态…'}
      </p>
      {choices.length > 0 && (
        <label className="flex min-w-0 items-center gap-2 rounded-lg border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-2">
          {app && <DccBrandLogo dccApp={app} size={18} />}
          <select aria-label="目标软件或实例" className="min-h-9 min-w-0 flex-1 truncate bg-[var(--dcc-canvas)] text-[13px] [@media(pointer:coarse)]:min-h-11"
            value={current?.key ?? ''} onChange={(event) => select(event.target.value)}>
            <option value="" disabled>选择软件或实例</option>
            {choices.map((choice) => <option key={choice.key} value={choice.key}>{choice.label}</option>)}
          </select>
        </label>
      )}
      {scanFailed && <p role="alert">无法扫描本机安装目录，仍可选择已发现的实例。</p>}
      {error && <p role="alert" className="border-l-2 border-[var(--dcc-warning)] pl-3">{error}</p>}
      {onRelease && (
        <button type="button" className="self-start whitespace-nowrap text-xs text-[var(--dcc-secondary)] hover:underline"
          onClick={onRelease}>查看本版更新</button>
      )}
      <footer className="flex flex-wrap items-center justify-end gap-1">
        <button type="button" className={secondary + ' mr-auto'} onClick={() => {
          onClose();
          window.dispatchEvent(new CustomEvent('dcc:toggle-teaching-flow'));
        }}>工作台导览</button>
        {!complete && (
          <button type="button" className={secondary} disabled={scanning || verifying}
            aria-label="重新检测" title="重新检测" onClick={() => setRefresh((count) => count + 1)}>
            <RefreshCw size={14} />
            {(step !== 3 || !error) && (scanning ? '检测中' : '重新检测')}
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
        {complete && <button type="button" className={primary} onClick={onComplete ?? onClose}>完成</button>}
      </footer>
    </div>
  );
}
