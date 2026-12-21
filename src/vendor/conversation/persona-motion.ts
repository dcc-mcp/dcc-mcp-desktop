import type { PersonaProps, PersonaState } from './Persona.js';

const columns = 12;
const rows = 10;
const frames = columns * rows;
const cycleUs = frames * 1_000_000 / 60;
export const cellSize = 128;

function sampleFrame(elapsedUs: number, once: boolean) {
  // Wrap time before rounding so the last half-cell cannot show frame zero early.
  const phaseUs = once ? Math.min(elapsedUs, cycleUs) : elapsedUs % cycleUs;
  return Math.min(frames - 1, Math.round(phaseUs * frames / cycleUs));
}

// Two 1536 x 1280 RGBA sheets take about 15 MiB. Share in-flight decodes too.
const atlases = new Map<string, Promise<HTMLImageElement>>();

async function decode(url: string) {
  const image = new Image();
  image.decoding = 'async';
  image.referrerPolicy = 'no-referrer';
  image.src = url;
  await image.decode();
  if (image.naturalWidth !== columns * cellSize || image.naturalHeight !== rows * cellSize) {
    throw new Error('Invalid persona atlas dimensions');
  }
  return image;
}

function atlas(url: string) {
  let pending = atlases.get(url);
  if (pending) {
    atlases.delete(url);
  } else {
    pending = decode(url);
    pending.catch(() => {
      if (atlases.get(url) === pending) atlases.delete(url);
    });
  }
  atlases.set(url, pending);
  if (atlases.size > 2) atlases.delete(atlases.keys().next().value!);
  return pending;
}

interface Battery extends EventTarget {
  charging: boolean;
  level: number;
}

async function readBattery(nav: Navigator & { getBattery?: () => Promise<Battery> }) {
  try {
    return await nav.getBattery?.();
  } catch {
    // Embedded views may deny access even when the method exists.
    return undefined;
  }
}

/** Attach only to a mounted active avatar. The returned disposer owns this canvas generation. */
export function playPersona(canvas: HTMLCanvasElement, url: string, state: PersonaState,
  preference: PersonaProps['motionPreference'] = 'system') {
  if (preference === 'off') return;
  const once = state === 'success' || state === 'failed';
  const doc = canvas.ownerDocument;
  const view = doc.defaultView;
  if (!view?.IntersectionObserver || !view.requestAnimationFrame) return;
  const reduced = preference === 'on' ? undefined : view.matchMedia?.('(prefers-reduced-motion: reduce)');
  if (preference !== 'on' && !reduced?.addEventListener) return;
  const context = canvas.getContext('2d');
  if (!context) return;

  let disposed = false;
  let visible = false;
  let batteryReady = false;
  let battery: Battery | undefined;
  let loading = false;
  let image: HTMLImageElement | undefined;
  let request: number | undefined;
  let originUs: number | undefined;
  let elapsedUs = 0;
  let lastFrame = -1;

  const tick = (now: number) => {
    request = undefined;
    if (disposed || !image) return;
    // Anchor each uninterrupted run to the rAF clock. Rebase only after a pause.
    const nowUs = Math.round(now * 1000);
    originUs ??= nowUs - elapsedUs;
    elapsedUs = nowUs - originUs;
    const frame = sampleFrame(elapsedUs, once);
    if (lastFrame !== frame) {
      const x = (frame % columns) * cellSize;
      const y = Math.floor(frame / columns) * cellSize;
      try {
        context.clearRect(0, 0, cellSize, cellSize);
        context.drawImage(image, x, y, cellSize, cellSize, 0, 0, cellSize, cellSize);
      } catch {
        dispose();
        return;
      }
      if (lastFrame < 0) canvas.dataset.ready = '';
      lastFrame = frame;
    }
    if (!once || frame < frames - 1) request = view.requestAnimationFrame(tick);
  };

  const update = () => {
    if (disposed) return;
    const still = reduced?.matches || (battery && !battery.charging && battery.level <= 0.2);
    if (!visible || doc.hidden || !batteryReady || still) {
      if (request !== undefined) view.cancelAnimationFrame(request);
      request = originUs = undefined;
      if (still) delete canvas.dataset.ready;
      return;
    }
    if (image) {
      if (lastFrame >= 0) canvas.dataset.ready = '';
      if (request === undefined && !(once && lastFrame === frames - 1)) {
        request = view.requestAnimationFrame(tick);
      }
    } else if (!loading) {
      loading = true;
      atlas(url).then(decoded => {
        if (disposed) return;
        image = decoded;
        update();
      }, dispose);
    }
  };

  const observer = new view.IntersectionObserver(entries => {
    const entry = entries[entries.length - 1];
    visible = entry.isIntersecting && entry.intersectionRatio > 0;
    update();
  });
  observer.observe(canvas);
  doc.addEventListener('visibilitychange', update);
  reduced?.addEventListener('change', update);
  void readBattery(view.navigator).then(value => {
    if (disposed) return;
    batteryReady = true;
    battery = value;
    battery?.addEventListener('chargingchange', update);
    battery?.addEventListener('levelchange', update);
    update();
  });

  function dispose() {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    doc.removeEventListener('visibilitychange', update);
    reduced?.removeEventListener('change', update);
    battery?.removeEventListener('chargingchange', update);
    battery?.removeEventListener('levelchange', update);
    if (request !== undefined) view!.cancelAnimationFrame(request);
    delete canvas.dataset.ready;
    context!.clearRect(0, 0, cellSize, cellSize);
  }
  return dispose;
}
