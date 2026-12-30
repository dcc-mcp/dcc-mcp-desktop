import type { CueMeshRawMessage } from '../api/cuemeshClient';
import { publishedImages, publishedPictures, type PublishedImage } from '../vendor/conversation/images';
import { attachmentLimit, attachmentName } from './chatAttachments';

const imageId = /^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

// Strip path fragments from host-provided filenames before any gallery, title or download.
export function chatPictures(images?: readonly PublishedImage[]) {
  return publishedPictures(images).map(picture => ({ ...picture, alt: attachmentName(picture.alt) }));
}

/** CueMesh publishes viewed artifacts separately from final output. Share one gallery budget. */
export function assistantPictures({ images, blocks }: Pick<CueMeshRawMessage, 'images' | 'blocks'>) {
  if (images === undefined && blocks === undefined) return undefined;
  if (!Array.isArray(blocks)) return chatPictures(images);
  const outputs: PublishedImage[] = [];
  const viewed: PublishedImage[] = [];
  for (const block of blocks) {
    if (!block || (block.kind !== 'viewed' && block.kind !== 'images') || !Array.isArray(block.images)) continue;
    const list = block.kind === 'viewed' ? viewed : outputs;
    list.push(...block.images.slice(0, attachmentLimit - list.length));
  }
  if (!viewed.length) return chatPictures(images ?? outputs);
  const final = publishedImages(images ?? outputs);
  return chatPictures([...final, ...viewed]).map((picture, i) =>
    i < final.length ? picture : { ...picture, viewed: true });
}

/** Read only server-issued attachment IDs. Message text is never an attachment source. */
export function sessionImageIds(attrs?: Record<string, unknown>): string[] {
  const attachments = attrs?.desktop_image_ids;
  const references = attrs?.reference_image_ids;
  const ids = [attrs?.reference_image_id,
    ...(Array.isArray(references) ? references.slice(0, 12) : []),
    ...(Array.isArray(attachments) ? attachments.slice(0, 12) : [])];
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && imageId.test(id)))].slice(0, 12);
}

export interface SessionImage {
  id: string;
  name: string;
  mime_type: PublishedImage['mimeType'];
  data: string;
}

export function sessionPictures(images: readonly SessionImage[]) {
  return publishedPictures(images.map(({ id, name, mime_type, data }) => ({
    id, name: attachmentName(name), mimeType: mime_type, data,
  })));
}
