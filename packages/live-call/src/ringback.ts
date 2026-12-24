/**
 * Ringback tone for the dialing phase.
 *
 * Synthesised with Web Audio instead of shipping audio files: no licensing, no
 * bundle weight, and the pattern stays testable. The default follows the
 * mainland-China ringback (450 Hz, 1 s on / 5 s period); the melody variant is a
 * short looping arpeggio, and `custom` loops a file the person chose.
 */

export type RingbackStyle = 'classic' | 'melody' | 'custom' | 'off';

export interface ToneSpec {
  /** Hz. */
  frequency: number;
  /** Offset inside one period, in ms. */
  startMs: number;
  durationMs: number;
  /** Relative gain, 0..1. */
  gain?: number;
}

export interface RingbackPattern {
  periodMs: number;
  tones: ToneSpec[];
}

const CLASSIC: RingbackPattern = {
  periodMs: 5000,
  tones: [{ frequency: 450, startMs: 0, durationMs: 1000, gain: 1 }],
};

// A soft C-major arpeggio: pleasant without being a jingle.
const MELODY: RingbackPattern = {
  periodMs: 3200,
  tones: [
    { frequency: 523.25, startMs: 0, durationMs: 260, gain: 0.8 },
    { frequency: 659.25, startMs: 300, durationMs: 260, gain: 0.8 },
    { frequency: 783.99, startMs: 600, durationMs: 260, gain: 0.8 },
    { frequency: 1046.5, startMs: 900, durationMs: 420, gain: 0.7 },
    { frequency: 783.99, startMs: 1500, durationMs: 260, gain: 0.6 },
    { frequency: 1046.5, startMs: 1800, durationMs: 520, gain: 0.55 },
  ],
};

export const RINGBACK_STYLES: RingbackStyle[] = ['classic', 'melody', 'off'];

export const RINGBACK_LABEL: Record<RingbackStyle, string> = {
  classic: '回铃音',
  melody: '彩铃',
  custom: '自定义',
  off: '静音',
};

export function ringbackPattern(style: RingbackStyle): RingbackPattern | null {
  if (style === 'classic') return CLASSIC;
  if (style === 'melody') return MELODY;
  return null;
}

/**
 * Work out what a user-supplied ringtone string means.
 *
 * Accepts a local path or any http(s)/blob/data/asset URL. Anything else is
 * rejected so a typo cannot silently silence the dial tone.
 */
export interface RingtoneSource {
  kind: 'file' | 'url';
  value: string;
}

export function resolveRingtoneSource(input: string | null | undefined): RingtoneSource | null {
  const raw = (input ?? '').trim();
  if (!raw) return null;
  if (/^(https?|blob|data|asset|tauri):/i.test(raw)) return { kind: 'url', value: raw };
  if (/\.(mp3|wav|ogg|m4a|aac|flac|opus)$/i.test(raw)) return { kind: 'file', value: raw };
  return null;
}

/** Only offer the custom style once a usable file has been chosen. */
export function availableStyles(customSource: RingtoneSource | null): RingbackStyle[] {
  return customSource ? ['classic', 'melody', 'custom', 'off'] : ['classic', 'melody', 'off'];
}

/** Cycle for the toolbar button, skipping styles that are not available. */
export function nextRingbackStyle(
  style: RingbackStyle,
  styles: RingbackStyle[] = RINGBACK_STYLES,
): RingbackStyle {
  const index = styles.indexOf(style);
  return styles[(index + 1) % styles.length];
}

export interface RingbackAudio {
  createOscillator: () => {
    type: string;
    frequency: { value: number };
    connect: (node: unknown) => void;
    start: (when: number) => void;
    stop: (when: number) => void;
  };
  createGain: () => {
    gain: {
      value: number;
      setValueAtTime?: (value: number, when: number) => void;
      linearRampToValueAtTime?: (value: number, when: number) => void;
    };
    connect: (node: unknown) => void;
  };
  destination: unknown;
  currentTime: number;
  close: () => Promise<void>;
  resume?: () => Promise<void>;
}

