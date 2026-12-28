import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Code2, Eye, FileCode2, FolderOpen, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { WORKSPACE_HTML_CHANGED, workspaceHtmlReader, type HtmlReader } from '../api/workspaceHtmlPreview';
import { HTML_PREVIEW_REFERRER_POLICY } from '../lib/htmlPreviewSandbox';
import { hasInlineHtml, prepareLocalHtml, readInlineHtml, readLocalHtml, type LocalHtmlDocument } from '../lib/localHtmlPreview';
import type { LoadedWorkspaceFile } from '../types/workbench';

type Input = { file: File } | { data: string } | { workspace: HtmlReader } | { text: string };
type Preview =
  | { phase: 'loading'; input: Input }
  | { phase: 'failed'; input: Input; message: string }
  | { phase: 'ready'; input: Input; source: string; document?: LocalHtmlDocument; showSource: boolean };

const action = 'inline-flex min-h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 text-[12px] font-medium text-[var(--dcc-secondary)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dcc-link)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]';
const primary = 'inline-flex min-h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md bg-[var(--dcc-ink-btn)] px-3 text-[13px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90 active:opacity-80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dcc-link)] [@media(pointer:coarse)]:min-h-[44px]';

function readError(error: unknown) {
  switch (error instanceof Error && error.message) {
    case 'extension': return '请选择扩展名为 .html 或 .htm 的文件。';
    case 'size': return '文件超过 2 MiB，请选择更小的 HTML 文件。';
    case 'complexity': return '页面结构过于复杂，请选择精简后的 HTML 文件。';
    case 'content': return '未找到可读取的 HTML 内容，请检查文件或选择其他文件。';
    case WORKSPACE_HTML_CHANGED: return '工作区中的 HTML 文件已更新，请重新打开该文件以加载最新版本。';
    default: return '读取失败。请检查文件是否可用，并确认它使用 UTF-8 编码。';
  }
}

function ReportFrame({ name, page }: { name: string; page: LocalHtmlDocument }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [width, setWidth] = useState(640);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element || typeof page !== 'function') return;
    // Measure only the outer box. Neither side can access the other's document.
    const resize = () => {
      if (element.clientWidth > 0) setWidth(element.clientWidth);
    };
    resize();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [page]);
  const srcDoc = useMemo(() => typeof page === 'function' ? page(width) : page, [page, width]);
  return <iframe ref={frame} title={name} sandbox="" referrerPolicy={HTML_PREVIEW_REFERRER_POLICY}
    srcDoc={srcDoc} className="min-h-0 w-full flex-1 border-0 bg-[var(--dcc-canvas)]" />;
}

