export const HANDLE_SIZE = 7;
export const SIDEBAR_MIN = 198;
export const PREVIEW_MIN = 320;

export function clampSize(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, Math.round(Number.isFinite(value) ? value : min)));
}

/** Interpolate between 360 and 440 px instead of taking an 80 px step at 1200. */
export function centerMinimum(width: number) {
  return clampSize(width - 760, 360, 440);
}

export function previewMinimum(wide: boolean) {
  return wide ? 360 : PREVIEW_MIN;
}

export function sidebarMaximum(width: number, reserved: number, preview: boolean, wide = false) {
  return clampSize(width - reserved - centerMinimum(width) - HANDLE_SIZE -
    (preview ? previewMinimum(wide) + HANDLE_SIZE : 0), SIDEBAR_MIN, 480);
}

export function drawerSize(
  width: number, reserved: number, preview: boolean, preset: number, preferred?: number, wide = false,
) {
  const logical = Number.isFinite(preferred) ? preferred : preset - (preview ? 28 : 0);
  return clampSize(logical, SIDEBAR_MIN, sidebarMaximum(width, reserved, preview, wide));
}

export function previewSize(width: number, reserved: number, wide: boolean, viewport: boolean, preferred?: number) {
  const max = Math.max(0, Math.floor(width - reserved - centerMinimum(width) - HANDLE_SIZE));
  const min = Math.min(previewMinimum(wide), max);
  const automatic = width * (wide ? 0.68 : viewport ? 0.54 : 0.5);
  const value = clampSize(Number.isFinite(preferred) ? preferred : automatic, min, max);
  return { min, max, value };
}
