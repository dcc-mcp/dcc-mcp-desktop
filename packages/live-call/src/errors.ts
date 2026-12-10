/**
 * Turn whatever `invoke` rejected with into a sentence a person can act on.
 *
 * The Rust side returns `{ code, message }` for live-call failures. Reading
 * only `.message` used to show `[object Object]`, and Tauri wraps some errors
 * as a bare string, so both shapes are handled here.
 */

export interface LiveCallErrorShape {
  code?: string;
  message?: string;
}

const ACTIONABLE: Record<string, string> = {
  auth_required: '请先登录 Codex（ChatGPT 账号）后再使用实时语音。',
  provider_misconfigured:
    'Codex 后端被本地网关接管，该网关没有实时语音端点。请改回 openai，或在 CueMesh 侧配置语音 provider。',
  custom_endpoint_configured: '检测到自定义 Codex 语音端点，请先移除。',
  timeout: '接通超时，请重试。',
  bad_offer: '浏览器没有生成有效的通话请求，请检查麦克风权限。',
  thread_failed: '无法创建通话线程，请确认 Codex 版本。',
  process_exited: 'Codex 语音进程已退出，请检查 Codex 安装与登录状态。',
};

export function isLiveCallError(value: unknown): value is LiveCallErrorShape {
  return (
    typeof value === 'object' &&
    value !== null &&
    ('code' in value || 'message' in value) &&
    !('name' in value && (value as { name?: unknown }).name === 'Error')
  );
}

/** Prefer the backend's own wording; fall back to a known code, then to raw text. */
export function describeLiveCallError(error: unknown): string {
  if (typeof error === 'string') {
    return error.trim() || '实时语音失败';
  }

  if (error instanceof Error) {
    return error.message || '实时语音失败';
  }

  if (isLiveCallError(error)) {
    const message = typeof error.message === 'string' ? error.message.trim() : '';
    if (message && message !== '[object Object]') return message;
    const code = typeof error.code === 'string' ? error.code : '';
    if (code && ACTIONABLE[code]) return ACTIONABLE[code];
    if (code) return `实时语音失败（${code}）`;
  }

  return '实时语音失败';
}
