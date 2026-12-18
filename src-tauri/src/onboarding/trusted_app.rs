//! Fixed application install roots and process metadata only. No UI, account or document access.
use std::path::PathBuf;

#[cfg(windows)]
pub fn installation(relative: &str) -> Option<PathBuf> {
    use windows::Win32::{
        System::Com::CoTaskMemFree,
        UI::Shell::{
            FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86, SHGetKnownFolderPath, KF_FLAG_DEFAULT,
        },
    };
    for id in [FOLDERID_ProgramFilesX86, FOLDERID_ProgramFiles] {
        // SAFETY: Windows allocates a terminated known-folder path, freed after conversion.
        let Ok(raw) = (unsafe { SHGetKnownFolderPath(&id, KF_FLAG_DEFAULT, None) }) else {
            continue;
        };
        let path = unsafe { raw.to_string() };
        unsafe { CoTaskMemFree(Some(raw.0.cast())) };
        let Ok(root) = path.map(PathBuf::from) else {
            continue;
        };
        let Ok(root) = root.canonicalize() else {
            continue;
        };
        let file = root.join(relative);
        if file.is_file() && file.canonicalize().ok().as_ref() == Some(&file) {
            return Some(file);
        }
    }
    None
}

#[cfg(not(windows))]
pub fn installation(_: &str) -> Option<PathBuf> {
    None
}

#[cfg(windows)]
pub fn identity(pid: u32, relative: &str) -> Result<u64, &'static str> {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME},
        System::Threading::{
            GetProcessTimes, OpenProcess, QueryFullProcessImageNameW,
            PROCESS_QUERY_LIMITED_INFORMATION,
        },
    };
    let expected = installation(relative).ok_or("installation")?;
    let mut birth = FILETIME::default();
    let mut exit = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    let mut path = vec![0u16; 32768];
    let mut length = path.len() as u32;
    // SAFETY: query-only process handle, initialized out-buffers, closed on every path.
    let valid = unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return Err("changed");
        }
        let valid = QueryFullProcessImageNameW(handle, 0, path.as_mut_ptr(), &mut length) != 0
            && GetProcessTimes(handle, &mut birth, &mut exit, &mut kernel, &mut user) != 0;
        CloseHandle(handle);
        valid
    };
    if !valid {
        return Err("changed");
    }
    let exe =
        PathBuf::from(String::from_utf16(&path[..length as usize]).map_err(|_| "installation")?);
    if exe.canonicalize().ok().as_ref() != Some(&expected) {
        return Err("installation");
    }
    Ok((u64::from(birth.dwHighDateTime) << 32) | u64::from(birth.dwLowDateTime))
}

#[cfg(not(windows))]
pub fn identity(_: u32, _: &str) -> Result<u64, &'static str> {
    Err("unsupported")
}

#[cfg(windows)]
pub fn running(executable: &str) -> Result<bool, &'static str> {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, GetLastError, ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE},
        System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        },
    };
    // SAFETY: a read-only process snapshot, released on every exit. Only
    // compare the executable name. Never read window titles or arguments.
    unsafe {
        let handle = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if handle == INVALID_HANDLE_VALUE {
            return Err("tray");
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut present = Process32FirstW(handle, &mut entry);
        let state = loop {
            if present == 0 {
                break if GetLastError() == ERROR_NO_MORE_FILES {
                    Ok(false)
                } else {
                    Err("tray")
                };
            }
            let len = entry
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(entry.szExeFile.len());
            if String::from_utf16_lossy(&entry.szExeFile[..len]).eq_ignore_ascii_case(executable) {
                break Ok(true);
            }
            present = Process32NextW(handle, &mut entry);
        };
        CloseHandle(handle);
        state
    }
}

#[cfg(not(windows))]
pub fn running(_: &str) -> Result<bool, &'static str> {
    Err("unsupported")
}

#[cfg(windows)]
#[test]
fn refuses_a_duplicate_even_without_a_window() {
    let binary = std::env::current_exe().unwrap();
    assert!(running(binary.file_name().unwrap().to_str().unwrap()).unwrap());
}
