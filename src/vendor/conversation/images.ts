/** Only host-published raster bytes may cross the portable client boundary. */
export interface PublishedImage {
  /** Optional stable artifact ID published by the host. */
  id?: string;
  name: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  data: string;
}

export interface Picture {
  /** Stable host artifact ID when provided; never array position or a refreshing URL. */
  id?: string;
  src: string;
  alt: string;
}

/** Resolves the identity of a picture across reorder and URL refresh. */
export function pictureIdentity(picture: Picture, index: number): string {
  return picture.id?.trim() ? `id:${picture.id}` : `index:${index}`;
}

export type PictureSelection = { id?: string; src: string; index: number };

/** Finds a picture by stable ID first, falling back to source URL when the host omits IDs. */
export function findPictureIndex(pictures: readonly Picture[], selection: PictureSelection | null): number {
  if (!selection) return -1;
  if (selection.id) {
    const byId = pictures.findIndex(picture => picture.id === selection.id);
    if (byId >= 0) return byId;
    // A conflicting ID at the same source is a different artifact, not this selection.
    if (pictures.some(picture => picture.src === selection.src && picture.id && picture.id !== selection.id)) return -1;
  }
  if (pictures[selection.index]?.src === selection.src) return selection.index;
  return pictures.findIndex(picture => picture.src === selection.src);
}

/** Only an omitted list can inherit media from this exact persisted assistant reply. */
export function replyImagesFor(
  pending: {assistantMessageId?: string; images?: readonly PublishedImage[]},
  messages: readonly {id: string; role: string; images?: readonly PublishedImage[]}[],
) {
  if (pending.images !== undefined || !pending.assistantMessageId) return pending.images;
  return messages.find(message => message.role === 'assistant' && message.id === pending.assistantMessageId)?.images;
}

const prefixes = { 'image/png': 'iVBORw0KGgo', 'image/jpeg': '/9j/', 'image/webp': 'UklGR' };

export function publishedImages(value: unknown): PublishedImage[] {
  if (!Array.isArray(value)) return [];
  const result: PublishedImage[] = [];
  let remaining = 8 * 1024 * 1024;
  for (const image of value.slice(0, 12)) {
    if (!image || typeof image !== 'object') continue;
    const { name, mimeType, data, id } = image;
    if (typeof mimeType !== 'string' || !Object.hasOwn(prefixes, mimeType) ||
        typeof data !== 'string' || data.length > Math.min(remaining, 4 * 1024 * 1024) ||
        !data.startsWith(prefixes[mimeType as PublishedImage['mimeType']]) ||
        data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) continue;
    remaining -= data.length;
    const trimmed = typeof id === 'string' ? id.trim() : '';
    const stableId = trimmed && trimmed.length <= 128 ? trimmed : undefined;
    result.push({ ...(stableId ? { id: stableId } : {}),
      mimeType: mimeType as PublishedImage['mimeType'], data,
      name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 180) : '图片 ' + (result.length + 1) });
  }
  return result;
}

export function publishedPictures(value: unknown): Picture[] {
  return publishedImages(value).map(({id, mimeType, data, name}) => ({
    ...(id ? { id } : {}), src: 'data:' + mimeType + ';base64,' + data, alt: name,
  }));
}

export function imageShape(width: number, height: number) {
  if (!width || !height) return 'unknown';
  if (width <= 160 && height <= 160) return 'small';
  if (width > height * 1.75) return 'wide';
  if (height > width * 1.25) return 'portrait';
  return 'regular';
}

export function galleryColumns(count: number) {
  return count < 2 ? 1 : count === 2 || count === 4 ? 2 : 3;
}

export function nextPicture(index: number, count: number, step: number) {
  return count > 0 ? (index + step + count) % count : 0;
}
