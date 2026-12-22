import { invoke } from '@tauri-apps/api/core';
import type { NativeClipboardReadResult } from '../types/workbench';

/**
 * Read Windows CF_HDROP paths only in response to a user paste event.
 * Browsers that expose DataTransfer files never need this fallback.
 */
export async function readNativeClipboardFiles(): Promise<NativeClipboardReadResult> {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
    return { files: [], rejected: [] };
  }
  try {
    const result = await invoke<NativeClipboardReadResult>('read_clipboard_files');
    return {
      files: Array.isArray(result?.files) ? result.files : [],
      rejected: Array.isArray(result?.rejected) ? result.rejected : [],
    };
  } catch {
    return {
      files: [],
      rejected: ['当前运行时无法读取 Windows 文件剪贴板'],
    };
  }
}
