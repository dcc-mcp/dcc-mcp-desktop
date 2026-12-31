//! Check the installed DCC-CUA image without starting or stopping a host.

use std::fs::{self, File, OpenOptions};
use std::io::ErrorKind;
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use windows_sys::Win32::Foundation::{ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
};

// Stable command errors are translated by the updater without exposing OS paths.
const ACCESS_ERROR: &str = "DCC_BUDDY_CUA_ACCESS";
const BUSY_ERROR: &str = "DCC_BUDDY_CUA_BUSY";
const STALE_ERROR: &str = "DCC_BUDDY_CUA_STALE";
const STALE_BACKUP_SUFFIX: &str = ".stale-backup";

#[derive(Default)]
pub(super) struct Reservation {
    handle: Option<File>,
    stale_backup: Option<(PathBuf, PathBuf)>,
}

/// Shared reservation handle released inside Tauri's `on_before_exit` hook so the
/// bundled DCC-CUA static sidecar stays protected through verify and extract until
/// immediately before the OS installer is launched.
#[derive(Clone, Default)]
pub(super) struct ReservationSlot(Arc<Mutex<Reservation>>);

impl ReservationSlot {
    pub(super) fn store(&self, reservation: Reservation) {
        let prev = std::mem::replace(
            &mut *self.0.lock().unwrap_or_else(PoisonError::into_inner),
            reservation,
        );
        drop(prev.handle);
        if let Some((original, backup)) = prev.stale_backup {
            let _ = fs::rename(&backup, &original);
        }
    }

    /// Release the reservation immediately before handing off to the OS installer.
    pub(super) fn release(&self) {
        let reservation =
            std::mem::take(&mut *self.0.lock().unwrap_or_else(PoisonError::into_inner));
        drop(reservation.handle);
        if let Some((_, backup)) = reservation.stale_backup {
            let _ = fs::remove_file(backup);
        }
    }

    /// Release the reservation and restore any stale sidecar moved aside for a
    /// failed update attempt so the existing installation stays intact.
    pub(super) fn restore(&self) {
        let reservation =
            std::mem::take(&mut *self.0.lock().unwrap_or_else(PoisonError::into_inner));
        drop(reservation.handle);
        if let Some((original, backup)) = reservation.stale_backup {
            let _ = fs::rename(&backup, &original);
        }
    }
}

/// Read-only preflight check used before downloading an installer. Never moves or
/// removes the installed sidecar so a failed download preserves the current copy.
pub(super) fn check_bundled_cua() -> Result<(), String> {
    let desktop = std::env::current_exe().map_err(|_| ACCESS_ERROR)?;
    check_at(&desktop)
}

