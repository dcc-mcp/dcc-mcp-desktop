//! Bounded continuation for WebView2 locks that can outlive Desktop itself.

use super::owned::Directory;
use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::os::windows::io::AsHandle;
use std::os::windows::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{
    ERROR_DIR_NOT_EMPTY, ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION,
};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

const WORKER: &str = "DCC_BUDDY_ISOLATED_PROFILE_CLEANUP";
const TIME_LIMIT: Duration = Duration::from_secs(12);
const MAX_RETRIES: usize = 28;

pub(super) fn transient(error: &io::Error) -> bool {
    matches!(
        error.raw_os_error().map(|code| code as u32),
        Some(ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION | ERROR_DIR_NOT_EMPTY)
    )
}

pub(super) fn command(directory: &Directory) -> io::Result<Command> {
    let (handle, proof) = directory.transfer()?;
    let parent = directory.path().parent().expect("a private temporary root");
    let mut command = Command::new(std::env::current_exe()?);
    // The worker enters Profile::create before Tauri builds any windows.
    // Bypass the portable launcher without inheriting a real broker token.
    command
        .env_clear()
        .env(crate::desktop_lifecycle::DESKTOP_ISOLATED_ENV, "1")
        .env("DCC_MCP_DESKTOP_CUEMESH_TOKEN", "")
        .env("TEMP", parent)
        .env("TMP", parent)
        .env(WORKER, proof)
        .stdin(Stdio::from(handle))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW);
    if let Some(root) = std::env::var_os("SystemRoot") {
        command.env("SystemRoot", root);
    }
    // Pass an existing diagnostic sink, never a cleanup path or a command
    // to interpret. Avoid a second Desktop startup milestone in the log.
    if let Some(log) = std::env::var_os("DCC_MCP_DESKTOP_STARTUP_LOG") {
        if let Ok(file) = OpenOptions::new().append(true).open(log) {
            command.stderr(file);
        }
    }
    #[cfg(test)]
    command.args([
        "--ignored",
        "--exact",
        "isolated_profile::tests::worker_entry",
        "--test-threads=1",
    ]);
    Ok(command)
}

pub(super) fn start(directory: &Directory) -> io::Result<Child> {
    command(directory)?.spawn()
}

pub(super) fn inherited_directory(proof: &std::ffi::OsStr) -> io::Result<Directory> {
    let proof = proof
        .to_str()
        .ok_or_else(|| io::Error::other("invalid cleanup proof"))?;
    let owner = File::from(io::stdin().as_handle().try_clone_to_owned()?);
    Directory::receive(std::env::temp_dir(), owner, proof)
}

pub(super) fn run_if_requested() {
    let Some(proof) = std::env::var_os(WORKER) else {
        return;
    };
    // Fail closed even on malformed input. Never fall through into startup,
    // create a new profile or recursively start another worker.
    let result = (|| {
        let directory = inherited_directory(&proof)?;
        retry(
            |deadline| directory.remove_once(deadline),
            std::thread::sleep,
        )
    })();
    let status = match result {
        Ok(attempts) => {
            let _ = writeln!(
                io::stderr(),
                "isolated WebView2 profile cleanup complete deferred attempts={attempts}"
            );
            0
        }
        Err(error) => {
            let _ = writeln!(
                io::stderr(),
                "isolated WebView2 profile cleanup failed deferred: {error}"
            );
            1
        }
    };
    std::process::exit(status);
}

pub(super) fn retry(
    mut remove: impl FnMut(Instant) -> io::Result<()>,
    mut sleep: impl FnMut(Duration),
) -> io::Result<usize> {
    let deadline = Instant::now() + TIME_LIMIT;
    let mut delay = Duration::from_millis(25);
    for attempts in 1..=MAX_RETRIES + 1 {
        let Err(error) = remove(deadline) else {
            return Ok(attempts);
        };
        if attempts > MAX_RETRIES
            || !transient(&error)
            || delay >= deadline.saturating_duration_since(Instant::now())
        {
            return Err(error);
        }
        sleep(delay);
        delay = (delay * 2).min(Duration::from_millis(500));
    }
    unreachable!()
}
