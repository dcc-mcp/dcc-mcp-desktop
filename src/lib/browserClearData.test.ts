import { describe, expect, it } from 'vitest';
import {
  CLEAR_BROWSER_DATA_UNAVAILABLE_NOTICE,
  clearBrowserDataNotice,
  interpretClearBrowserDataResult,
} from './browserClearData';

describe('interpretClearBrowserDataResult', () => {
  it('classifies a successful native clear as cleared', () => {
    expect(interpretClearBrowserDataResult(true)).toBe('cleared');
  });

  it('classifies a missing webview as unavailable, never as an empty profile', () => {
    expect(interpretClearBrowserDataResult(false)).toBe('unavailable');
  });
});

describe('clearBrowserDataNotice', () => {
  it('keeps the success notice for a completed clear', () => {
    expect(clearBrowserDataNotice('cleared')).toContain('已清除');
  });

  it('states that clearing did not run and asks the user to retry when unavailable', () => {
    const notice = clearBrowserDataNotice('unavailable');
    expect(notice).toContain('未执行清除');
    expect(notice).toContain('重试');
    expect(notice).not.toContain('没有需要清除的数据');
    expect(notice).not.toContain('已清除');
  });

  it('does not claim an empty profile outside Tauri either', () => {
    expect(CLEAR_BROWSER_DATA_UNAVAILABLE_NOTICE).toContain('不支持');
    expect(CLEAR_BROWSER_DATA_UNAVAILABLE_NOTICE).toContain('重试');
    expect(CLEAR_BROWSER_DATA_UNAVAILABLE_NOTICE).not.toContain('没有需要清除的数据');
  });
});
