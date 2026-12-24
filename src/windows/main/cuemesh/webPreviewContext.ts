export const WEB_PREVIEW_AGENT_CONTEXT_SCHEMA = 'dcc-mcp.web-preview-address/v1' as const;

export interface WebPreviewAgentContext {
  readonly schema: typeof WEB_PREVIEW_AGENT_CONTEXT_SCHEMA;
  readonly kind: 'web_preview_address';
  readonly source: 'user_entered_address';
  readonly address: string;
  readonly origin: string;
  readonly path: string;
  readonly redaction: {
    readonly query: boolean;
    readonly fragment: boolean;
  };
  readonly unavailable: {
    readonly live_navigation: true;
    readonly page_title: true;
    readonly elements: true;
    readonly screenshot: true;
  };
}

export interface WebPreviewAskOptions {
  readonly signal: AbortSignal;
}

export type WebPreviewAskAgent = (
  context: WebPreviewAgentContext,
  options: WebPreviewAskOptions,
) => void | Promise<void>;

export type WebPreviewAddressResult =
  | {
      readonly ok: true;
      readonly previewUrl: string;
      readonly context: WebPreviewAgentContext;
    }
  | {
      readonly ok: false;
      readonly reason: 'invalid' | 'credentials' | 'unsupported_protocol';
      readonly message: string;
    };

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);

export function parseWebPreviewAddress(input: string): WebPreviewAddressResult {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return failure('invalid', '请输入有效的 HTTPS 或本机 HTTP 地址。');
  }

  if (url.username || url.password) {
    return failure('credentials', '地址不能包含用户名或密码。请移除凭据后重试。');
  }

  const localHttp = url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !localHttp) {
    return failure('unsupported_protocol', '请输入 HTTPS 或本机 HTTP 地址。');
  }

  const previewUrl = url.href;
  const redaction = Object.freeze({
    query: Boolean(url.search) || input.includes('?'),
    fragment: Boolean(url.hash) || input.includes('#'),
  });

  url.search = '';
  url.hash = '';

  const context: WebPreviewAgentContext = Object.freeze({
    schema: WEB_PREVIEW_AGENT_CONTEXT_SCHEMA,
    kind: 'web_preview_address',
    source: 'user_entered_address',
    address: url.href,
    origin: url.origin,
    path: url.pathname,
    redaction,
    unavailable: Object.freeze({
      live_navigation: true,
      page_title: true,
      elements: true,
      screenshot: true,
    }),
  });

  return Object.freeze({ ok: true, previewUrl, context });
}

function failure(
  reason: Extract<WebPreviewAddressResult, { ok: false }>['reason'],
  message: string,
): WebPreviewAddressResult {
  return Object.freeze({ ok: false, reason, message });
}
