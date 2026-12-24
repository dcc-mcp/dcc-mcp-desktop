import { useEffect, useState } from 'react';
import type { LoadedWorkspaceFile } from '../../types/workbench';
import { workspaceSource, type PreviewSource } from './previewSource';

export const sourceExtensions = ['.blend', '.max', '.psd'];

async function readPreview(source: PreviewSource, ext: string) {
  const header = new DataView(await source.slice(0, 12).arrayBuffer());
  if (header.byteLength < 12) throw new Error('Truncated source file');
  const magic = header.getUint32(0);
  if ((ext === '.psd' && magic !== 0x38425053) ||
      (ext === '.max' && header.getBigUint64(0) !== 0xd0cf11e0a1b11ae1n) ||
      (ext === '.blend' && magic !== 0x424c454e && magic !== 0x28b52ffd && header.getUint16(0) !== 0x1f8b)) {
    throw new Error('Unexpected file signature');
  }
  if (ext === '.psd') return (await import('./psdPreview')).psdPreview(source);
  const image = ext === '.blend' ? await (await import('./blendThumbnail')).blendThumbnail(source)
    : ext === '.max' ? await (await import('./maxThumbnail')).maxThumbnail(source) : null;
  return image && { image, kind: 'thumbnail' as const };
}

type Preview = { url: string; kind: 'composite' | 'thumbnail' };

export function SourceFilePreview({ file, ext, bridge = '' }: {
  file: File | LoadedWorkspaceFile;
  ext: string;
  bridge?: string;
}) {
  const [preview, setPreview] = useState<Preview | 'unreadable' | null>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | undefined;
    setPreview(undefined);
    async function load() {
      const source = file instanceof Blob ? file : workspaceSource(file, signal, bridge);
      const result = await readPreview(source, ext);
      if (signal.aborted) return;
      if (!result) {
        setPreview(null);
        return;
      }
      url = URL.createObjectURL(result.image);
      setPreview({ url, kind: result.kind });
    }
    void load().catch(() => { if (!signal.aborted) setPreview('unreadable'); });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [file, ext, bridge]);

  if (preview === undefined) return <p role="status">正在读取内嵌预览…</p>;
  if (preview === 'unreadable') return <p role="alert">无法读取预览，请检查文件是否完整、格式是否正确。</p>;
  if (!preview) return <p role="status">{ext === '.psd'
    ? '没有可读取的合成图。请在 Photoshop 中开启最大兼容性后保存，或导出 PNG。'
    : '没有可读取的缩略图。可在原软件中启用缩略图后保存，或导出 GLB 查看三维模型。'}</p>;
  const caption = preview.kind === 'composite' ? '保存时的合成图' : '保存时的缩略图 · 可能与当前内容不同';
  return <figure className="flex min-h-0 min-w-0 max-h-full flex-col items-center gap-2">
    <img className="max-h-full min-h-0 max-w-full object-contain" src={preview.url}
      alt={`${file.name} · ${caption}`} onError={() => setPreview('unreadable')} />
    <figcaption className="shrink-0 text-xs text-[var(--dcc-secondary)]">{caption}</figcaption>
  </figure>;
}