/** A local selection belongs to this pane only. Never store it on the workspace file or tab. */
export function LocalHtmlPreview({ file, studioOrigin, reason }: {
  file: LoadedWorkspaceFile;
  studioOrigin: string;
  reason: 'empty' | 'unsafe-url';
}) {
  const picker = useRef<HTMLInputElement>(null);
  const workspace = reason === 'empty' ? workspaceHtmlReader(file, studioOrigin) : undefined;
  const activeRead = useRef<AbortController | undefined>(undefined);
  const [preview, setPreview] = useState<Preview>();
  const close = () => {
    activeRead.current?.abort();
    setPreview(undefined);
  };

  const load = useCallback(async (input: Input) => {
    activeRead.current?.abort();
    const controller = new AbortController();
    activeRead.current = controller;
    const { signal } = controller;
    setPreview({ phase: 'loading', input });
    try {
      if ('text' in input) {
        setPreview({ phase: 'ready', input, source: input.text, document: undefined, showSource: true });
        return;
      }
      const source = 'workspace' in input ? await input.workspace.read(signal)
        : 'file' in input ? await readLocalHtml(input.file) : readInlineHtml(input.data);
      if (signal.aborted) return;
      const document = await prepareLocalHtml(source);
      if (signal.aborted) return;
      if ('workspace' in input && !input.workspace.current()) {
        setPreview(undefined);
        return;
      }
      setPreview({ phase: 'ready', input, source, document, showSource: !document });
    } catch (error) {
      if (!signal.aborted) setPreview({ phase: 'failed', input, message: readError(error) });
    }
  }, []);

  useLayoutEffect(() => {
    setPreview(undefined);
    let mounted = true;
    // Consume an explicit open only once, even under StrictMode's setup/cleanup replay.
    if (workspace?.pending) queueMicrotask(() => {
      if (mounted && workspace.pending) void load({ workspace });
    });
    return () => {
      mounted = false;
      activeRead.current?.abort();
    };
  }, [file, file.mediaUrl, workspace, load]);

  function choose(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (selected) return load({ file: selected });
  }

  const openPicker = () => picker.current?.click();
  const name = preview && 'file' in preview.input ? preview.input.file.name : file.name;
  const inline = [file.mediaUrl, file.content].find(hasInlineHtml);
  const sourceLabel = preview?.phase === 'ready' && preview.showSource ? '只读预览' : '查看源码';

  return (
    <section aria-label="HTML 本地预览" className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--dcc-canvas)]">
      <input hidden type="file" accept=".html,.htm" ref={picker} onChange={choose} />
      <header className="flex min-h-[44px] shrink-0 items-center gap-1 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-2">
        <FileCode2 aria-hidden size={16} className="shrink-0 text-[var(--dcc-muted)]" />
        <span title={name} className="min-w-0 flex-1 truncate text-[13px] font-semibold text-[var(--dcc-text)]">{name}</span>
        {preview?.phase === 'ready' && <>
          {preview.document && <button type="button" data-testid="html-preview-source" className={action} title={sourceLabel}
            onClick={() => setPreview({ ...preview, showSource: !preview.showSource })}>
            {preview.showSource ? <Eye aria-hidden size={15} /> : <Code2 aria-hidden size={15} />}
            {sourceLabel}
          </button>}
          <button type="button" data-testid="html-preview-refresh" className={action} title="重新读取" aria-label="重新读取"
            onClick={() => load(preview.input)}><RefreshCw aria-hidden size={15} /></button>
          <button type="button" data-testid="html-preview-choose" className={action} title="更换本地文件" aria-label="更换本地文件"
            onClick={openPicker}><FolderOpen aria-hidden size={15} /></button>
        </>}
        {preview && <button type="button" data-testid="html-preview-close" className={action} title="关闭本地预览" aria-label="关闭本地预览"
          onClick={close}><X aria-hidden size={16} /></button>}
      </header>
      {preview?.phase === 'ready' ? <>
        <div data-testid="html-sandbox-badge" className="flex shrink-0 items-center gap-2 border-b border-[var(--dcc-divider)] px-3 py-2 text-[12px] leading-4 text-[var(--dcc-secondary)]">
          <ShieldCheck aria-hidden size={14} className="shrink-0 text-[var(--dcc-success)]" />
          {!preview.document ? '没有可显示的静态内容，已切换至源码' :
            preview.showSource ? '原始源码 · 仅显示文本' : '离线只读 · 脚本和外部资源已停用'}
        </div>
        {preview.showSource ? (
          <pre className="dcc-scroll-thin m-0 min-h-0 min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap bg-[var(--dcc-code-block)] p-3 font-mono-tabular text-[12px] leading-5 text-[var(--dcc-text)] [overflow-wrap:anywhere]">
            {preview.source}
          </pre>
        ) : (
          preview.document && <ReportFrame name={name} page={preview.document} />
        )}
      </> : (
        <div data-testid="html-preview-blocked" className="dcc-scroll-thin flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6">
          <div className="m-auto flex w-full max-w-[360px] flex-col items-start gap-3 text-[13px] leading-5 text-[var(--dcc-secondary)]">
            {preview?.phase === 'loading' ? <p role="status">正在读取 HTML…</p> : <>
              <ShieldCheck aria-hidden size={22} className="text-[var(--dcc-muted)]" />
              <h3 className="text-[14px] font-semibold text-[var(--dcc-text)]">
                {reason === 'unsafe-url' ? '已拦截不安全的 HTML 预览链接' : '当前没有可预览的 HTML 内容'}
              </h3>
              <p>选择本机文件查看静态页面或源码。文件不会上传，预览不会运行脚本或加载外部资源。</p>
              {preview?.phase === 'failed' && <p role="alert" className="text-[var(--dcc-failed)]">{preview.message}</p>}
            </>}
            <button type="button" data-testid="html-preview-choose" className={primary} onClick={openPicker}>
              <FolderOpen aria-hidden size={16} />选择本地 HTML 文件
            </button>
            {preview?.phase === 'failed'
              ? <button type="button" className={action} data-testid="html-preview-retry"
                  onClick={() => load(preview.input)}><RefreshCw aria-hidden size={14} />重新读取</button>
              : !preview && workspace ? <button type="button" className={action} data-testid="html-preview-retry"
                  onClick={() => load({ workspace })}><RefreshCw aria-hidden size={14} />重新读取工作区 HTML</button>
              : !preview && inline && <button type="button" className={action} data-testid="html-preview-inline"
                  onClick={() => load({ data: inline })}>只读查看内嵌 HTML</button>}
            {!preview && !inline && !workspace && file.content && (
              <button type="button" className={action} data-testid="html-preview-raw-source"
                onClick={() => load({ text: file.content! })}>
                <Code2 aria-hidden size={14} />查看源码
              </button>
            )}
            <p className="text-[12px] leading-4 text-[var(--dcc-muted)]">.html / .htm · UTF-8 · 最大 2 MiB</p>
          </div>
        </div>
      )}
    </section>
  );
}
