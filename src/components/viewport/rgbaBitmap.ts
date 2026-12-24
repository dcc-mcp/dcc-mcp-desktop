/** Encode RGBA pixels as a self-contained sRGB BMP with an explicit alpha mask. */
export function rgbaBitmap(width: number, height: number, pixels: Uint8Array, bottomUp = false): Blob {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width * height > 16 * 1024 * 1024 || pixels.length !== width * height * 4) {
    throw new RangeError('Invalid preview dimensions');
  }
  const dataOffset = 14 + 108; // File header and BITMAPV4HEADER.
  const bytes = new Uint8Array(dataOffset + pixels.length);
  const fields = new DataView(bytes.buffer);
  bytes.set([0x42, 0x4d]);
  fields.setUint32(2, bytes.length, true);
  fields.setUint32(10, dataOffset, true);
  fields.setUint32(14, 108, true);
  fields.setInt32(18, width, true);
  fields.setInt32(22, bottomUp ? height : -height, true);
  fields.setUint16(26, 1, true);
  fields.setUint16(28, 32, true);
  fields.setUint32(30, 3, true);
  fields.setUint32(34, pixels.length, true);
  fields.setUint32(54, 0x00ff0000, true);
  fields.setUint32(58, 0x0000ff00, true);
  fields.setUint32(62, 0x000000ff, true);
  fields.setUint32(66, 0xff000000, true);
  fields.setUint32(70, 0x73524742, true);
  for (let i = 0; i < pixels.length; i += 4) {
    bytes[dataOffset + i] = pixels[i + 2];
    bytes[dataOffset + i + 1] = pixels[i + 1];
    bytes[dataOffset + i + 2] = pixels[i];
    bytes[dataOffset + i + 3] = pixels[i + 3];
  }
  return new Blob([bytes], { type: 'image/bmp' });
}
