export interface Offset { x: number; y: number }
interface Rect { left: number; top: number; right: number; bottom: number }
interface Bounds { minX: number; maxX: number; minY: number; maxY: number }

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Keep the open canopy inside the visible conversation. The origin is the landing spot. */
export function flightBounds(home: Rect, lane: Rect, viewport: Rect): Bounds {
  return {
    minX: Math.min(0, Math.max(lane.left, viewport.left) - home.left + 16),
    maxX: Math.max(0, Math.min(lane.right, viewport.right) - home.right - 16),
    minY: Math.min(0, Math.max(lane.top, viewport.top) - home.top + 44),
    maxY: Math.max(0, Math.min(lane.bottom, viewport.bottom) - home.bottom - 6),
  };
}

export function inFlight(position: Offset, bounds: Bounds): Offset {
  return {
    x: clamp(position.x, bounds.minX, bounds.maxX),
    y: clamp(position.y, bounds.minY, bounds.maxY),
  };
}

export function returnFlight(start: Offset, bounds: Bounds) {
  const { x, y } = start;
  const distance = Math.hypot(x, y);
  const duration = Math.round(clamp(490 + distance * 1.9, 540, 1450));
  // Start below the ledge or close to it: lift just enough for the parachute to open.
  const apex = Math.max(bounds.minY, Math.min(-62, y - 10));
  const lift = y > -58 ? 0.34 : 0.12;
  const sway = Math.min(19, distance * 0.14);
  const frames = Array.from({ length: 31 }, (_, index) => {
    const time = index / 30;
    const t = Math.min(1, time / 0.94);
    const opening = Math.min(1, t / lift);
    const fall = Math.max(0, (t - lift) / (1 - lift));
    const wave = Math.sin(t * Math.PI * 3) * Math.sin(t * Math.PI);
    const point = inFlight({
      x: x * (1 - t * t * (3 - 2 * t)) + wave * sway,
      y: y + (apex - y) * opening * (2 - opening) - apex * fall * (0.64 + 0.36 * fall),
    }, bounds);
    return { ...point, tilt: wave * 9, offset: time };
  });
  frames[0] = { ...start, tilt: 0, offset: 0 };
  frames[frames.length - 1] = { x: 0, y: 0, tilt: 0, offset: 1 };
  return { duration, frames };
}
