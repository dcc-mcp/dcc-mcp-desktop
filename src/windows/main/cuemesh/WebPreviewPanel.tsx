import { ArrowRight, ExternalLink, Globe2 } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  parseWebPreviewAddress,
  type WebPreviewAgentContext,
  type WebPreviewAskAgent,
} from './webPreviewContext';
import './WebPreviewPanel.css';

type AskState = 'idle' | 'confirming' | 'sending' | 'sent' | 'error';

export interface WebPreviewPanelProps {
  onAskAgent?: WebPreviewAskAgent;
}

export default function WebPreviewPanel({ onAskAgent }: WebPreviewPanelProps) {
  const [address, setAddress] = useState('');
  const [page, setPage] = useState('');
  const [askContext, setAskContext] = useState<WebPreviewAgentContext>();
  const [error, setError] = useState('');
  const [askOpen, setAskOpen] = useState(false);
  const [askState, setAskState] = useState<AskState>('idle');
  const [askNotice, setAskNotice] = useState('');
  const abortRef = useRef<AbortController | undefined>(undefined);
  const panelId = `web-preview-agent-${useId().replaceAll(':', '')}`;

  useEffect(() => () => abortRef.current?.abort(), []);

  function cancelAsk() {
    abortRef.current?.abort();
    abortRef.current = undefined;
    setAskOpen(false);
    setAskState('idle');
    setAskNotice('');
  }

  function navigate(event: FormEvent) {
    event.preventDefault();
    cancelAsk();
    const result = parseWebPreviewAddress(address);
    if (result.ok === false) {
      setError(result.message);
      return;
    }
    setAddress(result.previewUrl);
    setPage(result.previewUrl);
    setAskContext(result.context);
    setError('');
  }

  async function askAgent(event: FormEvent) {
    event.preventDefault();
    if (!askContext || !onAskAgent || askState === 'sending') return;

    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;
    setAskState('sending');
    setAskNotice('');

    try {
      await onAskAgent(askContext, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setAskOpen(false);
      setAskState('sent');
      setAskNotice('地址已加入当前会话输入框，请检查后发送。');
    } catch {
      if (controller.signal.aborted) return;
      setAskState('error');
      setAskNotice('地址上下文未能交给当前 Agent，请重试。');
    } finally {
      if (abortRef.current === controller) abortRef.current = undefined;
    }
  }

  const askAvailable = Boolean(page && askContext && onAskAgent);
  const redacted = askContext && (askContext.redaction.query || askContext.redaction.fragment);

  return <div className="cm-preview-body">
    <form className="cm-address" onSubmit={navigate}>
      <input aria-label="预览网址" value={address} onChange={(event) => {
        cancelAsk();
        setAddress(event.target.value);
      }} placeholder="https://…" />
      <button type="submit" title="打开网页" aria-label="打开网页" className="cm-icon"><ArrowRight size={16} /></button>
    </form>
    {error && <p role="alert" className="cm-error">{error}</p>}
    {page ? <>
      <iframe key={page} title="网页预览" sandbox="allow-scripts" referrerPolicy="no-referrer" src={page} className="cm-frame" />
      <div className="cm-preview-actions">
        <a className="cm-quiet-link" target="_blank" rel="noopener noreferrer" href={page}><ExternalLink size={13} />在浏览器打开</a>
        <button type="button" className="cm-preview-agent-action" aria-label="询问 Agent"
          aria-expanded={askAvailable ? askOpen : undefined} aria-controls={askAvailable ? panelId : undefined}
          disabled={!askAvailable || askState === 'sending'}
          onClick={() => {
            if (askOpen) cancelAsk();
            else {
              setAskOpen(true);
              setAskState('confirming');
              setAskNotice('');
            }
          }}><Globe2 size={13} />询问 Agent</button>
      </div>
      {!onAskAgent && <p className="cm-preview-agent-unavailable" role="status">
        当前工作区尚未提供会话回调，因此不能询问 Agent。
      </p>}
      {askOpen && askContext && onAskAgent && <form id={panelId} className="cm-preview-agent-panel"
        aria-label="确认询问 Agent" onSubmit={(event) => void askAgent(event)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            cancelAsk();
          }
        }}>
        <div className="cm-preview-agent-copy">
          <strong>询问 Agent</strong>
          <span>仅将你在地址栏输入的地址加入输入框；不会读取网页内容。</span>
        </div>
        <code>{askContext.address}</code>
        {redacted && <p role="status">共享副本已移除查询参数和页面锚点。</p>}
        <p>此预览无法提供页内导航后的地址、页面标题、元素信息或截图。</p>
        <div className="cm-preview-agent-confirm">
          <button type="button" onClick={cancelAsk}>取消</button>
          <button type="submit" className="cm-primary" disabled={askState === 'sending'}>
            {askState === 'sending' ? '正在加入输入框…' : '加入输入框'}
          </button>
        </div>
      </form>}
    </> : <div className="cm-inspector-empty"><Globe2 size={26} /><p>在这里打开参考网页或本地 Web 服务。</p></div>}
    {askNotice && <p className="cm-preview-agent-notice" role={askState === 'error' ? 'alert' : 'status'}>{askNotice}</p>}
  </div>;
}
