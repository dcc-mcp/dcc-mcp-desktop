import type { AgentAttachment } from '@auroraview/agent-ui';
import { detectFileArtifactKind } from '@auroraview/agent-ui/message-rich';
import { publishedPictures } from '../vendor/conversation/images';
import { maxTransferFiles } from '../vendor/conversation/attachment-files';
import { classifyFileExtension, parseFileReference, type ParsedFileRef } from './fileUri';
import type { AttachedFileRef, AttachedImageRef } from '../types/workbench';

export const attachmentLimit = maxTransferFiles;
const uploadLimit = 1024 * 1024; // CueMesh MAX_IMAGE_BYTES, before Base64.
export const imageSelectionLimit = 10 * 1024 * 1024;
const textLimit = 3000;
const rasterTypes = ['image/png', 'image/jpeg', 'image/webp'];

export function attachmentName(value: string) {
  if (typeof value !== 'string') return 'file';
  const uri = /^[a-z][a-z\d+.-]*:\/\//i.test(value.trimStart());
  // Split before decoding: an escaped hash belongs to the basename, as does a native '#'.
  value = value.split(uri ? /[?#]/ : '?', 1)[0];
  if (uri || /%(?:2f|5c)/i.test(value)) {
    try { value = decodeURIComponent(value); } catch { return 'file'; }
  }
  const name = value.split(/[\\/]/).at(-1) ?? '';
  return name.replace(/[\x00-\x1f\x7f<>:"|*?\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 180) || 'file';
}

/** A file paste can also advertise an absolute path as plain text. Keep genuine captions. */
export function attachmentCaption(text: string, files: readonly { name: string }[]) {
  const names = new Set(files.map(file => attachmentName(file.name).toLowerCase()));
  return text.split(/\r?\n/).filter(line => {
    const path = line.trim().replace(/^"(.+)"$/, '$1');
    if (/^(?:file:|[a-z]:[\\/]|[\\/]{2}|~[\\/])/i.test(path)) return false;
    if (!/^[\\/]/.test(path)) return true;
    if (names.has(attachmentName(path).toLowerCase())) return false;
    try {
      return !names.has(attachmentName(decodeURIComponent(path)).toLowerCase());
    } catch {
      return true;
    }
  }).join('\n');
}

/** Relative project paths disambiguate files. Never expose the machine path. */
export function publicFileLabel(path: string) {
  const relative = path.replace(/\\/g, '/');
  return /^(?:[\w.-]+\/)+[\w.-]+$/u.test(relative) && !relative.split('/').includes('..')
    ? relative : attachmentName(path);
}

function mediaType(value?: string) {
  const type = value?.split(';')[0].trim().toLowerCase();
  return type && /^[a-z0-9.+-]{1,48}\/[a-z0-9.+-]{1,96}$/.test(type) ? type : '';
}

function extension(name: string) {
  return /\.[a-z0-9]{1,16}$/i.exec(name)?.[0].toLowerCase() ?? '';
}

type Category = ReturnType<typeof detectFileArtifactKind>['kind'] | 'audio' | 'text';

// Keep extensionless build instructions readable without opening arbitrary executables or credentials.
const buildFile = /(?:^|[\\/])(?:GNUmakefile|Makefile|Dockerfile|Containerfile|justfile)$/i;

/** Extensions are a display fallback. A filename never grants a preview or a read. */
export function attachmentCategory(name: string, mimeType?: string): Category {
  const type = mediaType(mimeType);
  if (type && type !== 'application/octet-stream') {
    if (type.startsWith('audio/')) return 'audio';
    if (type.startsWith('video/')) return 'video';
    if (type.startsWith('image/')) return 'image';
    if (type.startsWith('model/')) return 'model3d';
    if (/csv|spreadsheet|excel/.test(type)) return 'spreadsheet';
    if (/json|javascript|typescript|python|diff|patch/.test(type) || /^(?:text|application)\/xml$/.test(type)) return 'code';
    if (/^text\/(?:plain|markdown|x-[\w-]+)$/.test(type)) return 'text';
    if (/pdf|word|presentation|powerpoint|rtf|opendocument/.test(type)) return 'document';
    if (/zip|tar|compressed|rar|archive/.test(type)) return 'archive';
    return 'file';
  }
  if (buildFile.test(name)) return 'code';
  if (/\.(?:mp3|wav|ogg|m4a|flac)$/i.test(name)) return 'audio';
  if (/\.(?:txt|log|mdx?)$/i.test(name)) return 'text';
  // Source and configuration formats supported by the host but absent from the shared classifier.
  if (/\.(?:diff|patch|c|cc|cxx|h|hpp|cs|java|kt|swift|jsx|mjs|cjs|mts|cts|toml|ya?ml|css|scss|less|sql|jsonl|xml|ini|cfg|lock|mel|vex|glsl|hlsl|wgsl)$/i.test(name)) return 'code';
  return detectFileArtifactKind(name).kind;
}

export function fileCard(file: AttachedFileRef): AgentAttachment {
  const name = attachmentName(file.name);
  const category = attachmentCategory(name, file.mimeType);
  const mime = mediaType(file.mimeType);
  return {
    id: file.id, name, sizeBytes: file.sizeBytes,
    kind: category === 'spreadsheet' ? 'table' : category === 'model3d' ? 'model'
      : category === 'text' ? 'document' : category === 'code' || category === 'document' || category === 'image'
        ? category : 'file',
    typeLabel: mime && mime !== 'application/octet-stream' ? mime : extension(name).slice(1).toUpperCase() || 'File',
    previewText: file.metadataOnly || file.readState ? undefined : file.previewContent,
  };
}

export function imageCard(image: AttachedImageRef): AgentAttachment {
  const size = image.base64Data.length * 3 / 4 - (image.base64Data.match(/=+$/)?.[0].length ?? 0);
  return { id: image.id, name: attachmentName(image.name), kind: 'image', typeLabel: image.mimeType, sizeBytes: size };
}

/** Display metadata only. Restoring a conversation must never recreate a file capability. */
export function fileMetadata(files: readonly AttachedFileRef[]) {
  return files.slice(0, attachmentLimit).map(file => ({
    id: file.id, name: attachmentName(file.name), size: file.sizeBytes, mime: mediaType(file.mimeType),
  }));
}

export function restoredFiles(attrs?: Record<string, unknown>): AttachedFileRef[] {
  const records = attrs?.desktop_file_refs;
  if (!Array.isArray(records)) return [];
  const files = new Map<string, AttachedFileRef>();
  for (const item of records.slice(0, attachmentLimit)) {
    if (typeof item?.id !== 'string' || !/^[\w.-]{1,128}$/.test(item.id) ||
        typeof item.name !== 'string' || !Number.isSafeInteger(item.size) || item.size < 0) continue;
    const name = attachmentName(item.name);
    files.set(item.id, {
      id: item.id, name, sizeBytes: item.size, path: '', relativePath: '', ext: extension(name),
      language: '', mimeType: typeof item.mime === 'string' ? mediaType(item.mime) : '', metadataOnly: true,
    });
  }
  return [...files.values()];
}

export function localSelection(file: File, id: string): AttachedFileRef {
  const name = attachmentName(file.name);
  const ext = extension(name);
  const type = mediaType(file.type);
  const mimeType = type === 'image/x-png' ? 'image/png'
    : type === 'image/jpg' || type === 'image/pjpeg' ? 'image/jpeg' : type;
  return {
    id, name, ext, path: '', relativePath: name, language: ext.slice(1) || 'plaintext',
    mimeType, sizeBytes: file.size, localFile: file, readState: 'reading',
  };
}

function rasterType(header: Uint8Array) {
  const prefix = String.fromCharCode(...header.subarray(0, 12));
  if (prefix.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (prefix.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (prefix.startsWith('RIFF') && prefix.slice(8, 12) === 'WEBP') return 'image/webp';
}

function isTextFormat(name: string, mimeType?: string) {
  const category = attachmentCategory(name, mimeType);
  return category === 'text' || category === 'code' ||
    (category === 'spreadsheet' && /\.(?:csv|tsv)$/i.test(name));
}

export function isPreviewText(file: Pick<AttachedFileRef, 'name' | 'mimeType' | 'metadataOnly'> & { path?: string }) {
  if (file.metadataOnly || !isTextFormat(file.name, file.mimeType)) return false;
  // A workspace label or MIME type must not turn a binary destination into a text read.
  return !file.path || (canPreviewChatPath(file.path) && isTextFormat(file.path));
}

export function isRasterSelection({ mimeType: type, name }: AttachedFileRef) {
  return rasterTypes.includes(type) || ((!type || type === 'application/octet-stream') &&
    /\.(?:png|jpe?g|webp)$/i.test(name));
}

export function isOversizedImage(file: AttachedFileRef) {
  return !!file.localFile && file.localFile.size > imageSelectionLimit && isRasterSelection(file);
}

function checkedRaster(bytes: Uint8Array, type?: string) {
  const mime = rasterType(bytes);
  if (!mime || (type && rasterTypes.includes(type) && type !== mime)) throw new Error('image-type');
  return mime;
}

/** Keep the original file local. Only the copy that fits the wire budget is Base64 encoded. */
async function compressImage(file: File, name: string, type?: string) {
  if (file.size > imageSelectionLimit) throw new Error('image-size');
  checkedRaster(new Uint8Array(await file.slice(0, 12).arrayBuffer()), type);
  const source = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx || !source.width || !source.height) throw new Error('image-decode');
    const pixels = source.width * source.height;
    let scale = Math.min(1, Math.sqrt(16 * 1024 * 1024 / pixels), 8192 / Math.max(source.width, source.height));
    for (let step = 0; step < 4; step++) {
      canvas.width = Math.max(1, Math.round(source.width * scale));
      canvas.height = Math.max(1, Math.round(source.height * scale));
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      // Try PNG before lossy encoding. Always resize from the original pixels.
      let encodedSize = 0;
      for (const quality of step === 0 ? [undefined, 0.94, 0.86] : [0.86]) {
        const blob = await new Promise<Blob | null>(resolve =>
          canvas.toBlob(resolve, quality === undefined ? 'image/png' : 'image/webp', quality));
        if (!blob || !blob.size) throw new Error('image-encode');
        if (blob.size <= uploadLimit) {
          const ext = blob.type === 'image/webp' ? '.webp' : '.png';
          const stem = name.replace(/\.[^.]+$/, '').slice(0, 160) || 'image';
          return { blob, name: stem + '-compressed' + ext, type: blob.type };
        }
        encodedSize = blob.size;
      }
      scale *= Math.min(0.9, 0.96 * Math.sqrt(uploadLimit / encodedSize));
    }
    throw new Error('image-size');
  } finally {
    source.close();
  }
}

const videoExtensions = new Map([
  ['video/mp4', ['.mp4', '.m4v']],
  ['video/x-m4v', ['.m4v', '.mp4']],
  ['video/m4v', ['.m4v', '.mp4']],
  ['video/quicktime', ['.mov', '.qt']],
  ['video/webm', ['.webm']],
  ['video/ogg', ['.ogv', '.ogg']],
]);

/** A missing File.type is common on drops. Check a bounded container prefix
 * before assigning a playback MIME; only the player can check the codec. */
async function inferVideoType(file: File) {
  const type = mediaType(file.type);
  if (file.type && type !== 'application/octet-stream' && type !== 'binary/octet-stream') return;
  const { ext, mediaKind } = classifyFileExtension(file.name);
  if (!ext || mediaKind !== 'video' || file.size < 12) return;

  const bytes = await file.slice(0, 256).arrayBuffer();
  const header = String.fromCharCode(...new Uint8Array(bytes));
  if (ext === '.webm') {
    // EBML alone also matches Matroska. Require the WebM DocType element.
    if (header.startsWith('\x1a\x45\xdf\xa3') && header.includes('\x42\x82\x84webm')) return 'video/webm';
    return;
  }

  // QuickTime can put an eight-byte wide placeholder before its media atom.
  const offset = ext === '.mov' && header.startsWith('\x00\x00\x00\x08wide') ? 8 : 0;
  if (bytes.byteLength < offset + 8) return;
  const boxSize = new DataView(bytes).getUint32(offset);
  const box = header.slice(offset + 4, offset + 8);
  if (boxSize > file.size - offset || boxSize <= 8) return;
  if (ext === '.mov' && (box === 'moov' || box === 'mdat')) return 'video/quicktime';
  if (box !== 'ftyp' || boxSize < 16) return;
  const brand = header.slice(offset + 8, offset + 12);
  if (ext === '.mov') return brand === 'qt  ' ? 'video/quicktime' : undefined;
  // ISO BMFF also contains still images, so an ftyp box alone is insufficient.
  if (/^(?:isom|iso[2-9]|mp4[12]|avc1|M4V |dash)$/.test(brand)) return 'video/mp4';
}

export async function readSelection(ref: AttachedFileRef): Promise<AttachedFileRef | AttachedImageRef> {
  const file = ref.localFile;
  if (!file || ref.metadataOnly) return ref;
  if (isRasterSelection(ref)) {
    const { blob, name, type } = file.size > uploadLimit
      ? await compressImage(file, ref.name, ref.mimeType)
      : { blob: file, name: ref.name, type: ref.mimeType };
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const mimeType = checkedRaster(bytes, type);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 32768) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
    }
    const base64Data = btoa(binary);
    return {
      id: ref.id, name, kind: 'upload', mimeType, base64Data,
      dataUrl: 'data:' + mimeType + ';base64,' + base64Data,
    };
  }
  if (file.name === ref.name && (!ref.mimeType || ref.mimeType === mediaType(file.type))) {
    const mimeType = await inferVideoType(file);
    if (mimeType) {
      // The object URL uses File.type. Reuse the bytes without buffering the movie in JS.
      const localFile = new File([file], file.name, { type: mimeType, lastModified: file.lastModified });
      return { ...ref, localFile, mimeType, readState: undefined };
    }
  }
  const preview = isPreviewText(ref) ? await file.slice(0, textLimit * 4).text() : '';
  const previewContent = preview && !/[\x00-\x08\x0e-\x1f\ufffd]/.test(preview)
    ? preview.slice(0, textLimit) : undefined;
  return { ...ref, previewContent, readState: undefined };
}

export function localPlayer(file: AttachedFileRef) {
  const local = file.localFile;
  if (!local?.size || file.metadataOnly || file.readState) return;
  const type = mediaType(local.type);
  if (/^audio\/(?:mpeg|wav|x-wav|ogg|mp4|webm|flac)$/.test(type)) return 'audio';
  const extensions = videoExtensions.get(type);
  if (!extensions || (file.mimeType && mediaType(file.mimeType) !== type)) return;
  if (!local.name.includes('.') || extensions.includes(extension(local.name))) return 'video';
}

function isSafeLocalPath(path: string) {
  const local = path.trim().replace(/\\/g, '/').replace(/^[a-z]:\//i, '/');
  return !!local && !local.startsWith('//') && !local.split('/').some(part => part.trimEnd() === '..') &&
    !/[:?<>"|*]|%[\da-f]{2}/i.test(local) && !/[\x00-\x1f\x7f]/.test(path);
}

/** Only for filesystem paths. A literal '#' is part of the filename here. */
export function canPreviewChatPath(path: string) {
  if (typeof path !== 'string' || !isSafeLocalPath(path)) return false;
  const clean = path.trim();
  if (/[\\/]$|\.(?:bat|cmd|ps1|sh|html?|svg|env)$/i.test(clean)) return false;
  return buildFile.test(clean) || classifyFileExtension(clean).isKnownFile || /\.(?:diff|patch)$/i.test(clean);
}

const driveFileUri = /^file:\/\/(?:(?:localhost)?\/)?[a-z]:\//i;
const unsafePathEscape = /%(?![\da-f]{2})|%(?:[01][\da-f]|2f|3a|5c|7f)/i;

export function canPreviewChatFileRef(raw: string, normalizedPath: string) {
  if (typeof raw !== 'string' || !canPreviewChatPath(normalizedPath)) return false;
  const trimmed = raw.trim();
  if (!/^file:/i.test(trimmed)) {
    return canPreviewChatPath(trimmed) && trimmed.replace(/\\/g, '/') === normalizedPath;
  }
  if (!driveFileUri.test(trimmed) || /[?#\\\x00-\x1f\x7f]/.test(trimmed) || unsafePathEscape.test(trimmed)) return false;
  const file = parseFileReference(trimmed);
  return !!file?.isAbsolute && file.line === undefined && file.path === normalizedPath;
}

/** Markdown links can also address local POSIX files and source line anchors. */
export function canPreviewChatLink(file: ParsedFileRef) {
  const { raw, path } = file;
  if (/^[\\/]{2}|[?\x00-\x1f\x7f]/.test(raw) || unsafePathEscape.test(raw)) return false;
  if (/^file:/i.test(raw)) {
    if (raw.includes('\\') || !file.isAbsolute) return false;
    if (!driveFileUri.test(raw) && !/^file:\/\/(?:localhost)?\/(?!\/)/i.test(raw)) return false;
  }
  const marker = raw.indexOf('#');
  if (marker !== -1 && !/^#L?\d+(?:C\d+)?(?:-L?\d+)?$/i.test(raw.slice(marker))) return false;
  return file.isFolderLike ? isSafeLocalPath(path) : canPreviewChatPath(path);
}

/** Validate the local destination separately from a Markdown media time fragment. */
export function canPreviewChatHref(href: string) {
  const marker = href.indexOf('#');
  if (marker < 0) return canPreviewChatPath(href);
  if (marker < 1 || !/^#t=\d+(?:\.\d+)?(?:,\d+(?:\.\d+)?)?$/.test(href.slice(marker))) return false;
  const raw = href.slice(0, marker);
  if (unsafePathEscape.test(raw)) return false;
  try {
    const path = decodeURIComponent(raw);
    return !/^(?:[\\/]|[a-z]:)/i.test(path.trim()) &&
      /\.(?:mp4|webm|mov|m4v)$/i.test(path) && canPreviewChatPath(path);
  } catch {
    return false;
  }
}

/** OS file associations can execute scripts. Keep code and project files in the host preview. */
export function canOpenChatPathExternally(path: string) {
  return canPreviewChatPath(path) && !path.includes('#') && /\.(?:png|jpe?g|webp|gif|bmp|txt|log|pdf|mp3|wav|flac|ogg|m4a|aac|mp4|webm|mov|m4v)$/i.test(path);
}

export function canOpenWorkspaceFile(file: AttachedFileRef) {
  return !file.localFile && !file.metadataOnly && !file.readState && canPreviewChatPath(file.path) &&
    !['archive', 'file'].includes(attachmentCategory(file.name, file.mimeType));
}

/** Only explicitly published raster data can be downloaded as an image. */
export function publishedRaster(raw?: string) {
  if (!raw) return;
  const match = /^data:(image\/(?:png|jpeg|webp));base64,/.exec(raw);
  if (!match) return;
  return publishedPictures([{ mimeType: match[1], name: 'image', data: raw.slice(match[0].length) }])[0]?.src;
}
