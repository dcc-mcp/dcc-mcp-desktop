import { Component, type ErrorInfo, type ReactNode } from 'react';
import { openExternalUrl } from '../api/workbenchCommands';
import { getBundledAppVersion } from '../services/showcaseRegistry';
import { logTelemetry } from '../lib/telemetryLogger';

const GITHUB_ISSUES_NEW_URL = 'https://github.com/dcc-mcp/dcc-mcp-desktop/issues/new';

/**
 * Redacts local OS username segments in file paths so crash reports submitted to
 * public GitHub Issues never leak personal machine usernames.
 */
export function sanitizeDiagnosticsText(raw: string): string {
  return raw
    .replace(/([A-Za-z]:\\Users\\)[^\\\s]+/gi, '$1<user>')
    .replace(/(\/Users\/|\/home\/)[^/\s]+/g, '$1<user>');
}

/**
 * Builds a pre-filled GitHub Issue creation URL for 1-click user crash reporting.
 * Caps body length to stay well below browser / Windows ShellExecute URL limits.
 */
export function buildGitHubIssueUrl(params: {
  surface: string;
  version: string;
  error: Pick<Error, 'name' | 'message' | 'stack'>;
  componentStack?: string;
  userAgent?: string;
  timestamp?: string;
}): string {
  const { surface, version, error, componentStack = '', userAgent = '', timestamp } = params;
  const cleanMessage = sanitizeDiagnosticsText(error.message || 'Unknown render error').replace(
    /\s+/g,
    ' ',
  );
  const shortTitle = `[Crash][v${version}][${surface}] ${error.name}: ${cleanMessage.slice(0, 96)}`;

  const cleanStack = sanitizeDiagnosticsText(error.stack || '').slice(0, 1400);
  const cleanComponentStack = sanitizeDiagnosticsText(componentStack).slice(0, 900);

  const bodyLines = [
    '### Crash Diagnostics (Auto-filled by DCC Buddy)',
    '',
    `- **App Version**: \`v${version}\``,
    `- **Surface**: \`${surface}\``,
    `- **Time (UTC)**: \`${timestamp ?? new Date().toISOString()}\``,
    userAgent ? `- **User-Agent**: \`${userAgent.slice(0, 160)}\`` : '',
    '',
    '### Error',
    '```text',
    `${error.name}: ${cleanMessage}`,
    '```',
    cleanStack ? '\n### Stack Trace\n```text\n' + cleanStack + '\n```' : '',
    cleanComponentStack
      ? '\n### Component Stack\n```text\n' + cleanComponentStack + '\n```'
      : '',
    '',
    '### What were you doing right before this happened?',
    '<!-- Optional: describe the button you clicked or view you switched to -->',
    '',
  ]
    .filter((line) => line !== '')
    .join('\n');

  const query = new URLSearchParams({
    labels: 'bug,crash-report',
    title: shortTitle,
    body: bodyLines.slice(0, 3800),
  });
  return `${GITHUB_ISSUES_NEW_URL}?${query.toString()}`;
}

interface RootErrorBoundaryProps {
  surface?: string;
  children?: ReactNode;
}

interface RootErrorBoundaryState {
  error: Error | null;
  componentStack: string;
  copied: boolean;
}

interface BoundaryCopy {
  title: string;
  description: string;
  copy: string;
  copied: string;
  reportIssue: string;
  retry: string;
  reload: string;
}

const BOUNDARY_COPY: Record<'en' | 'zh' | 'ja', BoundaryCopy> = {
  en: {
    title: 'Render error intercepted to prevent a blank screen',
    description:
      'An unhandled UI or reconnect state error occurred. You can report it on GitHub in one click, retry rendering, or reload the workbench.',
    copy: 'Copy diagnostics',
    copied: 'Diagnostics copied',
    reportIssue: 'Report on GitHub',
    retry: 'Retry render',
    reload: 'Reload UI',
  },
  zh: {
    title: '界面渲染异常，已自动拦截以防黑屏',
    description:
      '后端服务或组件状态在切换/断联过程中触发了未捕获错误。可一键提交 GitHub Issue 反馈（已自动脱敏本机路径），或尝试恢复渲染。',
    copy: '复制诊断信息',
    copied: '已复制诊断信息',
    reportIssue: '一键提 GitHub Issue',
    retry: '尝试恢复渲染',
    reload: '重新加载界面',
  },
  ja: {
    title: '描画エラーを捕捉し、黒画面を防止しました',
    description:
      '接続切り替えや状態更新中に未処理エラーが発生しました。ワンクリックで GitHub Issue を報告するか、再描画・再読み込みを試してください。',
    copy: '診断情報をコピー',
    copied: '診断情報をコピーしました',
    reportIssue: 'GitHub Issue を報告',
    retry: '描画を再試行',
    reload: '画面を再読み込み',
  },
};

function resolveBoundaryCopy(): BoundaryCopy {
  try {
    const raw =
      (typeof document !== 'undefined' && document.documentElement?.lang) ||
      (typeof window !== 'undefined' && window.localStorage?.getItem('dcc_locale')) ||
      (typeof navigator !== 'undefined' && navigator.language) ||
      'en';
    const lower = raw.toLowerCase();
    if (lower.startsWith('zh')) return BOUNDARY_COPY.zh;
    if (lower.startsWith('ja')) return BOUNDARY_COPY.ja;
  } catch {
    // Fallback to English copy when DOM or storage is unavailable.
  }
  return BOUNDARY_COPY.en;
}

/**
 * Top-level React error boundary preventing unhandled render exceptions or
 * malformed disconnect snapshots from unmounting `#root` into an empty dark
 * canvas.
 */