fn check_at(desktop: &Path) -> Result<(), String> {
    match reserve_at(desktop) {
        Ok(file) => {
            drop(file);
            Ok(())
        }
        Err(BUSY_ERROR) if !has_running_bundled_cua() => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

/// The installer replaces the sibling sidecar, regardless of which CUA is on PATH.
/// Keep the non-truncating handle through shutdown so the image cannot start again
/// between this check and the installer handoff.
pub(super) fn reserve_bundled_cua() -> Result<Reservation, String> {
    let desktop = std::env::current_exe().map_err(|_| ACCESS_ERROR)?;
    reserve_with_backup(&desktop, has_running_bundled_cua)
}

fn reserve_with_backup<F>(desktop: &Path, is_running: F) -> Result<Reservation, String>
where
    F: FnOnce() -> bool,
{
    match reserve_at(desktop) {
        Ok(handle) => Ok(Reservation {
            handle,
            stale_backup: None,
        }),
        Err(BUSY_ERROR) if !is_running() => {
            // A stale handle can survive a failed helper launch or an interrupted
            // update. Move only this application's sidecar to a restorable backup
            // so a later install failure restores the existing binary intact.
            let image = desktop
                .parent()
                .ok_or_else(|| ACCESS_ERROR.to_string())?
                .join(cua_sidecar_name());
            let backup = desktop
                .parent()
                .ok_or_else(|| ACCESS_ERROR.to_string())?
                .join(format!("{}{STALE_BACKUP_SUFFIX}", cua_sidecar_name()));
            let _ = fs::remove_file(&backup);
            match fs::rename(&image, &backup) {
                Ok(()) => Ok(Reservation {
                    handle: None,
                    stale_backup: Some((image, backup)),
                }),
                Err(error) if error.kind() == ErrorKind::NotFound => Ok(Reservation::default()),
                Err(_) => Err(STALE_ERROR.to_string()),
            }
        }
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(windows)]
fn has_running_bundled_cua() -> bool {
    let Ok(output) = std::process::Command::new("tasklist")
        .args(["/FI", "IMAGENAME eq dcc-cua.exe", "/FO", "CSV", "/NH"])
        .output()
    else {
        return true;
    };
    if !output.status.success() {
        return true;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    text.lines()
        .any(|line| line.trim_start().starts_with("\"dcc-cua.exe\""))
}

fn cua_sidecar_name() -> &'static str {
    if cfg!(windows) {
        "dcc-cua.exe"
    } else {
        "dcc-cua"
    }
}

#[cfg(not(windows))]
fn has_running_bundled_cua() -> bool {
    false
}

fn reserve_at(desktop: &Path) -> Result<Option<File>, &'static str> {
    let image = desktop
        .parent()
        .ok_or(ACCESS_ERROR)?
        .join(cua_sidecar_name());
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

    #[test]
    fn reservation_slot_blocks_relaunches_until_before_exit_release() {
        let root = tempfile::tempdir().unwrap();
        let desktop = root.path().join("dcc-mcp-desktop.exe");
        let image = root.path().join("dcc-cua.exe");
        let windows = std::env::var_os("SystemRoot").unwrap();
        let fixture = Path::new(&windows).join("System32/cmd.exe");
        fs::copy(&fixture, &image).unwrap();

        let slot = ReservationSlot::default();
        let hook_slot = slot.clone();
        slot.store(Reservation {
            handle: reserve_at(&desktop).unwrap(),
            stale_backup: None,
        });

        // While held across verify and extract, launching the image fails with a
        // sharing violation (ERROR_SHARING_VIOLATION = 32).
        let blocked_launch = Command::new(&image)
            .args(["/D", "/Q", "/C", "exit 0"])
            .env_clear()
            .env("SystemRoot", &windows)
            .current_dir(root.path())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();
        assert_eq!(
            blocked_launch.unwrap_err().raw_os_error(),
            Some(ERROR_SHARING_VIOLATION as i32)
        );

        // Releasing from the cloned hook handle immediately lifts the reservation.
        hook_slot.release();
        let status = Command::new(&image)
            .args(["/D", "/Q", "/C", "exit 0"])
            .env_clear()
            .env("SystemRoot", &windows)
            .current_dir(root.path())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .unwrap();
        assert!(status.success());
        assert_eq!(fs::read(image).unwrap(), fs::read(fixture).unwrap());
    }

    #[test]
    fn restore_recovers_stale_sidecar_backup_and_release_cleans_it_up() {
        let root = tempfile::tempdir().unwrap();
        let image = root.path().join("dcc-cua.exe");
        let backup = root.path().join("dcc-cua.exe.stale-backup");
        fs::write(&backup, b"previous sidecar").unwrap();

        let slot = ReservationSlot::default();
        slot.store(Reservation {
            handle: None,
            stale_backup: Some((image.clone(), backup.clone())),
        });
        slot.restore();
        assert_eq!(fs::read(&image).unwrap(), b"previous sidecar");
        assert!(!backup.exists());

        fs::rename(&image, &backup).unwrap();
        slot.store(Reservation {
            handle: None,
            stale_backup: Some((image.clone(), backup.clone())),
        });
        slot.release();
        assert!(!image.exists());
        assert!(!backup.exists());
    }
}
