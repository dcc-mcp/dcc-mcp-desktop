import { Files } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { classifyFileExtension } from '../../../lib/fileUri';
import { VideoPreview } from '../../../components/ui/VideoPreview';
import { detectPlatformCapabilities } from '../../../platform/platformAdapter';
import { SourceFilePreview, sourceExtensions } from '../../../components/viewport/SourceFilePreview';

const ModelSurface = lazy(() => import('../../../components/UniversalAssetViewport')
  .then(({ ThreeDModelSurface }) => ({ default: ThreeDModelSurface })));

const models = ['.glb', '.gltf', '.fbx', '.obj', '.stl', '.ply'];
const textFiles = ['.txt', '.md', '.json', '.log', '.csv', '.tsv'];
const accept = ['image/*', 'video/*', 'audio/*', ...models, ...sourceExtensions, ...textFiles].join(',');
const textLimit = 256 * 1024;

function previewKind(file: File) {
  const { ext, mediaKind } = classifyFileExtension(file.name);
  if (sourceExtensions.includes(ext)) return 'source';
  if (models.includes(ext)) return 'model3d';
  if (mediaKind === 'model3d') return 'dcc';
  if (textFiles.includes(ext)) return 'text';
  for (const kind of ['image', 'video', 'audio'] as const) {
    if (mediaKind === kind || (!mediaKind && file.type.startsWith(`${kind}/`))) return kind;
  }
  return 'unsupported';
}

export function StudioFileContent({ file }: { file: File }) {
  const kind = previewKind(file);
  const [url, setUrl] = useState('');
  const [text, setText] = useState<string>();
  const [error, setError] = useState('');
  const videoFailed = kind === 'video' && Boolean(error);

  useEffect(() => {
    if (videoFailed || kind === 'dcc' || kind === 'unsupported' || kind === 'source') return;
    if (kind === 'text') {
      let active = true;
      void file.slice(0, textLimit).text().then((value) => { if (active) setText(value); })
        .catch(() => { if (active) setError('无法读取文件。'); });
      return () => { active = false; };
    }
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file, kind, videoFailed]);

  if (kind === 'source') return <SourceFilePreview file={file} ext={classifyFileExtension(file.name).ext} />;
  if (kind === 'dcc') return <p role="status">请在原软件中导出为内嵌资源的 GLB 文件后预览。</p>;
  if (kind === 'unsupported') return <p role="status">暂不支持此文件格式。</p>;
  if (error) return <p role="alert" className="cm-error">{error}</p>;
  if (kind === 'text' && text !== undefined) return <>
    {file.size > textLimit && <small>仅显示前 256 KB</small>}
    <pre className="cm-file-text">{text}</pre>
  </>;
  if (!url) return <span role="status">正在读取文件…</span>;
  const failed = () => setError('无法解码此文件，请检查格式或编码。');
  if (kind === 'image') return <img className="cm-render" src={url} alt={file.name} onError={failed} />;
  if (kind === 'audio') return <audio className="cm-render" aria-label={file.name} src={url} controls preload="metadata" onError={failed} />;
  if (kind === 'video') return <VideoPreview key={url} src={url} title={file.name}
    embedded={detectPlatformCapabilities().isAuroraDock} onError={failed} />;
  return <div className="cmp-studio__model">
    <Suspense fallback={<span role="status">正在加载模型查看器…</span>}>
      <ModelSurface localOnly file={{
        name: file.name, path: file.name, ext: classifyFileExtension(file.name).ext,
        sizeBytes: file.size, mediaUrl: url, mediaKind: 'model3d', language: '', content: '', updatedAt: '',
      }} />
    </Suspense>
  </div>;
}

export default function StudioFilePreview({ active }: { active: boolean }) {
  const [selection, setSelection] = useState<{ file: File; revision: number }>();
  return <div className="cm-preview-body">
    <label className="cm-file-pick"><Files size={15} />选择本地文件
      <input type="file" accept={accept} onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        if (file) setSelection((previous) => ({ file, revision: (previous?.revision ?? 0) + 1 }));
        event.currentTarget.value = '';
      }} />
    </label>
    {selection ? <>
      <div className="cm-object-label" title={selection.file.name}>{selection.file.name}</div>
      {active && <StudioFileContent key={selection.revision} file={selection.file} />}
    </> : <div className="cm-inspector-empty"><Files size={26} />
      <p>预览模型、音频、视频、图片或文本。</p>
      <small>BLEND、MAX 和 PSD 可查看保存时的预览。</small>
      <small>模型支持 GLB、glTF、FBX、OBJ、STL 和 PLY 单文件。</small>
    </div>}
  </div>;
}
