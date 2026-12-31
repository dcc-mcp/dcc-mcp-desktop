import { useEffect, useMemo, useRef, useState } from 'react';
import {
  isNativeCommandApprovalContext,
  isPersistentGrantOption,
  isRejectApprovalOption,
  approvalDirectoryLabel,
  nativeSessionOption,
  oneTimeApprovalLabel,
  resolveApprovalDescription,
} from '../../../lib/approvalDescription';
import { useTranslation } from 'react-i18next';
import type { RunApproval } from './client';
import {
  buildTextualApprovalFallback,
  validateStructuredApprovalUi,
  type StructuredApprovalDecision,
  type StructuredApprovalScope,
} from './structuredApproval.ts';
import './StructuredApproval.css';

export interface StructuredApprovalProps {
  ui: unknown;
  sessionId: string;
  approval: RunApproval;
  mode?: 'live' | 'replay';
  pending?: boolean;
  error?: string;
  now?: number;
  onDecision: (decision: StructuredApprovalDecision) => void | Promise<void>;
}

function useApprovalClock(expiresAt: string, fixedNow?: number) {
  const [clock, setClock] = useState(() => fixedNow ?? Date.now());
  useEffect(() => {
    if (fixedNow !== undefined) return undefined;
    const refresh = () => setClock(Date.now());
    refresh();
    const remaining = Date.parse(expiresAt) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) return undefined;
    const timer = globalThis.setTimeout(refresh, Math.min(remaining + 16, 2_147_483_647));
    return () => globalThis.clearTimeout(timer);
  }, [expiresAt, fixedNow]);
  return fixedNow ?? clock;
}

function optionStatus(kind: string) {
  return kind === 'allow_once' ? '允许一次' : kind === 'reject_once' ? '拒绝' : '选择';
}

