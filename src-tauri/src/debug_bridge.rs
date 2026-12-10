//! Automation bridge: a gated CDP endpoint for the embedded WebView2.
//!
//! The desktop shell has to be testable without a human clicking. WebView2
//! ignores `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` here because the webview is
//! created with explicit browser arguments, so the only supported switch that
//! survives is the WebView2 *policy*, which Chromium applies on top of the
//! programmatic arguments and which is scoped to this executable.
//!
//! Debug builds turn it on automatically so automation works out of the box;
//! release builds expose it through Settings and require a restart, because the
//! policy is read while the webview is being created.

#![cfg_attr(not(target_os = "windows"), allow(dead_code))]

use serde::Serialize;

pub const CDP_PORT: u16 = 9333;

const POLICY_KEY: &str = r"Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DebugBridgeStatus {
    /// True when this binary was built with debug assertions (developer build).
    pub development_build: bool,
    /// True when the CDP policy is present for this executable.
    pub enabled: bool,
    pub port: u16,
    /// The value another tool should connect to, when enabled.
    pub endpoint: String,
    /// True when a change was recorded but only applies after a restart.
    pub restart_required: bool,
}

/// Chromium expects `--flag` tokens here; keep it derived from one constant so
/// the status text and the registry value can never disagree.
pub fn browser_arguments() -> String {
    format!("--remote-debugging-port={CDP_PORT}")
}

/// The policy value name is the executable *file name* (not the full path):
/// WebView2 matches `--webview-exe-name` in the browser process command line.
pub fn policy_value_name(exe_path: &str) -> String {
    std::path::Path::new(exe_path)
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| exe_path.to_string())
}

pub fn status(enabled: bool, restart_required: bool) -> DebugBridgeStatus {
    DebugBridgeStatus {
        development_build: cfg!(debug_assertions),
        enabled,
        port: CDP_PORT,
        endpoint: format!("http://127.0.0.1:{CDP_PORT}/json/list"),
        restart_required,
    }
}

#[cfg(windows)]
mod registry {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW,
        RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_ALL_ACCESS, KEY_READ, REG_OPTION_NON_VOLATILE,
        REG_SZ,
    };

    use super::{browser_arguments, policy_value_name, POLICY_KEY};

    fn wide(value: &str) -> Vec<u16> {
        OsStr::new(value)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    struct Key(HKEY);

    impl Drop for Key {
        fn drop(&mut self) {
            // SAFETY: the handle came from a successful RegCreate/RegOpen call.
            unsafe {
                RegCloseKey(self.0);
            }
        }
    }

    fn open_read() -> Option<Key> {
        let path = wide(POLICY_KEY);
        let mut handle: HKEY = std::ptr::null_mut();
        // SAFETY: `path` is NUL-terminated and `handle` is a valid out pointer.
        let rc =
            unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, path.as_ptr(), 0, KEY_READ, &mut handle) };
        (rc == ERROR_SUCCESS).then_some(Key(handle))
    }

    pub fn is_enabled(exe_path: &str) -> bool {
        let Some(key) = open_read() else {
            return false;
        };
        let name = wide(&policy_value_name(exe_path));
        let mut size = 0u32;
        // SAFETY: size probe only; a null data pointer is allowed here.
        let rc = unsafe {
            RegQueryValueExW(
                key.0,
                name.as_ptr(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut size,
            )
        };
        rc == ERROR_SUCCESS
    }

    pub fn set_enabled(exe_path: &str, enabled: bool) -> Result<(), String> {
        let path = wide(POLICY_KEY);
        let mut handle: HKEY = std::ptr::null_mut();
        let mut disposition = 0u32;
        // SAFETY: all pointers reference live locals for the duration of the call.
        let rc = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                path.as_ptr(),
                0,
                std::ptr::null_mut(),
                REG_OPTION_NON_VOLATILE,
                KEY_ALL_ACCESS,
                std::ptr::null_mut(),
                &mut handle,
                &mut disposition,
            )
        };
        if rc != ERROR_SUCCESS {
            return Err(format!(
                "could not open the WebView2 policy key (code {rc})"
            ));
        }
        let key = Key(handle);
        let name = wide(&policy_value_name(exe_path));

        if enabled {
            let value = wide(&browser_arguments());
            let bytes = value.len() * std::mem::size_of::<u16>();
            // SAFETY: `value` is NUL-terminated UTF-16 of exactly `bytes` length.
            let rc = unsafe {
                RegSetValueExW(
                    key.0,
                    name.as_ptr(),
                    0,
                    REG_SZ,
                    value.as_ptr() as *const u8,
                    bytes as u32,
                )
            };
            return if rc == ERROR_SUCCESS {
                Ok(())
            } else {
                Err(format!(
                    "could not write the debug bridge policy (code {rc})"
                ))
            };
        }

        // SAFETY: the key is open; a missing value is treated as success.
        let rc = unsafe { RegDeleteValueW(key.0, name.as_ptr()) };
        if rc == ERROR_SUCCESS || rc == ERROR_FILE_NOT_FOUND {
            Ok(())
        } else {
            Err(format!(
                "could not remove the debug bridge policy (code {rc})"
            ))
        }
    }
}

fn executable_path() -> Result<String, String> {
    std::env::current_exe()
        .map(|path| path.to_string_lossy().to_string())
        .map_err(|error| format!("could not resolve the executable path: {error}"))
}

pub fn is_enabled() -> bool {
    #[cfg(windows)]
    {
        if let Ok(exe) = executable_path() {
            return registry::is_enabled(&exe);
        }
    }
    false
}

pub fn set_enabled(enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let exe = executable_path()?;
        return registry::set_enabled(&exe, enabled);
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Err("the debug bridge is only implemented on Windows".to_string())
    }
}

/// Debug builds keep automation on by default; release builds respect the
/// stored setting so a shipped app is not silently debuggable.
pub fn ensure_development_default() {
    if !cfg!(debug_assertions) {
        return;
    }
    if !is_enabled() {
        let _ = set_enabled(true);
    }
}

pub fn current_status(restart_required: bool) -> DebugBridgeStatus {
    status(is_enabled(), restart_required)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_carry_the_port() {
        assert_eq!(browser_arguments(), "--remote-debugging-port=9333");
    }

    #[test]
    fn status_exposes_a_connectable_endpoint() {
        let value = status(false, false);
        assert_eq!(value.port, CDP_PORT);
        assert_eq!(value.endpoint, "http://127.0.0.1:9333/json/list");
        assert!(!value.enabled);
    }

    #[test]
    fn policy_name_is_the_executable_file_name() {
        // WebView2 matches the browser process flag `--webview-exe-name`.
        assert_eq!(
            policy_value_name(r"C:\Apps\DCC Buddy\dcc-mcp-desktop.exe"),
            "dcc-mcp-desktop.exe"
        );
    }

    #[test]
    fn development_build_flag_matches_the_compilation_profile() {
        assert_eq!(
            status(false, false).development_build,
            cfg!(debug_assertions)
        );
    }
}
