import { invoke } from '@tauri-apps/api/core';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CircleCheck, RefreshCw, ShieldAlert, ShieldCheck, TriangleAlert, X } from 'lucide-react';
import {
  WORKBUDDY_HTTP_AUTH_METHODS,
  parseWorkbuddyHttpRuntimeFailure,
  read,
  type Connection,
  type WorkbuddyHttpAuthMethod,
  type WorkbuddyHttpAuthRequest,
  type WorkbuddyHttpRuntimeFailureCode,
  type WorkbuddyHttpRuntimeRequest,
  type WorkbuddyHttpRuntimeStatus,
  type WorkbuddyHttpRuntimeStopResult,
} from './client';
import './WorkBuddyHttpAuth.css';

type AuthMethod = WorkbuddyHttpAuthMethod;

const METHOD_LABELS: Record<AuthMethod, string> = {
  external: '外部账号',
  internal: '内部账号',
  ioa: '企业 IOA',
};

type AuthPhase =
  | 'loading'
  | 'blocked'
  | 'unverified'
  | 'authorizing'
  | 'cancelling'
  | 'verified'
  | 'cancelled'
  | 'expired'
  | 'error';

interface AuthResponse {
  status?: unknown;
  methods?: unknown;
}

interface Attempt {
  id: string;
  method: AuthMethod;
  generation: number;
  terminal?: boolean;
  cancellationRequested?: boolean;
}

interface Scope {
  connection: Connection;
  agentId: string;
  generation: number;
}

interface WorkbuddyHttpAuthActionStatus {
  ready: boolean;
  host: string | null;
}

type AuthActionState = {
  attemptId: string;
  generation: number;
} & (
  | { state: 'checking' | 'waiting' | 'unavailable' }
  | { state: 'ready'; host: string }
);

type RuntimeStage = WorkbuddyHttpRuntimeStatus['stage'];

interface RuntimeState {
  generation: number;
  stage: RuntimeStage;
  login: 'unknown';
  version?: string;
  supportedVersion?: string;
}

