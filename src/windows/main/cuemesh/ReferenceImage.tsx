import { sessionImageIds, sessionPictures, type SessionImage } from '../../../lib/conversationMedia';
import { attachmentName, imageSelectionLimit, isRasterSelection, localSelection, readSelection } from '../../../lib/chatAttachments';
import { ImageDownload } from '../../../components/chat/ChatAttachments';
import { ImagePlus, X } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { read, type Connection } from './client';

const ConversationGallery = lazy(() => import('../../../components/ConversationGallery')
  .then(module => ({ default: module.ConversationGallery })));

const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];

export async function readReference(file: File) {
  const ref = localSelection(file, 'reference');
  if (isRasterSelection(ref)) {
    const result = await readSelection(ref).catch(() => undefined);
    if (result && 'base64Data' in result) return result;
  }
  throw new Error('Invalid reference image');
}

export function ReferencePicker({ file, locked, capability, onChange, onError }: {
  file?: File; locked: boolean; capability: 'supported' | 'unsupported' | 'unknown'; onChange: (file?: File) => void; onError: (reason: string) => void;
}) {
  const [preview, setPreview] = useState<{ file: File; src: string }>();
  useEffect(() => {
    if (!(file instanceof Blob)) return;
    const src = URL.createObjectURL(file);
    setPreview({ file, src });
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return <span className="cm-run-controls">
    <label className="cm-run-option cm-reference-picker" title={capability === 'unknown' ? '该 Agent 的图片能力尚未确认，后续消息需要重新添加参考图。' : undefined}>
      <ImagePlus size={14} aria-hidden /> {capability === 'unknown' ? '添加参考图（能力未确认）' : capability === 'unsupported' ? '当前 Agent 不支持参考图' : '添加参考图'}
      <input type="file" accept={imageTypes.join(',')} aria-label="添加参考图" disabled={locked || capability === 'unsupported'}
        onChange={({ currentTarget }) => {
          const selected = currentTarget.files?.[0];
          currentTarget.value = '';
          if (!selected) return;
          if (!isRasterSelection(localSelection(selected, 'reference')) || selected.size > imageSelectionLimit || !selected.size) {
            onError('请选择不超过 10 MiB 的 PNG、JPEG 或 WebP 图片。');
            return;
          }
          onError('');
          onChange(selected);
        }} />
    </label>
    {preview && preview.file === file && <span style={{ width: 48, height: 48 }}>
      <Suspense fallback={null}><ConversationGallery compact pictures={[{ src: preview.src, alt: attachmentName(preview.file.name) }]} /></Suspense>
    </span>}
    {file && <button className="cm-run-option" type="button" disabled={locked} title={attachmentName(file.name)}
      onClick={() => onChange()} aria-label="移除待发送的参考图">{attachmentName(file.name)} <X size={12} aria-hidden /></button>}
  </span>;
}

export function ReferencePreview({ connection, sessionId, id }: {
  connection: Connection; sessionId: string; id: string;
}) {
  const [open, setOpen] = useState(false);
  const [receipt, setReceipt] = useState<{ connection: Connection; sessionId: string; image: SessionImage }>();
  const image = receipt?.connection === connection && receipt.sessionId === sessionId && receipt.image.id === id
    ? receipt.image : undefined;
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!open || image) return;
    if (!sessionImageIds({ reference_image_id: id }).length) {
      setError(true);
      return;
    }
    setError(false);
    let active = true;
    void read<SessionImage>(connection, { kind: 'reference_image', session_id: sessionId, id })
      .then(result => {
        if (!active) return;
        if (result?.id !== id) setError(true);
        else setReceipt({ connection, sessionId, image: result });
      })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [connection, sessionId, id, open, image, retry]);
  const pictures = useMemo(() => image?.id === id ? sessionPictures([image]) : [], [id, image]);
  return <details className="cm-reference-preview" onToggle={({ currentTarget }) => setOpen(currentTarget.open)}>
    <summary>会话参考图</summary>
    {open && (pictures.length
      ? <Suspense fallback={<p role="status">正在加载参考图…</p>}><ConversationGallery pictures={pictures}
          actions={({ src, alt }) => <ImageDownload src={src} name={alt} />} /></Suspense>
      : error || image
        ? <button type="button" className="shrink-0 whitespace-nowrap" onClick={() => {
            setReceipt(undefined);
            setRetry(value => value + 1);
          }}>无法加载参考图，重试</button>
        : <p role="status">正在加载参考图…</p>)}
  </details>;
}
