import { Component, type ErrorInfo, type ReactNode } from 'react';

interface RootErrorBoundaryProps {
  surface?: string;
  children?: ReactNode;
}

interface RootErrorBoundaryState {
  error: Error | null;
  componentStack: string;
  copied: boolean;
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
    const report = [
      `Surface: ${this.props.surface ?? 'main'}`,
      `Time: ${new Date().toISOString()}`,
      `Error: ${error.name}: ${error.message}`,
      error.stack ? `\nStack:\n${error.stack}` : '',
      componentStack ? `\nComponent Stack:\n${componentStack}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(report);
        this.setState({ copied: true });
      }
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  render() {
    const { error, componentStack, copied } = this.state;
    if (!error) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        data-testid="root-error-boundary"
        className="flex h-full w-full items-center justify-center bg-[var(--dcc-canvas)] p-6 text-[var(--dcc-text)]"
      >
        <div className="w-full max-w-[520px] rounded-[14px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-5 shadow-lg">
          <div className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--dcc-failed)] text-[13px] font-semibold text-[var(--dcc-failed)]"
            >
              !
            </span>
            <div className="min-w-0 flex-1 space-y-1.5">
              <h1 className="m-0 text-[15px] font-semibold text-[var(--dcc-text)]">
                界面渲染异常，已自动拦截以防黑屏
              </h1>
              <p className="m-0 text-[12.5px] leading-[1.55] text-[var(--dcc-secondary)]">
                后端服务或组件状态在切换/断联过程中触发了未捕获错误。可直接尝试恢复渲染或重新加载工作台。
              </p>
            </div>
          </div>

          <pre className="mt-3 max-h-[160px] overflow-auto rounded-[10px] border border-[var(--dcc-divider)] bg-[var(--dcc-inset)] p-3 font-mono text-[11.5px] leading-[1.5] text-[var(--dcc-failed)] whitespace-pre-wrap break-words">
            {error.name}: {error.message}
            {componentStack ? `\n${componentStack}` : ''}
          </pre>

          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => void this.handleCopyDiagnostics()}
              className="inline-flex h-[32px] shrink-0 items-center whitespace-nowrap rounded-full border border-[var(--dcc-divider)] bg-transparent px-3 text-[12px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
            >
              {copied ? '已复制诊断信息' : '复制诊断信息'}
            </button>
            <button
              type="button"
              onClick={this.handleReset}
              className="inline-flex h-[32px] shrink-0 items-center whitespace-nowrap rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-elevated)] px-3.5 text-[12px] font-medium text-[var(--dcc-text)] hover:opacity-90"
            >
              尝试恢复渲染
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex h-[32px] shrink-0 items-center whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-3.5 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
            >
              重新加载界面
            </button>
          </div>
        </div>
      </div>
    );
  }
}
