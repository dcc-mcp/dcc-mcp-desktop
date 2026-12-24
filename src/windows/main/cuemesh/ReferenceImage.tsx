import { publishedPictures } from '../../../vendor/conversation/images';
import { ImagePlus, X } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { errorMessage, read, type Connection } from './client';

const ConversationGallery = lazy(() => import('../../../components/ConversationGallery')
  .then(module => ({ default: module.ConversationGallery })));

const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];

export function readReference(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('无法读取参考图。'));
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
    reader.readAsDataURL(file);
  });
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
          if (!imageTypes.includes(selected.type) || selected.size > 1024 * 1024 || !selected.size) {
            onError('请选择 1 MiB 以内的 PNG、JPEG 或 WebP 图片。');
            return;
          }
          onError('');
          onChange(selected);
        }} />
    </label>
    {preview && preview.file === file && <span style={{ width: 48, height: 48 }}>
      <Suspense fallback={null}><ConversationGallery compact pictures={[{ src: preview.src, alt: preview.file.name }]} /></Suspense>
    </span>}
    {file && <button className="cm-run-option" type="button" disabled={locked} title={file.name}
      onClick={() => onChange()} aria-label="移除待发送的参考图">{file.name} <X size={12} aria-hidden /></button>}
  </span>;
}

export function ReferencePreview({ connection, sessionId, id }: {
  connection: Connection; sessionId: string; id: string;
}) {
  const [open, setOpen] = useState(false);
  const [image, setImage] = useState<{ name: string; data: string; mime_type: string }>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open || image) return;
    setError('');
    let active = true;
    void read<{ name: string; data: string; mime_type: string }>(connection, { kind: 'reference_image', session_id: sessionId, id })
      .then((result) => { if (active) setImage(result); })
      .catch((cause: unknown) => { if (active) setError(errorMessage(cause)); });
    return () => { active = false; };
  }, [connection, sessionId, id, open, image]);
  const pictures = useMemo(() => image ? publishedPictures([{ ...image, mimeType: image.mime_type }]) : [], [image]);
  return <details className="cm-reference-preview" onToggle={({ currentTarget }) => setOpen(currentTarget.open)}>
    <summary>会话参考图</summary>
    {open && (pictures.length
      ? <Suspense fallback={<p role="status">正在加载参考图…</p>}><ConversationGallery pictures={pictures} /></Suspense>
      : <p role="status">{error || (image ? '不支持此参考图。' : '正在加载参考图…')}</p>)}
  </details>;
}
