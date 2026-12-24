import { describe, expect, it } from 'vitest';
import { describeLiveCallError, isLiveCallError } from './errors';

describe('describeLiveCallError', () => {
  it('reads the message the backend sent', () => {
    expect(describeLiveCallError({ code: 'auth_required', message: '请先登录 Codex。' })).toBe(
      '请先登录 Codex。',
    );
  });

  it('falls back to a known code when the message is missing', () => {
    expect(describeLiveCallError({ code: 'auth_required' })).toContain('登录');
    expect(describeLiveCallError({ code: 'provider_misconfigured' })).toContain('网关');
  });

  it('never shows the raw object string', () => {
    // This is what the call bar used to display before the fix.
    expect(describeLiveCallError({ code: 'auth_required', message: '[object Object]' })).not.toBe(
      '[object Object]',
    );
  });

  it('names the code when nothing better is known', () => {
    expect(describeLiveCallError({ code: 'weird_failure' })).toBe('实时语音失败（weird_failure）');
  });

  it('handles a bare string and an Error', () => {
    expect(describeLiveCallError('boom')).toBe('boom');
    expect(describeLiveCallError(new Error('mic denied'))).toBe('mic denied');
  });

  it('has a last resort for shapes it does not recognise', () => {
    expect(describeLiveCallError(null)).toBe('实时语音失败');
    expect(describeLiveCallError(42)).toBe('实时语音失败');
    expect(describeLiveCallError('')).toBe('实时语音失败');
  });
});

describe('isLiveCallError', () => {
  it('accepts backend error objects', () => {
    expect(isLiveCallError({ code: 'x' })).toBe(true);
    expect(isLiveCallError({ message: 'x' })).toBe(true);
  });

  it('rejects Error instances so their message is used instead', () => {
    expect(isLiveCallError(new Error('x'))).toBe(false);
  });

  it('rejects primitives', () => {
    expect(isLiveCallError('x')).toBe(false);
    expect(isLiveCallError(null)).toBe(false);
  });
});