export class RootErrorBoundary extends Component<RootErrorBoundaryProps, RootErrorBoundaryState> {
  state: RootErrorBoundaryState = {
    error: null,
    componentStack: '',
    copied: false,
  };

  static getDerivedStateFromError(error: Error): Partial<RootErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    logTelemetry({ category: 'error', action: 'render.failed', ok: false });
    const stack = info.componentStack?.trim() ?? '';
    this.setState({ componentStack: stack });
    console.error('[RootErrorBoundary] Unhandled render exception', {
      surface: this.props.surface ?? 'main',
      message: error.message,
      stack: error.stack,
      componentStack: stack,
    });
  }

  private handleReset = () => {
    this.setState({ error: null, componentStack: '', copied: false });
  };

  private handleReload = () => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  private handleCopyDiagnostics = async () => {
    const { error, componentStack } = this.state;
    if (!error) return;
    const report = sanitizeDiagnosticsText(
      [
        `Version: v${getBundledAppVersion()}`,
        `Surface: ${this.props.surface ?? 'main'}`,
        `Time: ${new Date().toISOString()}`,
        `Error: ${error.name}: ${error.message}`,
        error.stack ? `\nStack:\n${error.stack}` : '',
        componentStack ? `\nComponent Stack:\n${componentStack}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    );
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(report);
        this.setState({ copied: true });
      }
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  private handleReportGitHubIssue = async () => {
    const { error, componentStack } = this.state;
    if (!error) return;
    // Also copy full sanitized report to clipboard in case user wants to attach full traces.
    await this.handleCopyDiagnostics();
    const issueUrl = buildGitHubIssueUrl({
      surface: this.props.surface ?? 'main',
      version: getBundledAppVersion(),
      error,
      componentStack,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
    });
    try {
      await openExternalUrl(issueUrl);
    } catch {
      if (typeof window !== 'undefined') {
        window.open(issueUrl, '_blank', 'noopener,noreferrer');
      }
    }
  };

  render() {
    const { error, componentStack, copied } = this.state;
    if (!error) {
      return this.props.children;
    }

    const copy = resolveBoundaryCopy();
    const compact = this.props.surface === 'pet';

    return (
      <div
        role="alert"
        data-testid="root-error-boundary"
        className={`flex h-full w-full overflow-auto bg-[var(--dcc-canvas)] text-[var(--dcc-text)] ${
          compact ? 'items-start justify-center p-2' : 'items-center justify-center p-6'
        }`}
      >
        <div
          className={`w-full rounded-[14px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] shadow-lg ${
            compact ? 'max-w-full p-2.5' : 'max-w-[520px] p-5'
          }`}
        >
          <div className={`flex items-start ${compact ? 'gap-2' : 'gap-3'}`}>
            <span
              aria-hidden="true"
              className={`mt-0.5 inline-flex shrink-0 items-center justify-center rounded-full border border-[var(--dcc-failed)] font-semibold text-[var(--dcc-failed)] ${
                compact ? 'h-5 w-5 text-[11px]' : 'h-7 w-7 text-[13px]'
              }`}
            >
              !
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <h1
                className={`m-0 font-semibold text-[var(--dcc-text)] ${
                  compact ? 'text-[12px] leading-snug' : 'text-[15px]'
                }`}
              >
                {copy.title}
              </h1>
              {!compact && (
                <p className="m-0 text-[12.5px] leading-[1.55] text-[var(--dcc-secondary)]">
                  {copy.description}
                </p>
              )}
            </div>
          </div>

          <pre
            className={`overflow-auto rounded-[10px] border border-[var(--dcc-divider)] bg-[var(--dcc-inset)] font-mono text-[var(--dcc-failed)] whitespace-pre-wrap break-words ${
              compact
                ? 'mt-2 max-h-[58px] p-2 text-[10px] leading-[1.35]'
                : 'mt-3 max-h-[160px] p-3 text-[11.5px] leading-[1.5]'
            }`}
          >
            {error.name}: {error.message}
            {componentStack ? `\n${componentStack}` : ''}
          </pre>

          <div
            className={`flex flex-wrap items-center justify-end ${
              compact ? 'mt-2 gap-1.5' : 'mt-4 gap-2'
            }`}
          >
            {!compact && (
              <>
                <button
                  type="button"
                  data-testid="root-error-boundary-copy"
                  onClick={() => void this.handleCopyDiagnostics()}
                  className="inline-flex h-[32px] shrink-0 items-center whitespace-nowrap rounded-full border border-[var(--dcc-divider)] bg-transparent px-3 text-[12px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                >
                  {copied ? copy.copied : copy.copy}
                </button>
                <button
                  type="button"
                  data-testid="root-error-boundary-report-issue"
                  onClick={() => void this.handleReportGitHubIssue()}
                  className="inline-flex h-[32px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-3 text-[12px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                >
                  <span>{copy.reportIssue}</span>
                  <span aria-hidden="true">↗</span>
                </button>
              </>
            )}
            <button
              type="button"
              data-testid="root-error-boundary-retry"
              onClick={this.handleReset}
              className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-elevated)] font-medium text-[var(--dcc-text)] hover:opacity-90 ${
                compact ? 'h-[26px] px-2.5 text-[11px]' : 'h-[32px] px-3.5 text-[12px]'
              }`}
            >
              {copy.retry}
            </button>
            <button
              type="button"
              data-testid="root-error-boundary-reload"
              onClick={this.handleReload}
              className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90 ${
                compact ? 'h-[26px] px-2.5 text-[11px]' : 'h-[32px] px-3.5 text-[12px]'
              }`}
            >
              {copy.reload}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
