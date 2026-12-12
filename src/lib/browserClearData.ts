export type ClearBrowserDataResult = 'cleared' | 'unavailable';

/**
 * Classifies a native clear-browsing-data invocation result.
 *
 * `false` means the embedded browser webview was missing, so no deletion ran.
 * It must never be described as an empty profile: persisted cookies from a
 * previous session may still exist. Callers use this to keep the success
 * notice strictly separate from the unavailable case.
 */
export function interpretClearBrowserDataResult(cleared: boolean): ClearBrowserDataResult {
  return cleared ? 'cleared' : 'unavailable';
}

/** User-facing notice for each classified clear result. */
export function clearBrowserDataNotice(result: ClearBrowserDataResult): string {
  return result === 'cleared'
    ? '已清除内置浏览器的 Cookie、缓存和站点数据。'
    : '内置浏览器当前不可用,未执行清除。请打开内置浏览器后重试;此前保存的数据可能仍然存在。';
}

/** Shown when the app is not running inside Tauri (no native clear command). */
export const CLEAR_BROWSER_DATA_UNAVAILABLE_NOTICE =
  '当前环境不支持清除内置浏览器数据。请在桌面客户端中打开内置浏览器后重试。';
