import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyTextToClipboard } from './copyTextToClipboard';

afterEach(() => { vi.unstubAllGlobals(); });

describe('copyTextToClipboard', () => {
  const text = '    中文与表情 🐢\r\n第二行\n\n';

  it('writes the original text immediately and waits for the clipboard promise', async () => {
    let finish!: () => void;
    const clipboard = {
      writeText: vi.fn((_value: string) => new Promise<void>(resolve => { finish = resolve; })),
      readText: vi.fn(),
    };
    vi.stubGlobal('navigator', { clipboard });
    const done = vi.fn();
    const pending = copyTextToClipboard(text).then(done);
    expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith(text);
    expect(clipboard.writeText.mock.contexts[0]).toBe(clipboard);
    await Promise.resolve();
    expect(done).not.toHaveBeenCalled();
    finish();
    await pending;
    expect(done).toHaveBeenCalledOnce();
    expect(clipboard.readText).not.toHaveBeenCalled();
  });

  it.each([undefined, {}, { clipboard: {} }])('rejects an unavailable writer (%j)', async runtime => {
    vi.stubGlobal('navigator', runtime);
    await expect(copyTextToClipboard(text)).rejects.toThrow();
  });

  it('does not clear the clipboard for an empty payload', async () => {
    const writeText = vi.fn();
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await expect(copyTextToClipboard('')).rejects.toThrow();
    expect(writeText).not.toHaveBeenCalled();
  });

  it('does not treat a host stub without a completion promise as success', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn() } });
    await expect(copyTextToClipboard(text)).rejects.toThrow();
  });

  it('propagates denial without retrying, reading or manipulating the focused selection', async () => {
    const denied = new DOMException('Blocked', 'NotAllowedError');
    const writeText = vi.fn().mockRejectedValue(denied);
    const readText = vi.fn();
    const doc = { execCommand: vi.fn(), createElement: vi.fn(), getSelection: vi.fn() };
    vi.stubGlobal('document', doc);
    vi.stubGlobal('navigator', { clipboard: { writeText, readText }, userActivation: { isActive: true } });
    await expect(copyTextToClipboard(text)).rejects.toBe(denied);
    expect(writeText).toHaveBeenCalledOnce();
    expect(readText).not.toHaveBeenCalled();
    expect(doc.execCommand).not.toHaveBeenCalled();
    expect(doc.createElement).not.toHaveBeenCalled();
    expect(doc.getSelection).not.toHaveBeenCalled();
  });

  it('propagates synchronous errors from the host', async () => {
    const error = new Error('Clipboard unavailable');
    vi.stubGlobal('navigator', { get clipboard() { throw error; } });
    await expect(copyTextToClipboard(text)).rejects.toBe(error);
  });
});
