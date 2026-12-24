import { publishedPictures, type PublishedImage } from '../vendor/conversation/images';

const imageId = /^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

/** Read only server-issued attachment IDs. Message text is never an attachment source. */
export function sessionImageIds(attrs?: Record<string, unknown>): string[] {
  const attachments = attrs?.desktop_image_ids;
  const ids = [attrs?.reference_image_id, ...(Array.isArray(attachments) ? attachments.slice(0, 12) : [])];
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && imageId.test(id)))].slice(0, 12);
}

export interface SessionImage {
  id: string;
  name: string;
  mime_type: PublishedImage['mimeType'];
  data: string;
}

export function sessionPictures(images: readonly SessionImage[]) {
  return publishedPictures(images.map(({ name, mime_type, data }) => ({ name, mimeType: mime_type, data })));
}
