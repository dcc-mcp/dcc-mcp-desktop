import { describe, expect, it } from 'vitest';
import { chatScale, observeChatSize } from './chatScale';

describe('desktop pane scale', () => {
  it('preserves the compact base, grows continuously and caps ultrawide displays', () => {
    expect(chatScale(380, 860)).toBe(0);
    expect(chatScale(1080, 720)).toBeCloseTo(.1);
    expect(chatScale(1440, 900)).toBeGreaterThan(.3);
    expect(chatScale(1920, 1080)).toBeGreaterThan(.6);
    expect(chatScale(2500, 1330)).toBe(1);
    expect(chatScale(5120, 2160)).toBe(1);
    expect(chatScale(2800, 560)).toBe(0);
    expect(chatScale(720, 1600)).toBe(0);
    for (let w = 380; w <= 3000; w++) {
      expect(Math.abs(chatScale(w + 1, 1600) - chatScale(w, 1600))).toBeLessThan(.002);
    }
  });

  it('uses current pane dimensions for splitters and restore, ignoring hidden zero-size frames', () => {
    let written = '';
    const pane = { clientWidth: 2500, clientHeight: 1330, style: {
      setProperty: (key: string, value: string) => {
        if (key === '--chat-height') expect(value).toBe('1330px');
        else { expect(key).toBe('--chat-growth'); written = value; }
      },
    } };
    const changes: boolean[] = [];
    const measure = observeChatSize(pane as unknown as HTMLElement, small => changes.push(small));
    measure();
    expect(Number(written)).toBe(1);
    pane.clientWidth = 0;
    measure();
    expect(Number(written)).toBe(1);
    pane.clientWidth = 380;
    measure();
    expect(Number(written)).toBe(0);
    pane.clientWidth = 412;
    measure();
    pane.clientWidth = 1920;
    measure();
    expect(Number(written)).toBeGreaterThan(.6);
    expect(changes).toEqual([false, true, false]);
  });
});
