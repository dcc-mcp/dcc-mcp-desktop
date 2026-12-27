//! Check the installed DCC-CUA image without starting or stopping a host.

use std::fs::{self, File, OpenOptions};
use std::io::ErrorKind;
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::path::Path;
use windows_sys::Win32::Foundation::{ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
};

// Stable command errors are translated by the updater without exposing OS paths.
const ACCESS_ERROR: &str = "DCC_BUDDY_CUA_ACCESS";
const BUSY_ERROR: &str = "DCC_BUDDY_CUA_BUSY";

/// The installer replaces the sibling sidecar, regardless of which CUA is on PATH.
/// Keep the non-truncating handle through shutdown so the image cannot start again
/// between this check and the installer handoff.
pub(super) fn reserve_bundled_cua() -> Result<Option<File>, String> {
    let desktop = std::env::current_exe().map_err(|_| ACCESS_ERROR)?;
    reserve_at(&desktop).map_err(str::to_owned)
}

fn reserve_at(desktop: &Path) -> Result<Option<File>, &'static str> {
    let image = desktop.parent().ok_or(ACCESS_ERROR)?.join("dcc-cua.exe");
    match fs::symlink_metadata(&image) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Ok(metadata)
            if metadata.is_file()
                && metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 => {}
        _ => return Err(ACCESS_ERROR),
    }

    // OPEN_EXISTING only. Never create, truncate, rename, or patch a sidecar.
    let file = OpenOptions::new()
        .write(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(image)
        .map_err(|error| match error.raw_os_error().map(|code| code as u32) {
            Some(ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION) => BUSY_ERROR,
            _ => ACCESS_ERROR,
        })?;
    Ok(Some(file))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

    #[test]
    fn absent_sidecar_is_optional_but_invalid_targets_block_installation() {
        let root = tempfile::tempdir().unwrap();
        let desktop = root.path().join("dcc-mcp-desktop.exe");
        let image = root.path().join("dcc-cua.exe");
        assert!(reserve_at(&desktop).unwrap().is_none());
        assert!(!image.exists());
        fs::create_dir(&image).unwrap();
        assert_eq!(reserve_at(&desktop).unwrap_err(), ACCESS_ERROR);
    }

    #[test]
    fn a_sharing_violation_is_retryable_without_writing_any_bytes() {
        let root = tempfile::tempdir().unwrap();
        let desktop = root.path().join("dcc-mcp-desktop.exe");
        let image = root.path().join("dcc-cua.exe");
        fs::write(&image, b"local build").unwrap();
        let lock = OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&image)
            .unwrap();
        assert_eq!(reserve_at(&desktop).unwrap_err(), BUSY_ERROR);
        drop(lock);
        let reservation = reserve_at(&desktop).unwrap().unwrap();
        drop(reservation);
        assert_eq!(fs::read(image).unwrap(), b"local build");
    }

    #[test]
    fn a_running_image_blocks_only_its_own_installation_until_it_exits() {
        let root = tempfile::tempdir().unwrap();
        let desktop = root.path().join("dcc-mcp-desktop.exe");
        let image = root.path().join("dcc-cua.exe");
        let windows = std::env::var_os("SystemRoot").unwrap();
        let fixture = Path::new(&windows).join("System32/cmd.exe");
        fs::copy(&fixture, &image).unwrap();
        let other = root.path().join("other installation");
        fs::create_dir(&other).unwrap();
        fs::copy(&fixture, other.join("dcc-cua.exe")).unwrap();

        // The disposable shell waits only for EOF on our pipe. Disable AutoRun
        // and never execute a command, contact CUA, or enumerate other processes.
        let mut child = Command::new(&image)
            .args(["/D", "/Q"])
            .env_clear()
            .env("SystemRoot", windows)
            .current_dir(root.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .unwrap();
        let blocked = reserve_at(&desktop);
        let independent = reserve_at(&other.join("dcc-mcp-desktop.exe"));
        let running = child.try_wait().unwrap().is_none();
        drop(child.stdin.take());
        child.wait().unwrap();

        assert_eq!(blocked.unwrap_err(), BUSY_ERROR);
        assert!(independent.unwrap().is_some());
        assert!(running);
        assert!(reserve_at(&desktop).unwrap().is_some());
        assert_eq!(fs::read(image).unwrap(), fs::read(fixture).unwrap());
    }
}
