import type {
  CueMeshAgentProfile,
  CueMeshRuntimeEntry,
  PersonalAgentBackend,
  RuntimeAvailabilityStatus,
  RuntimeDiscoveryEntry,
} from '../types/workbench';
import type { DetectedAgent } from '../types/agent';
import { hasLocalProgram } from './agentInstallViewModel';

export type { PersonalAgentBackend, RuntimeAvailabilityStatus } from '../types/workbench';

export interface BuiltInRuntimeOption {
  id: PersonalAgentBackend;
  label: string;
  shortLabel: string;
  agentId: string;
  provider: string;
  command: string;
  protocol: string;
  description: string;
  nextSteps: string;
  detectionIds: string[];
}

export const BUILT_IN_RUNTIME_OPTIONS: readonly BuiltInRuntimeOption[] = [
  {
    id: 'claude-code',
    label: 'Claude Code',
    shortLabel: 'Claude',
    agentId: 'voxy-lead',
    provider: 'anthropic',
    command: 'claude',
    protocol: 'claude-cli',
    description: '本机 Claude Code ACP 与 DCC Buddy 工具',
    nextSteps: '安装 Claude Code 并完成登录',
    detectionIds: ['claude-code'],
  },
  {
    id: 'codex',
    label: 'Codex',
    shortLabel: 'Codex',
    agentId: 'codex',
    provider: 'openai',
    command: 'codex app-server',
    protocol: 'codex-app-server',
    description: '本机 Codex app-server 与 DCC Buddy 工具',
    nextSteps: '安装 Codex CLI 并完成登录',
    detectionIds: ['codex'],
  },
  {
    id: 'workbuddy',
    label: 'WorkBuddy',
    shortLabel: 'WorkBuddy',
    agentId: 'workbuddy-acp',
    provider: 'workbuddy',
    command: 'workbuddy-http-acp',
    protocol: 'workbuddy-http-acp',
    description: 'WorkBuddy 托管 ACP，会话与云端能力独立保留',
    nextSteps: '在 WorkBuddy 中完成本机或云端授权',
    detectionIds: ['workbuddy'],
  },
  {
    id: 'codebuddy',
    label: 'CodeBuddy',
    shortLabel: 'CodeBuddy',
    agentId: 'codebuddy',
    provider: 'codebuddy',
    command: 'codebuddy --acp',
    protocol: 'acp',
    description: '本地 CodeBuddy ACP，与 WorkBuddy 路由分开',
    nextSteps: '安装 CodeBuddy 并检查 ACP 配置',
    detectionIds: ['codebuddy'],
  },
  {
    id: 'antigravity',
    label: 'Google Antigravity',
    shortLabel: '反重力',
    agentId: 'antigravity',
    provider: 'google',
    command: 'agy acp',
    protocol: 'acp',
    description: 'Google Antigravity ACP（agy）与 Gemini 能力',
    nextSteps: '安装 agy 并完成 Google 登录',
    detectionIds: ['antigravity'],
  },
  {
    id: 'cursor',
    label: 'Cursor',
    shortLabel: 'Cursor',
    agentId: 'cursor',
    provider: 'cursor',
    command: 'cursor-agent acp',
    protocol: 'acp',
    description: 'Cursor Agent ACP 与本地项目上下文',
    nextSteps: '安装 cursor-agent 并完成登录',
    detectionIds: ['cursor'],
  },
];

export interface RuntimeStatus {
  status: RuntimeAvailabilityStatus;
  label: string;
  detail: string;
  selectable: boolean;
}

export function getBuiltInRuntimeOption(id: string | null | undefined): BuiltInRuntimeOption | undefined {
  return BUILT_IN_RUNTIME_OPTIONS.find((option) => option.id === id);
}

export function runtimeAgentId(id: PersonalAgentBackend): string {
  return getBuiltInRuntimeOption(id)?.agentId ?? 'voxy-lead';
}

export function runtimeIdForAgent(agentId: string | null | undefined): PersonalAgentBackend | undefined {
  return BUILT_IN_RUNTIME_OPTIONS.find((option) => option.agentId === agentId)?.id;
}

export function runtimeStatusLabel(status: RuntimeAvailabilityStatus): string {
  switch (status) {
    case 'available':
      return '可用';
    case 'checking':
      return '待验证';
    case 'needs_login':
      return '需登录';
    case 'needs_configuration':
      return '需配置';
    case 'needs_verification':
      return '待验证';
    case 'unavailable':
      return '暂不可用';
    case 'missing':
      return '未安装';
    default:
      return '待验证';
  }
}

function discoveryStatus(value?: RuntimeDiscoveryEntry): RuntimeAvailabilityStatus | undefined {
  if (!value) return undefined;
  if (value.availability) return value.availability;
  if (value.probePending) return 'checking';
  if (value.available === true) return 'available';
  if (value.installed === false) return 'missing';
  return undefined;
}

function detectedStatus(value?: DetectedAgent): RuntimeAvailabilityStatus | undefined {
  if (!value) return undefined;
  if (value.detected_from?.includes('not_executable')) return 'unavailable';
  if (value.detected_from?.includes('limited search') && !value.installed) return 'unknown';
  if (hasLocalProgram(value) && !value.installed) return 'needs_verification';
  if (!value.installed) return 'missing';
  if (value.connected) return 'available';
  return 'needs_configuration';
}

export function resolveRuntimeStatus(
  option: BuiltInRuntimeOption,
  input: {
    agent?: CueMeshAgentProfile;
    runtime?: CueMeshRuntimeEntry;
    discovery?: RuntimeDiscoveryEntry;
    detected?: DetectedAgent;
  },
): RuntimeStatus {
  const discovered = discoveryStatus(input.discovery);
  const exact = discovered === 'missing' && (hasLocalProgram(input.detected) || input.discovery?.installed)
    ? 'needs_verification' : discovered;
  const entrypoint = input.runtime?.entrypoints?.acp;
  const admissionBlocked = input.agent?.can_chat === false || input.agent?.available === false;
  const status = admissionBlocked
    ? (exact && exact !== 'available' ? exact : 'unavailable')
    : exact ??
      (entrypoint?.available === true ? 'available' : undefined) ??
      detectedStatus(input.detected) ??
      (input.agent?.available_pending ? 'checking' : undefined) ??
      'unknown';
  const selectable = status === 'available';
  const detail = status === 'needs_verification' && hasLocalProgram(input.detected)
    ? '已在本机找到程序，等待 CueMesh 验证当前连接'
    : selectable
    ? `${option.protocol} · DCC Buddy 工具已绑定`
    : status === 'unknown'
      ? option.nextSteps
      : status === 'missing'
        ? option.nextSteps
        : status === 'needs_login'
          ? option.nextSteps
          : status === 'needs_configuration'
            ? option.nextSteps
            : status === 'needs_verification'
              ? option.nextSteps
              : status === 'checking'
                ? '正在读取本机运行时状态'
                : '运行时暂时没有可用响应';
  return {
    status,
    label: runtimeStatusLabel(status),
    detail,
    selectable,
  };
}

export function planRuntimeSwitch(runtimeId: PersonalAgentBackend, currentDraft: string) {
  const option = getBuiltInRuntimeOption(runtimeId);
  if (!option) throw new Error(`Unknown DCC Buddy runtime: ${runtimeId}`);
  return {
    runtimeId,
    agentId: option.agentId,
    preserveDraft: currentDraft.trim().length > 0,
    carryHistory: false as const,
  };
}