export interface RingbackElement {
  src: string;
  loop: boolean;
  volume: number;
  play: () => Promise<void> | void;
  pause: () => void;
  currentTime: number;
}

export interface RingbackDeps {
  createAudio: () => RingbackAudio;
  /** Element used to loop a user-supplied ringtone file. */
  createAudioElement: (src: string) => RingbackElement;
  setTimeout: (handler: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

const DEFAULT_GAIN = 0.09;
const CUSTOM_VOLUME = 0.35;

export class Ringback {
  private audio: RingbackAudio | null = null;
  private element: RingbackElement | null = null;
  private timer: unknown = null;
  private style: RingbackStyle = 'classic';
  private source: RingtoneSource | null = null;
  private playing = false;

  constructor(private readonly deps: RingbackDeps) {}

  isPlaying(): boolean {
    return this.playing;
  }

  /** The file or URL used for the `custom` style, if one was chosen. */
  setSource(source: RingtoneSource | null): void {
    this.source = source;
  }

  start(style: RingbackStyle = this.style): void {
    this.stop();

    if (style === 'custom') {
      if (!this.source) {
        // No file chosen: fall back rather than dialling in silence.
        this.start('classic');
        return;
      }
      this.style = style;
      this.element = this.deps.createAudioElement(this.source.value);
      this.element.loop = true;
      this.element.volume = CUSTOM_VOLUME;
      this.element.currentTime = 0;
      this.playing = true;
      void Promise.resolve(this.element.play()).catch(() => undefined);
      return;
    }

    const pattern = ringbackPattern(style);
    if (!pattern) {
      this.style = 'off';
      return;
    }
    this.style = style;
    this.audio = this.deps.createAudio();
    void this.audio.resume?.().catch(() => undefined);
    this.playing = true;
    this.schedulePeriod(pattern);
  }

  private schedulePeriod(pattern: RingbackPattern): void {
    const audio = this.audio;
    if (!audio || !this.playing) return;
    const now = audio.currentTime;
    for (const tone of pattern.tones) {
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = tone.frequency;
      const level = DEFAULT_GAIN * (tone.gain ?? 1);
      gain.gain.value = 0;
      const startAt = now + tone.startMs / 1000;
      const endAt = startAt + tone.durationMs / 1000;
      gain.gain.setValueAtTime?.(0, startAt);
      gain.gain.linearRampToValueAtTime?.(level, startAt + 0.02);
      gain.gain.setValueAtTime?.(level, Math.max(startAt + 0.02, endAt - 0.04));
      gain.gain.linearRampToValueAtTime?.(0, endAt);
      oscillator.connect(gain);
      gain.connect(audio.destination);
      oscillator.start(startAt);
      oscillator.stop(endAt + 0.01);
    }
    this.timer = this.deps.setTimeout(() => this.schedulePeriod(pattern), pattern.periodMs);
  }

  stop(): void {
    this.playing = false;
    if (this.timer !== null) {
      this.deps.clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.element) {
      try {
        this.element.pause();
        this.element.currentTime = 0;
      } catch {
        // element already detached
      }
      this.element = null;
    }
    if (this.audio) {
      void this.audio.close().catch(() => undefined);
      this.audio = null;
    }
  }

  setStyle(style: RingbackStyle): void {
    if (this.playing) this.start(style);
    else this.style = style;
  }
}

/** Browser wiring: an AudioContext and a looping <audio> for custom tones. */
export function browserRingbackDeps(): RingbackDeps {
  return {
    createAudio: () => {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) throw new Error('AudioContext is unavailable');
      return new Ctor() as unknown as RingbackAudio;
    },
    createAudioElement: (src) => new Audio(src) as unknown as RingbackElement,
    setTimeout: (handler, ms) => window.setTimeout(handler, ms),
    clearTimeout: (handle) => window.clearTimeout(handle as number),
  };
}