export default function StructuredApproval({
  ui,
  sessionId,
  approval,
  mode = 'live',
  pending = false,
  error,
  now,
  onDecision,
}: StructuredApprovalProps) {
  const { t } = useTranslation();
  const validation = useMemo(
    () => validateStructuredApprovalUi(ui, { sessionId, approval }),
    [approval, sessionId, ui],
  );
  const textualFallback = useMemo(() => buildTextualApprovalFallback(approval), [approval]);
  const unidentifiedTitle = t('approval.unidentifiedTitle', 'Unidentified runtime action');
  const expiresAt = validation.ok && validation.kind === 'runtime_approval'
    ? validation.expires_at
    : typeof approval.expires_at === 'string' ? approval.expires_at : '';
  const currentTime = useApprovalClock(expiresAt, now);
  const expired = !expiresAt || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= currentTime;
  const [submittedOptionId, setSubmittedOptionId] = useState<string>();
  const [submitError, setSubmitError] = useState('');
  const dispatchLocked = useRef(false);

  useEffect(() => {
    dispatchLocked.current = false;
    setSubmittedOptionId(undefined);
    setSubmitError('');
  }, [approval.approval_id, approval.run_id]);

  const structured = validation.ok && validation.kind === 'runtime_approval' ? validation : undefined;
  const textual = !validation.ok;
  const viewState = validation.ok ? validation.kind : 'textual-fallback';
  const scope: StructuredApprovalScope | undefined = validation.ok ? validation.scope : undefined;
  // A validated structured projection carries the authoritative title/detail;
  // the legacy approval event may only hold a generic fallback label.
  const isNativeCommand = useMemo(() => isNativeCommandApprovalContext({
    title: approval.title,
    detail: approval.detail,
    approvalKind: approval.approval_kind,
    commandExecution: approval.command_execution,
    t: (key, fallback) => t(key, fallback),
  }), [approval.approval_kind, approval.command_execution, approval.detail, approval.title, t]);
  const description = useMemo(() => resolveApprovalDescription({
    title: approval.title,
    detail: approval.detail,
    callId: approval.call_id,
    runId: approval.run_id,
    sessionId,
    nativeCommandIdentified: approval.native_command_identified,
    approvalKind: approval.approval_kind,
    commandExecution: approval.command_execution,
    t: (key, fallback) => t(key, fallback),
  }, approval.options), [approval, sessionId, t]);
  const rawOptionsById = useMemo(() => {
    const map = new Map<string, RunApproval['options'][number]>();
    if (Array.isArray(approval.options)) {
      for (const rawOption of approval.options) {
        if (rawOption && typeof rawOption.id === 'string' && !map.has(rawOption.id)) {
          map.set(rawOption.id, rawOption);
        }
      }
    }
    return map;
  }, [approval.options]);
  const advertisedOptions = structured
    ? structured.options
    : textual ? textualFallback.options : [];
  // Unidentified native command approvals only permit reject/decline actions;
  // only a reusable native thread can offer a scoped session decision. Cross-check
  // both the structured projection option and the original advertised option.
  const options = !description.identified && isNativeCommand
    ? advertisedOptions.filter((option) => {
      if (!isRejectApprovalOption(option)) return false;
      const rawOption = rawOptionsById.get(option.id);
      return rawOption ? isRejectApprovalOption(rawOption) : true;
    })
    : description.identified && !isNativeCommand
      ? advertisedOptions
      : advertisedOptions.filter((option) => {
        const rawOption = rawOptionsById.get(option.id);
        if (rawOption && nativeSessionOption(approval.command_execution, description.identified, rawOption)) return true;
        if (isPersistentGrantOption(option)) return false;
        return !(rawOption && isPersistentGrantOption(rawOption));
      });
  const canDispatch = !!textualFallback.decisionScope && mode === 'live' && !expired && !pending
    && !submittedOptionId && !dispatchLocked.current;
  const busy = pending || !!submittedOptionId;
  const offersSession = isNativeCommand && options.some(option =>
    nativeSessionOption(approval.command_execution, description.identified, option));
  const commandSession = offersSession && approval.command_execution?.session_scope === 'cuemesh_command';
  const directory = commandSession ? approvalDirectoryLabel(approval.command_execution?.cwd) : undefined;
  const sessionLabel = commandSession
    ? t('approval.allowCommandSession', 'Allow this command for this session')
    : t('approval.allowSession', 'Allow for session');
  const isSessionChoice = (id: string) => offersSession && id === (commandSession ? 'allowCommandForSession' : 'acceptForSession');

  async function submit(option: { id: string }) {
    const decisionScope = scope
      ? { origin: scope.origin, run_id: scope.run_id, approval_id: scope.approval_id }
      : textualFallback.decisionScope;
    if (!decisionScope || !canDispatch || dispatchLocked.current) return;
    dispatchLocked.current = true;
    setSubmittedOptionId(option.id);
    setSubmitError('');
    try {
      await onDecision({
        kind: 'decide_run_approval',
        run_id: decisionScope.run_id,
        approval_id: decisionScope.approval_id,
        option_id: option.id,
      });
    } catch {
      dispatchLocked.current = false;
      setSubmittedOptionId(undefined);
      setSubmitError(t('approval.unconfirmed', 'CueMesh did not confirm the decision. Check the current request.'));
    }
  }

  const status = mode === 'replay'
    ? '历史记录'
    : expired
      ? '已过期'
      : busy
        ? '等待确认'
        : textual
          ? '原始请求'
          : offersSession ? t('approval.pendingBadge', 'Needs approval') : '单次确认';
  const title = structured
    ? description.identified ? description.title : unidentifiedTitle
    : validation.ok && validation.kind === 'text'
      ? description.identified ? description.title : unidentifiedTitle
      : description.title;
  const detail = validation.ok && validation.kind === 'text'
    ? validation.text
    : description.detail;

  return (
    <section
      className="cm-structured-approval"
      aria-label="Agent 操作请求"
      data-state={viewState}
      data-live={mode === 'live' && !expired}
    >
      <header className="cm-structured-approval__header">
        <strong>需要你的确认</strong>
        <small aria-live="polite">{status}</small>
      </header>
      <div className="cm-structured-approval__copy">
        <h3>{title}</h3>
        {detail && <p>{detail}</p>}
        {directory && <p data-testid="approval-directory" className="break-words">
          {t('approval.directory', 'Working directory')} · <bdi>{directory}</bdi>
        </p>}
        {offersSession && mode === 'live' && !expired && (
          <p className="cm-structured-approval__notice">
            {commandSession ? t('approval.commandSessionHint', 'Only this exact command in this directory is remembered until permissions change or the engine reconnects.')
              : t('approval.sessionHint', 'Session approval expires when the engine reconnects or permissions change.')}
          </p>
        )}
        {!description.identified && (
          <p data-testid="approval-unidentified-hint" className="cm-structured-approval__notice">
            {t('approval.unidentifiedHint', 'The runtime did not identify the requested operation or arguments. Review the runtime trace before allowing.')}
          </p>
        )}
        {textual && <p className="cm-structured-approval__notice">结构化审批不可用，已安全回退到原始审批。</p>}
        {validation.ok && validation.kind === 'text' && (
          <p className="cm-structured-approval__notice">此请求仅提供文本信息，不包含可执行选项。</p>
        )}
      </div>
      {options.length > 0 && (
        <div className="cm-structured-approval__actions" role="group" aria-label="审批选项">
          {options.map((option) => (
            <button
              key={option.id}
              type="button"
              data-option-id={option.id}
              data-kind={option.kind}
              disabled={!canDispatch}
              aria-label={isSessionChoice(option.id) ? sessionLabel : `${oneTimeApprovalLabel(option, t)}：${optionStatus(option.kind)}`}
              onClick={() => void submit(option)}
            >
              {isSessionChoice(option.id) ? sessionLabel : oneTimeApprovalLabel(option, t)}
            </button>
          ))}
        </div>
      )}
      {(busy || error || submitError) && (
        <div className="cm-structured-approval__feedback" aria-live="polite">
          {busy && <small role="status">正在提交你的选择，等待 Agent 确认…</small>}
          {(submitError || error) && <small role="alert">{submitError || error}</small>}
        </div>
      )}
      <footer className="cm-structured-approval__scope">
        {mode === 'replay'
          ? '这是一条历史审批记录，不能再次提交选择。'
          : expired
            ? '审批已经过期，请回到当前会话重新发起。'
            : offersSession
              ? t('approval.sessionFooter', 'Only an explicit session choice can apply to later requests.')
              : t('approval.onceFooter', 'This decision applies only to the current request.')}
      </footer>
    </section>
  );
}