interface RuntimeFailure {
  code: WorkbuddyHttpRuntimeFailureCode;
  stage: string;
  nextStep: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DISCOVERY_ERROR = '无法读取 WorkBuddy 登录方式。请确认该 Agent 使用的是 workbuddy-http-acp，并已配置本机 WorkBuddy HTTP ACP 服务。';
const START_ERROR = 'WorkBuddy 登录未完成。请检查本机 HTTP ACP 服务及官方登录入口，然后重试。';
const CANCEL_ERROR = '无法取消本次登录等待。请稍后重试；当前不会被标记为已退出或已撤销授权。';
const ACTION_STATUS_ERROR = '暂时无法确认官方登录入口。账号仍保持未确认，并会继续等待同一登录尝试。';
const ACTION_OPEN_ERROR = '自动打开官方登录入口失败。请手动重试；账号仍保持未确认，登录不会自动重发。';
const RUNTIME_READ_ERROR = '无法读取 CueMesh 托管的 WorkBuddy 运行状态。请检查本机 CueMesh 服务和该 Agent 配置。';
const RUNTIME_START_ERROR = 'WorkBuddy 托管服务启动失败，且 transport 未返回可识别的安全阶段。请刷新运行状态后重试。';
const RUNTIME_STOP_ERROR = '无法停止 CueMesh 托管的 WorkBuddy 服务。此操作不会停止其他进程。';

export function createWorkBuddyAuthAttemptId() {
  const value = globalThis.crypto?.randomUUID?.();
  if (!value || !UUID_PATTERN.test(value)) throw new Error('Secure UUID generation is unavailable');
  return value;
}

function sameConnection(left: Connection, right: Connection) {
  return left.baseUrl === right.baseUrl && left.token === right.token;
}

function authRead<T>(connection: Connection, operation: WorkbuddyHttpAuthRequest) {
  return read<T>(connection, operation);
}

function authActionArguments(connection: Connection, agentId: string, attemptId: string) {
  return {
    baseUrl: connection.baseUrl,
    token: connection.token ?? null,
    agentId,
    attemptId,
  };
}

function parseAuthActionStatus(value: unknown): WorkbuddyHttpAuthActionStatus {
  if (!value || typeof value !== 'object') throw new Error('Invalid auth action status');
  const candidate = value as { ready?: unknown; host?: unknown };
  if (typeof candidate.ready !== 'boolean') throw new Error('Invalid auth action readiness');
  if (!candidate.ready) {
    if (candidate.host !== null) throw new Error('Invalid unavailable auth action');
    return { ready: false, host: null };
  }
  if (typeof candidate.host !== 'string' || !candidate.host.trim()) {
    throw new Error('Invalid official auth host');
  }
  return { ready: true, host: candidate.host.trim() };
}

function runtimeRead(connection: Connection, operation: WorkbuddyHttpRuntimeRequest) {
  return read<WorkbuddyHttpRuntimeStatus>(connection, operation);
}

function parseRuntime(response: WorkbuddyHttpRuntimeStatus): Omit<RuntimeState, 'generation'> {
  return {
    stage: response.stage,
    login: response.login,
    ...('version' in response ? { version: response.version } : {}),
    ...('supported_version' in response ? { supportedVersion: response.supported_version } : {}),
  };
}

function authMethods(response: AuthResponse) {
  if (!Array.isArray(response?.methods)) throw new Error('Invalid auth methods');
  return [...new Set(response.methods.filter(
    (method): method is AuthMethod => typeof method === 'string'
      && WORKBUDDY_HTTP_AUTH_METHODS.includes(method as AuthMethod),
  ))];
}

function phaseCopy(phase: AuthPhase, error: string) {
  switch (phase) {
    case 'loading': return { label: '正在读取登录方式', detail: '只读取 Provider 提供的登录方式，不会自动开始登录。' };
    case 'blocked': return {
      label: '认证未开始',
      detail: '托管运行服务尚未达到 initialized，或 CueMesh 托管模式仍在确认；现在不会发起账号认证。',
    };
    case 'unverified': return {
      label: '登录状态未确认',
      detail: 'CueMesh 只有在同一次连接中返回 session_verified 后才确认登录；当前按未认证处理。',
    };
    case 'authorizing': return {
      label: '等待验证结果',
      detail: '已请求 WorkBuddy 验证，但尚未确认官方登录界面是否打开。如果没有出现登录界面，请取消本次等待并检查登录入口。这里不接受密码、令牌或回调地址。',
    };
    case 'cancelling': return { label: '正在取消', detail: '正在终止本次登录等待；这不会退出 WorkBuddy 账号。' };
    case 'verified': return {
      label: '已验证',
      detail: '仅表示本次同连接的 session/new 已通过，不保证持续登录，也不表示账号不会被后续重新授权替换。',
    };
    case 'cancelled': return { label: '登录已取消', detail: '本次登录等待已取消；取消不会退出账号或撤销已有授权。' };
    case 'expired': return { label: '授权已失效', detail: 'Provider 报告本次授权已失效，请重新开始验证。' };
    case 'error': return { label: '登录验证失败', detail: error };
  }
}

function runtimeCopy(managedRuntime: boolean | undefined, runtime: RuntimeState | undefined, loading: boolean, error: string) {
  if (managedRuntime === undefined) return {
    state: 'checking',
    label: '托管模式未确认',
    detail: '认证尚未开始。请检查本机 CueMesh 授权和 WorkBuddy HTTP ACP 运行时能力，再刷新设置。',
  };
  if (managedRuntime === false) return {
    state: 'unmanaged',
    label: '非托管连接',
    detail: '运行服务由操作员管理；此页面只处理账号认证，不会启动或停止任何 WorkBuddy 进程。',
  };
  if (error && !runtime) return { state: 'error', label: '运行状态不可用', detail: error };
  if (!runtime) return {
    state: loading ? 'loading' : 'error',
    label: loading ? '正在读取运行状态' : '运行状态不可用',
    detail: loading ? '不会自动启动认证。' : RUNTIME_READ_ERROR,
  };
  switch (runtime.stage) {
    case 'installed': return { state: 'installed', label: '已安装，未启动', detail: '需要由你明确启动 CueMesh 托管的运行服务后才能认证。' };
    case 'starting': return { state: 'starting', label: '正在启动', detail: 'CueMesh 正在验证并启动受管服务，认证尚未开始。' };
    case 'initialized': return {
      state: 'initialized',
      label: '已初始化',
      detail: `CueMesh 已确认监听所有权和 ACP initialize${runtime.version ? `（${runtime.version}）` : ''}；这不代表账号已登录。`,
    };
    case 'unsupported_installation': return {
      state: 'unsupported',
      label: '安装不受支持',
      detail: `未找到 CueMesh 支持的 WorkBuddy Windows lite bundle${runtime.supportedVersion ? `（需要 ${runtime.supportedVersion}）` : ''}。`,
    };
    case 'unsupported_platform': return {
      state: 'unsupported',
      label: '当前平台不支持托管',
      detail: 'CueMesh 托管的 WorkBuddy 运行服务仅支持 Windows；可使用操作员管理的非托管连接。',
    };
  }
}

export function workBuddyRuntimeFailureCopy(code: WorkbuddyHttpRuntimeFailureCode): RuntimeFailure {
  switch (code) {
    case 'unsupported_installation': return {
      code, stage: '安装',
      nextStep: '安装受支持的签名 WorkBuddy Windows lite bundle，然后重新启动。',
    };
    case 'unsupported_platform': return {
      code, stage: '平台',
      nextStep: '在 Windows 上使用 CueMesh 托管运行服务，或改用非托管连接。',
    };
    case 'runtime_environment_unavailable': return {
      code, stage: '运行环境',
      nextStep: '检查本机 CueMesh 认证、Windows 系统工具和运行权限。',
    };
    case 'signature_verification_failed': return {
      code, stage: '签名验证',
      nextStep: '从可信来源重新安装 WorkBuddy；CueMesh 不会绕过签名验证。',
    };
    case 'runtime_preparation_failed': return {
      code, stage: '启动准备',
      nextStep: '检查临时目录写权限和隔离 profile 空间，然后重试。',
    };
    case 'process_start_failed': return {
      code, stage: '进程启动',
      nextStep: '检查 WorkBuddy 启动权限和进程限制，然后重试。',
    };
    case 'process_exited': return {
      code, stage: '进程退出',
      nextStep: '检查 WorkBuddy 安装与启动日志；修复后重新启动。',
    };
    case 'listener_verification_failed': return {
      code, stage: '监听验证',
      nextStep: '确认 loopback 端口由 CueMesh 启动的进程持有，然后重试。',
    };
    case 'listener_timeout': return {
      code, stage: '监听超时',
      nextStep: '检查 WorkBuddy 启动速度与本机网络策略，然后重试。',
    };
    case 'acp_initialization_failed': return {
      code, stage: 'ACP 初始化',
      nextStep: '检查 HTTP ACP 服务与 Provider 初始化；通过前不会发起账号认证。',
    };
  }
}

export default function WorkBuddyHttpAuth({
  connection,
  agentId,
  locked,
  managedRuntime,
  onRuntimeChanged,
  createAttemptId = createWorkBuddyAuthAttemptId,
  authActionPollIntervalMs = 1500,
}: {
  connection: Connection;
  agentId: string;
  locked: boolean;
  managedRuntime?: boolean;
  onRuntimeChanged?: () => Promise<void>;
  createAttemptId?: () => string;
  authActionPollIntervalMs?: number;
}) {
  const [phase, setPhase] = useState<AuthPhase>('blocked');
  const [methods, setMethods] = useState<AuthMethod[]>([]);
  const [selectedMethod, setSelectedMethod] = useState<AuthMethod | ''>('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [discoveryRevision, setDiscoveryRevision] = useState(0);
  const [runtimeState, setRuntimeState] = useState<RuntimeState>();
  const [runtimeLoading, setRuntimeLoading] = useState(false);
  const [runtimeBusy, setRuntimeBusy] = useState<'' | 'starting' | 'stopping'>('');
  const [runtimeError, setRuntimeError] = useState('');
  const [runtimeFailure, setRuntimeFailure] = useState<RuntimeFailure>();
  const [runtimeNotice, setRuntimeNotice] = useState('');
  const [runtimeRevision, setRuntimeRevision] = useState(0);
  const [authAction, setAuthAction] = useState<AuthActionState>();
  const [authActionStatusError, setAuthActionStatusError] = useState('');
  const [authActionOpenError, setAuthActionOpenError] = useState('');
  const [openingAction, setOpeningAction] = useState(false);
  const mounted = useRef(false);
  const pending = useRef<Attempt | undefined>(undefined);
  const runtimeOperation = useRef<{ generation: number } | undefined>(undefined);
  const autoOpenedAttempt = useRef<string | undefined>(undefined);
  const openingAttempt = useRef<string | undefined>(undefined);
  const scope = useRef<Scope>({ connection, agentId, generation: 0 });

  if (!sameConnection(scope.current.connection, connection) || scope.current.agentId !== agentId) {
    scope.current = { connection, agentId, generation: scope.current.generation + 1 };
  }

  const currentScope = scope.current;
  const currentRuntime = runtimeState?.generation === currentScope.generation ? runtimeState : undefined;
  const authReady = managedRuntime === false || (managedRuntime === true && currentRuntime?.stage === 'initialized');

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      scope.current = { ...scope.current, generation: scope.current.generation + 1 };
    };
  }, []);

  useEffect(() => {
    let active = true;
    const generation = currentScope.generation;
    setRuntimeError('');
    setRuntimeFailure(undefined);
    setRuntimeNotice('');
    setRuntimeBusy('');
    if (managedRuntime !== true) {
      setRuntimeState(undefined);
      setRuntimeLoading(false);
      return;
    }

    setRuntimeLoading(true);
    void runtimeRead(currentScope.connection, {
      kind: 'workbuddy_http_runtime',
      id: currentScope.agentId,
    }).then(parseRuntime).then((runtime) => {
      if (!active || scope.current.generation !== generation) return;
      setRuntimeState({ generation, ...runtime });
    }).catch((cause: unknown) => {
      if (!active || scope.current.generation !== generation) return;
      setRuntimeState(undefined);
      const code = parseWorkbuddyHttpRuntimeFailure(cause);
      if (code) setRuntimeFailure(workBuddyRuntimeFailureCopy(code));
      else setRuntimeError(RUNTIME_READ_ERROR);
    }).finally(() => {
      if (active && scope.current.generation === generation) setRuntimeLoading(false);
    });

    return () => { active = false; };
  }, [currentScope.generation, managedRuntime, runtimeRevision]);

  useEffect(() => {
    let active = true;
    const generation = currentScope.generation;
    const cleanup = () => {
      active = false;
      const attempt = pending.current;
      if (!attempt || attempt.generation !== generation) return;
      pending.current = undefined;
      if (!attempt.terminal && !attempt.cancellationRequested) {
        void authRead(currentScope.connection, {
          kind: 'cancel_workbuddy_http_auth', id: currentScope.agentId, attempt_id: attempt.id,
        }).catch(() => {});
      }
    };
    pending.current = undefined;
    setPhase('loading');
    setMethods([]);
    setSelectedMethod('');
    setError('');
    setNotice('');
    setStarting(false);
    setCancelling(false);
    setAuthAction(undefined);
    setAuthActionStatusError('');
    setAuthActionOpenError('');
    setOpeningAction(false);
    autoOpenedAttempt.current = undefined;
    openingAttempt.current = undefined;

    if (!authReady) {
      setPhase('blocked');
      return cleanup;
    }

    void authRead<AuthResponse>(currentScope.connection, {
      kind: 'workbuddy_http_auth',
      id: currentScope.agentId,
    }).then((response) => {
      if (!active || scope.current.generation !== generation) return;
      if (response?.status !== 'unknown') throw new Error('Invalid discovery status');
      const available = authMethods(response);
      setMethods(available);
      setSelectedMethod(available[0] ?? '');
      setPhase('unverified');
    }).catch(() => {
      if (!active || scope.current.generation !== generation) return;
      setError(DISCOVERY_ERROR);
      setPhase('error');
    });

    return cleanup;
  }, [currentScope.generation, discoveryRevision, authReady]);

  useEffect(() => {
    const attempt = phase === 'authorizing' ? pending.current : undefined;
    if (!attempt || attempt.terminal || attempt.cancellationRequested) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pollDelay = Number.isFinite(authActionPollIntervalMs)
      ? Math.max(10, authActionPollIntervalMs)
      : 1500;

    const poll = async () => {
      if (stopped || !isCurrent(attempt) || attempt.terminal || attempt.cancellationRequested) return;
      try {
        const response = parseAuthActionStatus(await invoke<WorkbuddyHttpAuthActionStatus>(
          'workbuddy_http_auth_action_status',
          authActionArguments(connection, agentId, attempt.id),
        ));
        if (stopped || !isCurrent(attempt) || attempt.terminal || attempt.cancellationRequested) return;
        setAuthActionStatusError('');
        if (response.ready) {
          setAuthAction({
            attemptId: attempt.id,
            generation: currentScope.generation,
            state: 'ready',
            host: response.host,
          });
        } else setAuthAction({
          attemptId: attempt.id,
          generation: currentScope.generation,
          state: 'waiting',
        });
      } catch {
        if (stopped || !isCurrent(attempt) || attempt.terminal || attempt.cancellationRequested) return;
        setAuthAction({
          attemptId: attempt.id,
          generation: currentScope.generation,
          state: 'unavailable',
        });
        setAuthActionStatusError(ACTION_STATUS_ERROR);
      }
      timer = setTimeout(() => void poll(), pollDelay);
    };

    void poll();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [phase, currentScope.generation, agentId, connection.baseUrl, connection.token, authActionPollIntervalMs]);

  useEffect(() => {
    const attempt = phase === 'authorizing' ? pending.current : undefined;
    if (!attempt || attempt.terminal || attempt.cancellationRequested
      || authAction?.state !== 'ready' || authAction.attemptId !== attempt.id
      || authAction.generation !== currentScope.generation || !isCurrent(attempt)) return;
    const attemptKey = `${currentScope.generation}:${attempt.id}`;
    if (autoOpenedAttempt.current === attemptKey || openingAttempt.current === attempt.id) return;
    autoOpenedAttempt.current = attemptKey;
    void openOfficialAction(attempt, authAction.host);
  }, [phase, authAction, currentScope.generation, agentId, connection.baseUrl, connection.token]);

  function isCurrent(attempt?: Attempt) {
    return mounted.current
      && scope.current.generation === currentScope.generation
      && sameConnection(scope.current.connection, connection)
      && scope.current.agentId === agentId
      && (!attempt || pending.current?.id === attempt.id);
  }

  async function startManagedRuntime() {
    if (runtimeBusy || runtimeOperation.current?.generation === currentScope.generation || locked
      || managedRuntime !== true || currentRuntime?.stage === 'initialized' || runtimeLoading) return;
    const generation = currentScope.generation;
    const operation = { generation };
    runtimeOperation.current = operation;
    setRuntimeBusy('starting');
    setRuntimeError('');
    setRuntimeFailure(undefined);
    setRuntimeNotice('');
    try {
      const response = await runtimeRead(connection, {
        kind: 'start_workbuddy_http_runtime',
        id: agentId,
      });
      const runtime = parseRuntime(response);
      if (!isCurrent() || scope.current.generation !== generation) return;
      setRuntimeState({ generation, ...runtime });
      setRuntimeNotice(runtime.stage === 'initialized'
        ? 'CueMesh 已确认受管监听所有权和 ACP initialize；账号登录仍需单独验证。'
        : '启动请求已返回，但运行服务尚未达到 initialized。');
      try {
        await onRuntimeChanged?.();
      } catch {
        if (isCurrent() && scope.current.generation === generation) {
          setRuntimeError('运行状态已更新，但父层 Agent 能力刷新失败。请刷新设置；侧栏可能暂时仍不可选择。');
        }
      }
    } catch (cause: unknown) {
      if (!isCurrent() || scope.current.generation !== generation) return;
      const code = parseWorkbuddyHttpRuntimeFailure(cause);
      if (code) setRuntimeFailure(workBuddyRuntimeFailureCopy(code));
      else setRuntimeError(RUNTIME_START_ERROR);
    } finally {
      if (runtimeOperation.current === operation) runtimeOperation.current = undefined;
      if (isCurrent() && scope.current.generation === generation) setRuntimeBusy('');
    }
  }

  async function stopManagedRuntime() {
    if (runtimeBusy || runtimeOperation.current?.generation === currentScope.generation || locked
      || managedRuntime !== true || currentRuntime?.stage !== 'initialized' || activeAuth()) return;
    const generation = currentScope.generation;
    const operation = { generation };
    runtimeOperation.current = operation;
    setRuntimeBusy('stopping');
    setRuntimeError('');
    setRuntimeFailure(undefined);
    setRuntimeNotice('');
    try {
      await read<WorkbuddyHttpRuntimeStopResult>(connection, {
        kind: 'stop_workbuddy_http_runtime',
        id: agentId,
      });
      if (!isCurrent() || scope.current.generation !== generation) return;
      setRuntimeNotice('停止请求已受理；仅针对 CueMesh 托管的 WorkBuddy 进程，不会停止用户拥有的其他进程，也不表示退出账号。');
      try {
        await onRuntimeChanged?.();
      } catch {
        if (isCurrent() && scope.current.generation === generation) {
          setRuntimeError('停止请求已受理，但父层 Agent 能力刷新失败。请刷新设置；侧栏状态可能暂时过期。');
        }
      }
      setRuntimeRevision((value) => value + 1);
    } catch {
      if (!isCurrent() || scope.current.generation !== generation) return;
      setRuntimeError(RUNTIME_STOP_ERROR);
    } finally {
      if (runtimeOperation.current === operation) runtimeOperation.current = undefined;
      if (isCurrent() && scope.current.generation === generation) setRuntimeBusy('');
    }
  }

  function activeAuth() {
    return phase === 'authorizing' || phase === 'cancelling';
  }

  async function start() {
    if (starting || pending.current || locked || !authReady || !selectedMethod || !methods.includes(selectedMethod)) return;
    let attemptId: string;
    try {
      attemptId = createAttemptId();
      if (!UUID_PATTERN.test(attemptId)) throw new Error('Invalid attempt ID');
    } catch {
      setError(START_ERROR);
      setPhase('error');
      return;
    }

    const attempt: Attempt = { id: attemptId, method: selectedMethod, generation: currentScope.generation };
    pending.current = attempt;
    setStarting(true);
    setError('');
    setNotice('');
    setAuthAction({ attemptId: attempt.id, generation: currentScope.generation, state: 'checking' });
    setAuthActionStatusError('');
    setAuthActionOpenError('');
    setOpeningAction(false);
    openingAttempt.current = undefined;
    setPhase('authorizing');

    try {
      const response = await authRead<AuthResponse>(connection, {
        kind: 'start_workbuddy_http_auth',
        id: agentId,
        method_id: attempt.method,
        attempt_id: attempt.id,
      });
      if (!isCurrent(attempt)) return;
      if (['session_verified', 'cancelled', 'expired', 'unknown'].includes(String(response?.status))) attempt.terminal = true;
      switch (response?.status) {
        case 'session_verified':
          setPhase('verified');
          try { await onRuntimeChanged?.(); } catch {
            if (isCurrent(attempt)) setError('本次 session/new 已验证，但 Agent 能力刷新失败；不会自动重发任何消息。');
          }
          break;
        case 'cancelled':
          setPhase('cancelled');
          if (managedRuntime === true) setRuntimeRevision((value) => value + 1);
          try { await onRuntimeChanged?.(); } catch {
            if (isCurrent(attempt)) setError('登录已取消，但 Agent 能力刷新失败；不会自动重发任何消息。');
          }
          break;
        case 'expired': setPhase('expired'); break;
        case 'unknown': setPhase('unverified'); break;
        default: throw new Error('Invalid authentication response');
      }
    } catch {
      if (!isCurrent(attempt)) return;
      setError(START_ERROR);
      setPhase('error');
    } finally {
      if (pending.current?.id === attempt.id) {
        pending.current = undefined;
        if (isCurrent()) setStarting(false);
      }
    }
  }

  async function cancel() {
    const attempt = pending.current;
    if (!attempt || attempt.terminal || attempt.cancellationRequested || cancelling
      || attempt.generation !== currentScope.generation) return;
    attempt.cancellationRequested = true;
    setCancelling(true);
    setError('');
    setNotice('');
    setAuthAction(undefined);
    setAuthActionStatusError('');
    setAuthActionOpenError('');
    setOpeningAction(false);
    setPhase('cancelling');
    try {
      await authRead<void>(connection, {
        kind: 'cancel_workbuddy_http_auth',
        id: agentId,
        attempt_id: attempt.id,
      });
      if (!isCurrent(attempt)) return;
      setNotice('已请求取消本次登录等待；取消不会退出 WorkBuddy 账号或撤销已有授权。');
    } catch {
      if (!isCurrent(attempt)) return;
      attempt.cancellationRequested = false;
      setError(CANCEL_ERROR);
      setPhase('authorizing');
    } finally {
      if (isCurrent(attempt)) setCancelling(false);
    }
  }

  async function openOfficialAction(attempt: Attempt, host: string) {
    if (openingAttempt.current || attempt.terminal || attempt.cancellationRequested || !isCurrent(attempt)) return;
    openingAttempt.current = attempt.id;
    setOpeningAction(true);
    setAuthActionOpenError('');
    try {
      await invoke('open_workbuddy_http_auth_action', authActionArguments(connection, agentId, attempt.id));
      if (!isCurrent(attempt) || attempt.terminal || attempt.cancellationRequested) return;
      setNotice(`已请求系统浏览器打开经本机验证的官方登录页（${host}）。登录仍未确认；只有原请求返回 session_verified 后才成功。`);
    } catch {
      if (isCurrent(attempt) && !attempt.terminal && !attempt.cancellationRequested) {
        setAuthActionOpenError(ACTION_OPEN_ERROR);
      }
    } finally {
      if (openingAttempt.current === attempt.id) openingAttempt.current = undefined;
      if (isCurrent(attempt)) setOpeningAction(false);
    }
  }

  const status = phaseCopy(phase, error);
  const active = phase === 'authorizing' || phase === 'cancelling';
  const currentAuthAction = pending.current
    && authAction?.attemptId === pending.current.id
    && authAction.generation === currentScope.generation
    ? authAction : undefined;
  const runtimeStatus = runtimeFailure
    ? { state: 'error', label: '启动失败', detail: 'transport 返回了可识别的安全失败阶段，请按下方下一步处理。' }
    : runtimeCopy(managedRuntime, currentRuntime, runtimeLoading, runtimeError);
  const StatusIcon = phase === 'verified' ? CircleCheck
    : phase === 'error' || phase === 'expired' ? TriangleAlert
      : phase === 'authorizing' || phase === 'cancelling' || phase === 'loading' ? RefreshCw
        : ShieldCheck;
  const startLabel = phase === 'verified' ? '重新验证登录'
    : phase === 'cancelled' || phase === 'expired' ? '重新开始登录'
      : phase === 'error' && methods.length ? '重试登录' : '开始 WorkBuddy 登录';

  return <section className="cm-workbuddy-auth" aria-label="WorkBuddy HTTP ACP 登录"
    aria-busy={runtimeLoading || !!runtimeBusy || starting || cancelling || openingAction} data-state={phase}>
    <section className="cm-workbuddy-auth__runtime" aria-label="WorkBuddy 托管运行状态" data-state={runtimeStatus.state}>
      <div className="cm-workbuddy-auth__runtime-header">
        <div>
          <h5>运行服务</h5>
          <p>运行状态与账号登录状态相互独立。</p>
        </div>
        <span className="cm-workbuddy-auth__runtime-status">
          {(runtimeLoading || !!runtimeBusy) && <RefreshCw size={12} aria-hidden="true" />}
          {runtimeStatus.label}
        </span>
      </div>
      <p className="cm-workbuddy-auth__runtime-detail">{runtimeStatus.detail}</p>

      {managedRuntime === true && <p className="cm-workbuddy-auth__runtime-login">
        账号登录：未确认。即使运行服务已 initialized，也不能据此认定用户已登录。
      </p>}

      {managedRuntime === true && <div className="cm-workbuddy-auth__runtime-actions">
        {currentRuntime?.stage === 'initialized'
          ? <button type="button" className="cm-workbuddy-auth__secondary"
              disabled={locked || !!runtimeBusy || runtimeLoading || active}
              onClick={() => void stopManagedRuntime()}>
              <X size={13} aria-hidden="true" />{runtimeBusy === 'stopping' ? '正在停止' : '停止 CueMesh 托管服务'}
            </button>
          : currentRuntime?.stage === 'starting' || currentRuntime?.stage === 'unsupported_installation'
            || currentRuntime?.stage === 'unsupported_platform' || (!currentRuntime && (runtimeError || runtimeFailure))
            ? <button type="button" className="cm-workbuddy-auth__secondary"
                disabled={locked || !!runtimeBusy || runtimeLoading}
                onClick={() => setRuntimeRevision((value) => value + 1)}>
                <RefreshCw size={13} aria-hidden="true" />刷新运行状态
              </button>
            : <button type="button" className="cm-workbuddy-auth__primary"
                disabled={locked || !!runtimeBusy || runtimeLoading}
                onClick={() => void startManagedRuntime()}>
                <ShieldCheck size={13} aria-hidden="true" />{runtimeBusy === 'starting' ? '正在启动'
                  : runtimeError || runtimeFailure ? '重试启动托管服务'
                    : currentRuntime?.stage === 'installed' ? '启动 CueMesh 托管服务' : '启动运行服务'}
              </button>}
      </div>}

      {runtimeError && <p className="cm-workbuddy-auth__runtime-error" role="alert">{runtimeError}</p>}
      {runtimeFailure && <div className="cm-workbuddy-auth__runtime-failure" role="alert" data-code={runtimeFailure.code}>
        <strong>启动阶段：{runtimeFailure.stage}</strong>
        <p>{runtimeFailure.nextStep}</p>
      </div>}
      {runtimeNotice && <p className="cm-workbuddy-auth__runtime-notice" role="status">{runtimeNotice}</p>}
      {managedRuntime === true && <p className="cm-workbuddy-auth__runtime-boundary">
        停止操作只适用于本 CueMesh daemon 拥有并验证过监听的服务，不会停止你自行启动的 WorkBuddy 进程。
      </p>}
    </section>

    <header className="cm-workbuddy-auth__header">
      <div className="cm-workbuddy-auth__title">
        <ShieldCheck size={17} aria-hidden="true" />
        <div>
          <h5>账号验证</h5>
          <p>通过本机 WorkBuddy HTTP ACP 连接完成账号验证。</p>
        </div>
      </div>
      <span className="cm-workbuddy-auth__status" data-state={phase} role="status" aria-live="polite">
        <StatusIcon size={13} aria-hidden="true" />{status.label}
      </span>
    </header>

    <p className="cm-workbuddy-auth__status-detail">{status.detail}</p>

    <div className="cm-workbuddy-auth__warning">
      <ShieldAlert size={15} aria-hidden="true" />
      <p><strong>共享账号警告</strong>重新授权可能退出并替换本机 WorkBuddy 当前账号；当前运行时也可能由多个会话共用账号。请仅在你确认允许共享并理解账号替换影响的实例上继续。</p>
    </div>

    <p className="cm-workbuddy-auth__privacy">
      登录只在本机 CueMesh 与 Provider 之间完成。不要在此处输入密码、令牌或回调地址；这些数据也不会由本界面读取或显示。
    </p>

    {phase === 'loading' && <div className="cm-workbuddy-auth__loading" role="status">
      <RefreshCw size={14} aria-hidden="true" />正在读取 Provider 提供的登录方式
    </div>}

    {phase === 'unverified' && methods.length === 0 && <p className="cm-workbuddy-auth__empty" role="status">
      Provider 当前没有提供可用的 WorkBuddy 登录方式。请检查本机 HTTP ACP 服务配置后重新读取。
    </p>}

    {phase === 'error' && <div className="cm-workbuddy-auth__feedback">
      <p role="alert">{error}</p>
      {!methods.length && <button type="button" className="cm-workbuddy-auth__secondary"
        disabled={starting || cancelling}
        onClick={() => setDiscoveryRevision((value) => value + 1)}>
        <RefreshCw size={14} aria-hidden="true" />重新读取登录方式
      </button>}
    </div>}

    {error && phase !== 'error' && <p className="cm-workbuddy-auth__feedback-error" role="alert">{error}</p>}

    {phase === 'authorizing' && currentAuthAction && <div className="cm-workbuddy-auth__official-action"
      data-state={currentAuthAction.state} aria-live="polite">
      <div className="cm-workbuddy-auth__official-copy">
        <strong>官方登录入口</strong>
        {currentAuthAction.state === 'ready'
          ? <p>已通过本机后端验证官方域名 <code>{currentAuthAction.host}</code>。官方登录页会由本机自动打开；随后仍须等待原登录请求返回 session_verified。</p>
          : currentAuthAction.state === 'unavailable'
            ? <p>暂时无法确认官方入口，正在等待同一登录尝试恢复。</p>
            : currentAuthAction.state === 'waiting'
              ? <p>正在等待 Provider 提供官方登录操作；账号仍未确认。</p>
              : <p>正在通过本机后端确认官方登录入口；账号仍未确认。</p>}
      </div>
      {currentAuthAction.state === 'ready' && authActionOpenError && <button type="button" className="cm-workbuddy-auth__primary"
        disabled={openingAction} onClick={() => {
          const attempt = pending.current;
          if (attempt && currentAuthAction.state === 'ready') void openOfficialAction(attempt, currentAuthAction.host);
        }}>
        <ShieldCheck size={14} aria-hidden="true" />{openingAction ? '正在重试' : '重试打开官方登录'}
      </button>}
    </div>}
    {phase === 'authorizing' && authActionStatusError && <p className="cm-workbuddy-auth__feedback-error" role="alert">{authActionStatusError}</p>}
    {phase === 'authorizing' && authActionOpenError && <p className="cm-workbuddy-auth__feedback-error" role="alert">{authActionOpenError}</p>}

    {methods.length > 0 && <fieldset className="cm-workbuddy-auth__methods" disabled={locked || active || !authReady}>
      <legend>登录方式</legend>
      <p>列表来自当前 CueMesh 服务与 Provider 的实时协商结果。</p>
      <div className="cm-workbuddy-auth__method-list">
        {methods.map((method) => <label key={method} data-selected={selectedMethod === method || undefined}>
          <input type="radio" name="workbuddy-http-auth-method" value={method}
            checked={selectedMethod === method}
            onChange={() => { setSelectedMethod(method); setError(''); }} />
          <span>{METHOD_LABELS[method]}</span>
          <code>{method}</code>
        </label>)}
      </div>
    </fieldset>}

    {phase !== 'loading' && phase !== 'blocked' && <div className="cm-workbuddy-auth__actions">
      {!active && <button type="button" className="cm-workbuddy-auth__primary"
        disabled={locked || starting || cancelling || !authReady || !selectedMethod || !methods.length}
        onClick={() => void start()}>
        <ShieldCheck size={14} aria-hidden="true" />{startLabel}
      </button>}
      {active && <button type="button" className="cm-workbuddy-auth__secondary"
        disabled={cancelling}
        onClick={() => void cancel()}>
        <X size={14} aria-hidden="true" />{cancelling ? '正在取消' : '取消本次登录'}
      </button>}
    </div>}

    <p className="cm-workbuddy-auth__cancel-note">取消只终止本次登录等待，不会退出 WorkBuddy 账号，也不代表撤销已有授权。</p>
    {notice && <p className="cm-workbuddy-auth__notice" role="status">{notice}</p>}
  </section>;
}
