import type { LivePrItem, PrActionHookConfig } from '../types/assay';

const STORAGE_KEY = 'dcc.pr.actionHooks.v1';
const CHANGE_EVENT = 'dcc-pr-action-hooks-changed';

export const DEFAULT_PR_ACTION_HOOKS: PrActionHookConfig[] = [
  {
    id: 'pr-record-demo',
    label: '录制演示视频',
    description: '用 StageCut 录制演示视频，预览确认后再发到 PR。',
    slot: 'banner_primary',
    skillId: 'stagecut',
    skillBadge: 'stagecut',
    promptTemplate:
      '请使用官方 Skill `stagecut`（`pr-demo-video`）为 PR {{repo}}#{{number}}（{{title}}，分支 `{{head_ref}}` → `{{base_ref}}`）录制一段带 Studio Backdrop 与聚光灯聚焦的演示视频，完成后进行视觉复核并给我预览，待确认后再决定是否发布到 PR（{{url}}）。',
    enabled: true,
    builtin: true,
  },
  {
    id: 'pr-code-review',
    label: 'AI 代码审查',
    description: '检查代码改动、边界问题与回归风险。',
    slot: 'review_menu',
    skillId: 'code-review',
    skillBadge: 'code-review',
    promptTemplate:
      '请使用官方 Skill `code-review` 审查 PR {{repo}}#{{number}}（{{title}}，变更 +{{additions}} / -{{deletions}}，{{url}}），重点核查正确性、安全边界与未解决评注（{{unresolved_threads}}）。',
    enabled: true,
    builtin: true,
  },
  {
    id: 'pr-assay-gate',
    label: '合并前检查',
    description: '检查 CI 状态、未解决评注与发布规范。',
    slot: 'merge_precheck',
    skillId: 'pr-check',
    skillBadge: 'pr-check',
    promptTemplate:
      '请核验 PR {{repo}}#{{number}}（{{url}}）的 CI 检查（{{ci_summary}}）、未解决评注（{{unresolved_threads}}）与发布规范，并告诉我是否可以安全合并。',
    enabled: true,
    builtin: true,
  },
];

export function loadPrActionHooks(): PrActionHookConfig[] {
  if (typeof window === 'undefined') return DEFAULT_PR_ACTION_HOOKS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PR_ACTION_HOOKS;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return DEFAULT_PR_ACTION_HOOKS;
    return parsed as PrActionHookConfig[];
  } catch {
    return DEFAULT_PR_ACTION_HOOKS;
  }
}

export function savePrActionHooks(hooks: PrActionHookConfig[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(hooks));
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
  } catch {
    // Ignore storage quota errors
  }
}

export function resetPrActionHooks(): PrActionHookConfig[] {
  savePrActionHooks(DEFAULT_PR_ACTION_HOOKS);
  return DEFAULT_PR_ACTION_HOOKS;
}

export function subscribePrActionHooks(onChange: (hooks: PrActionHookConfig[]) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = () => onChange(loadPrActionHooks());
  window.addEventListener(CHANGE_EVENT, handler);
  window.addEventListener('storage', handler);
  return () => {
    window.removeEventListener(CHANGE_EVENT, handler);
    window.removeEventListener('storage', handler);
  };
}

export function renderPrHookPrompt(hook: PrActionHookConfig, pr: LivePrItem): string {
  const vars: Record<string, string> = {
    repo: pr.repo,
    org: pr.org,
    number: String(pr.number),
    title: pr.title,
    url: pr.url,
    author: pr.author,
    head_ref: pr.head_ref,
    base_ref: pr.base_ref || 'main',
    additions: String(pr.additions),
    deletions: String(pr.deletions),
    ci_summary: pr.ci_summary,
    unresolved_threads: String(pr.unresolved_threads),
  };
  return hook.promptTemplate.replace(/\{\{(\w+)\}\}/g, (_, key: string) => vars[key] ?? '');
}
