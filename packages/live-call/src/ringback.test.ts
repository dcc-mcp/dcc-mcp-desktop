import { describe, expect, it, vi } from 'vitest';
import {
  RINGBACK_STYLES,
  Ringback,
  availableStyles,
  nextRingbackStyle,
  resolveRingtoneSource,
  ringbackPattern,
  type RingbackAudio,
} from './ringback';

function fakeAudio() {
  const started: Array<{ frequency: number; start: number; stop: number }> = [];
  const audio: RingbackAudio & { started: typeof started; closed: number } = {
    currentTime: 10,
    destination: {},
    started,
    closed: 0,
    createOscillator: () => {
      const record = { frequency: 0, start: 0, stop: 0 };
      return {
        type: 'sine',
        frequency: {
          get value() {
            return record.frequency;
          },
          set value(next: number) {
            record.frequency = next;
          },
        },
        connect: () => undefined,
        start: (when: number) => {
          record.start = when;
        },
        stop: (when: number) => {
          record.stop = when;
          started.push({ ...record });
        },
      };
    },
    createGain: () => ({
      gain: {
        value: 0,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: () => undefined,
    }),
    close: async () => {
      audio.closed += 1;
    },
  };
  return audio;
}

function harness() {
  const audio = fakeAudio();
  const timers: Array<{ handler: () => void; ms: number }> = [];
  const elements: Array<{
    src: string;
    loop: boolean;
    volume: number;
    currentTime: number;
    play: ReturnType<typeof vi.fn>;
    pause: ReturnType<typeof vi.fn>;
  }> = [];
  const rb = new Ringback({
    createAudio: () => audio,
    createAudioElement: (src) => {
      const element = {
        src,
        loop: false,
        volume: 1,
        currentTime: 5,
        play: vi.fn(),
        pause: vi.fn(),
      };
      elements.push(element);
      return element;
    },
    setTimeout: (handler, ms) => {
      timers.push({ handler, ms });
      return timers.length;
    },
    clearTimeout: vi.fn(),
  });
  return { rb, audio, timers, elements };
}

describe('ringback patterns', () => {
  it('uses the mainland ringback cadence by default', () => {
    const pattern = ringbackPattern('classic')!;
    expect(pattern.periodMs).toBe(5000);
    expect(pattern.tones).toHaveLength(1);
    expect(pattern.tones[0]).toMatchObject({ frequency: 450, startMs: 0, durationMs: 1000 });
  });

  it('offers a melody variant that loops', () => {
    const pattern = ringbackPattern('melody')!;
    expect(pattern.periodMs).toBeGreaterThan(0);
    expect(pattern.tones.length).toBeGreaterThan(3);
    const last = pattern.tones[pattern.tones.length - 1];
    expect(last.startMs + last.durationMs).toBeLessThanOrEqual(pattern.periodMs);
  });

  it('returns nothing when the ringback is switched off', () => {
    expect(ringbackPattern('off')).toBeNull();
  });

  it('cycles through every style and wraps', () => {
    let style = RINGBACK_STYLES[0];
    const seen = [style];
    for (let i = 0; i < RINGBACK_STYLES.length - 1; i += 1) {
      style = nextRingbackStyle(style);
      seen.push(style);
    }
    expect(seen).toEqual(RINGBACK_STYLES);
    expect(nextRingbackStyle(style)).toBe(RINGBACK_STYLES[0]);
  });
});

describe('custom ringtone', () => {
  it('accepts a local audio file', () => {
    expect(resolveRingtoneSource('C:/tones/ring.mp3')).toEqual({
      kind: 'file',
      value: 'C:/tones/ring.mp3',
    });
    expect(resolveRingtoneSource('  /Users/me/a.wav  ')?.kind).toBe('file');
  });

  it('accepts a url or a tauri asset path', () => {
    expect(resolveRingtoneSource('https://x.test/a.mp3')?.kind).toBe('url');
    expect(resolveRingtoneSource('asset://localhost/a.ogg')?.kind).toBe('url');
    expect(resolveRingtoneSource('blob:abc')?.kind).toBe('url');
  });

  it('rejects empty or unknown input so the dial tone is never silently lost', () => {
    expect(resolveRingtoneSource('')).toBeNull();
    expect(resolveRingtoneSource(null)).toBeNull();
    expect(resolveRingtoneSource('C:/tones/notes.txt')).toBeNull();
  });

  it('only offers the custom style once a file exists', () => {
    expect(availableStyles(null)).toEqual(['classic', 'melody', 'off']);
    expect(availableStyles({ kind: 'file', value: 'a.mp3' })).toEqual([
      'classic',
      'melody',
      'custom',
      'off',
    ]);
  });

  it('cycles only through available styles', () => {
    const withoutCustom = availableStyles(null);
    expect(nextRingbackStyle('melody', withoutCustom)).toBe('off');
    const withCustom = availableStyles({ kind: 'file', value: 'a.mp3' });
    expect(nextRingbackStyle('melody', withCustom)).toBe('custom');
    expect(nextRingbackStyle('custom', withCustom)).toBe('off');
  });
});

describe('Ringback', () => {
  it('schedules a tone at the right offset and repeats each period', () => {
    const { rb, audio, timers } = harness();
    rb.start('classic');

    expect(rb.isPlaying()).toBe(true);
    expect(audio.started).toHaveLength(1);
    expect(audio.started[0].frequency).toBe(450);
    expect(audio.started[0].start).toBeCloseTo(10, 5);
    expect(audio.started[0].stop).toBeCloseTo(11.01, 2);
    expect(timers[0].ms).toBe(5000);

    timers[0].handler();
    expect(audio.started).toHaveLength(2);
  });

  it('does not play when the style is off', () => {
    const { rb, audio } = harness();
    rb.start('off');
    expect(rb.isPlaying()).toBe(false);
    expect(audio.started).toHaveLength(0);
  });

  it('stops the loop and closes the context', () => {
    const { rb, audio } = harness();
    rb.start('classic');
    rb.stop();
    expect(rb.isPlaying()).toBe(false);
    expect(audio.closed).toBe(1);
  });

  it('restarts cleanly when the style changes mid-dial', () => {
    const { rb, audio } = harness();
    rb.start('classic');
    rb.setStyle('melody');
    expect(rb.isPlaying()).toBe(true);
    expect(audio.started.length).toBeGreaterThan(1);
    expect(audio.closed).toBe(1);
  });

  it('remembers the style chosen before dialling', () => {
    const { rb } = harness();
    rb.setStyle('melody');
    expect(rb.isPlaying()).toBe(false);
    rb.start();
    expect(rb.isPlaying()).toBe(true);
  });

  it('a stale timer cannot schedule tones after stop', () => {
    const { rb, audio, timers } = harness();
    rb.start('classic');
    const pending = timers[0];
    rb.stop();
    pending.handler();
    expect(audio.started).toHaveLength(1);
  });

  it('loops the chosen file instead of synthesising tones', () => {
    const { rb, elements, audio } = harness();
    rb.setSource({ kind: 'file', value: 'C:/tones/ring.mp3' });
    rb.start('custom');

    expect(elements).toHaveLength(1);
    expect(elements[0].src).toBe('C:/tones/ring.mp3');
    expect(elements[0].loop).toBe(true);
    expect(elements[0].play).toHaveBeenCalled();
    expect(audio.started).toHaveLength(0);
  });

  it('falls back to the classic tone when no file was chosen', () => {
    const { rb, elements, audio } = harness();
    rb.start('custom');
    expect(elements).toHaveLength(0);
    expect(audio.started).toHaveLength(1);
  });

  it('stops the custom tone and rewinds it', () => {
    const { rb, elements } = harness();
    rb.setSource({ kind: 'file', value: 'a.mp3' });
    rb.start('custom');
    rb.stop();
    expect(elements[0].pause).toHaveBeenCalled();
    expect(elements[0].currentTime).toBe(0);
    expect(rb.isPlaying()).toBe(false);
  });
});
