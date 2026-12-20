use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeClipboardFile {
    pub path: String,
    pub name: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeClipboardReadResult {
    pub files: Vec<NativeClipboardFile>,
    pub rejected: Vec<String>,
}

#[tauri::command]
pub fn read_clipboard_files() -> Result<NativeClipboardReadResult, String> {
    read_clipboard_files_impl()
}

#[cfg(not(windows))]
fn read_clipboard_files_impl() -> Result<NativeClipboardReadResult, String> {
    Ok(NativeClipboardReadResult {
        files: Vec::new(),
        rejected: vec!["当前运行时不支持 Windows 文件剪贴板".to_string()],
    })
}

#[cfg(windows)]
fn read_clipboard_files_impl() -> Result<NativeClipboardReadResult, String> {
    use std::ffi::c_void;
    use std::path::PathBuf;
    use std::ptr::null_mut;

    const CF_HDROP: u32 = 15;
    type Bool = i32;
    type Handle = *mut c_void;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn OpenClipboard(window: Handle) -> Bool;
        fn CloseClipboard() -> Bool;
        fn GetClipboardData(format: u32) -> Handle;
    }
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn DragQueryFileW(drop: Handle, index: u32, buffer: *mut u16, length: u32) -> u32;
    }

    struct ClipboardGuard;
    impl Drop for ClipboardGuard {
        fn drop(&mut self) {
            // The clipboard is opened only for the duration of this explicit
            // paste request and is always released before returning to Tauri.
            unsafe {
                CloseClipboard();
            }
        }
    }

    if unsafe { OpenClipboard(null_mut()) } == 0 {
        return Err("Windows 剪贴板当前不可用".to_string());
    }
    let _clipboard = ClipboardGuard;
    let handle = unsafe { GetClipboardData(CF_HDROP) };
    if handle.is_null() {
        return Ok(NativeClipboardReadResult {
            files: Vec::new(),
            rejected: Vec::new(),
        });
    }

    let count = unsafe { DragQueryFileW(handle, u32::MAX, null_mut(), 0) };
    let mut paths = Vec::with_capacity(count as usize);
    for index in 0..count {
        let length = unsafe { DragQueryFileW(handle, index, null_mut(), 0) } as usize;
        if length == 0 {
            continue;
        }
        let mut buffer = vec![0u16; length + 1];
        let written =
            unsafe { DragQueryFileW(handle, index, buffer.as_mut_ptr(), buffer.len() as u32) }
                as usize;
        if written == 0 {
            continue;
        }
        buffer.truncate(written);
        paths.push(PathBuf::from(String::from_utf16_lossy(&buffer)));
    }

    let mut result = NativeClipboardReadResult {
        files: Vec::new(),
        rejected: Vec::new(),
    };
    let mut seen = std::collections::HashSet::new();
    for path in paths {
        let display = path.to_string_lossy().to_string();
        if !seen.insert(display.to_ascii_lowercase()) {
            continue;
        }
        let metadata = match std::fs::metadata(&path) {
            Ok(metadata) => metadata,
            Err(_) => {
                result.rejected.push(format!("无法访问文件：{display}"));
                continue;
            }
        };
        if metadata.is_dir() {
            result.rejected.push(format!("已跳过文件夹：{display}"));
            continue;
        }
        let name = path
            .file_name()
            .and_then(|value| value.to_str())
            .filter(|value| !value.is_empty())
            .unwrap_or(display.as_str())
            .to_string();
        result.files.push(NativeClipboardFile {
            path: display,
            name,
            size_bytes: metadata.len(),
        });
    }
    Ok(result)
}

#[cfg(all(test, not(windows)))]
mod tests {
    use super::read_clipboard_files_impl;

    #[test]
    fn unsupported_platform_reports_a_clear_result() {
        let result = read_clipboard_files_impl().expect("clipboard probe should return a result");
        assert!(result.files.is_empty());
        assert!(!result.rejected.is_empty());
    }
}
