import { ArrowRight, ExternalLink, Files, FileText, Globe2, Workflow } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { LiveUnrealCanvas } from '../../../api/liveCanvas';
import { UnrealCanvasPreview } from './LiveDccCanvas';

export function WebPreview() {
  const [address, setAddress] = useState('');
  const [page, setPage] = useState('');
  const [error, setError] = useState('');
  function navigate(event: FormEvent) {
    event.preventDefault();
    try {
      const url = new URL(address.trim());
      const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
      if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) || url.username || url.password) {
        throw new Error();
      }
      setAddress(url.href);
      setPage(url.href);
      setError('');
    } catch {
      setError('请输入 HTTPS 或本机 HTTP 地址。');
    }
  }
  return <div className="cm-preview-body">
    <form className="cm-address" onSubmit={navigate}>
      <input aria-label="预览网址" value={address} onChange={(event) => setAddress(event.target.value)} placeholder="https://…" />
      <button type="submit" title="打开网页" aria-label="打开网页" className="cm-icon"><ArrowRight size={16} /></button>
    </form>
    {error && <p role="alert" className="cm-error">{error}</p>}
    {page ? <>
      <iframe key={page} title="网页预览" sandbox="allow-scripts" referrerPolicy="no-referrer" src={page} className="cm-frame" />
      <a className="cm-quiet-link" target="_blank" rel="noopener noreferrer" href={page}><ExternalLink size={13} />在浏览器打开</a>
    </> : <div className="cm-inspector-empty"><Globe2 size={26} /><p>在这里打开参考网页或本地 Web 服务。</p></div>}
  </div>;
}

export function FilePreview() {
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<{ url?: string; text?: string }>();
  useEffect(() => {
    setPreview(undefined);
    if (!file) return;
    if (file.type.startsWith('image/') || file.type.startsWith('video/')) {
      const url = URL.createObjectURL(file);
      setPreview({ url });
      return () => URL.revokeObjectURL(url);
    }
    let active = true;
    void file.slice(0, 256 * 1024).text().then((text) => { if (active) setPreview({ text }); })
      .catch(() => { if (active) setPreview({ text: '无法读取文件。' }); });
    return () => { active = false; };
  }, [file]);
  return <div className="cm-preview-body">
    <label className="cm-file-pick"><Files size={15} />选择本地文件
      <input type="file" accept="image/*,video/*,.txt,.md,.json,.log" onChange={(event) => setFile(event.target.files?.[0])} />
    </label>
    {file && <div className="cm-object-label" title={file.name}>{file.name}</div>}
    {file && preview?.url && (file.type.startsWith('image/')
      ? <img className="cm-render" src={preview.url} alt={file.name} />
      : <video className="cm-render" src={preview.url} controls />)}
    {preview?.text !== undefined && <pre className="cm-file-text">{preview.text}</pre>}
    {!file && <div className="cm-inspector-empty"><Files size={26} /><p>预览图片、视频或文本。</p></div>}
  </div>;
}

export function WorkspacePreview({ liveUnreal }: { liveUnreal?: LiveUnrealCanvas }) {
  const liveUnrealKey = liveUnreal && `${liveUnreal.instanceId}:${liveUnreal.graph.document_id}`;
  const [tab, setTab] = useState<'web' | 'file' | 'canvas'>(liveUnrealKey ? 'canvas' : 'file');
  useEffect(() => {
    if (liveUnrealKey) setTab('canvas');
  }, [liveUnrealKey]);
  return <aside className="cm-inspector" aria-label="工作区预览">
    <nav className="cm-inspector-tabs" aria-label="预览页">
      {(liveUnreal || tab === 'canvas') && <button type="button" aria-pressed={tab === 'canvas'}
        onClick={() => setTab('canvas')}><Workflow size={14} aria-hidden />画布</button>}
      <button type="button" aria-pressed={tab === 'file'} onClick={() => setTab('file')}><FileText size={14} aria-hidden />页面</button>
      <button type="button" aria-pressed={tab === 'web'} onClick={() => setTab('web')}><Globe2 size={14} aria-hidden />浏览器</button>
    </nav>
    <div hidden={tab !== 'file'} className="cm-preview-slot"><FilePreview /></div>
    <div hidden={tab !== 'web'} className="cm-preview-slot"><WebPreview /></div>
    {tab === 'canvas' && (liveUnreal ? <UnrealCanvasPreview canvas={liveUnreal} />
      : <div className="cm-inspector-empty">等待 Unreal Canvas 打开画布。</div>)}
  </aside>;
}
