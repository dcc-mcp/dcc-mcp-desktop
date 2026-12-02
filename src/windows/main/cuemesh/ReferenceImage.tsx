import { ImagePlus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorMessage, read, type Connection } from './client';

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
    let active = true;
    void read<{ name: string; data: string; mime_type: string }>(connection, { kind: 'reference_image', session_id: sessionId, id })
      .then((result) => { if (active) setImage(result); })
      .catch((cause: unknown) => { if (active) setError(errorMessage(cause)); });
    return () => { active = false; };
  }, [connection, sessionId, id, open, image]);
  return <details className="cm-reference-preview" onToggle={({ currentTarget }) => setOpen(currentTarget.open)}>
    <summary>会话参考图</summary>
    {open && (image && imageTypes.includes(image.mime_type)
      ? <img alt={image.name} src={`data:${image.mime_type};base64,${image.data}`} />
      : <p role="status">{error || '正在加载参考图…'}</p>)}
  </details>;
}
