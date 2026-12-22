/** Only scroll the nested options. Never jump the host pane or transcript. */
export function optionScroll(top: number, height: number, offset: number, rowHeight: number) {
  if (offset < 0 || rowHeight >= height) return Math.max(0, top + offset);
  return top + Math.max(0, offset + rowHeight - height);
}

/** Use the inner conversation viewport in CSS pixels. Device scaling already
 * happened at the native view boundary. Leave zoom and user type choices alone. */
export function readingLayout(width: number, height: number) {
  const w = Number.isFinite(width) && width > 0 ? width : 360;
  const h = Number.isFinite(height) && height > 0 ? height : 540;
  const measure = w < 260 ? 'narrow' : w < 360 ? 'compact' : w < 540 ? 'regular' : 'wide';
  const gutter = Math.round(Math.max(10, Math.min(24, w * .046)));
  const size = Math.round(Math.max(14, Math.min(16, 12.75 + .0045 * w)) * 2) / 2;
  const short = h < 400;
  const fit = h < 540 || w < 300 ? 'dense' : 'standard';
  return {measure, gutter, size, short, fit, inline: h < 196, brief: w < 420 || h < 196, textHeight: Math.max(34, Math.min(154, Math.floor(h * .28)))};
}
