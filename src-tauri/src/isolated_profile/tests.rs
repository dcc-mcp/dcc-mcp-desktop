use super::*;
use std::fs::{self, File, OpenOptions};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::process::Child;
use windows_sys::Win32::Foundation::{
    ERROR_DIR_NOT_EMPTY, ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
};
use windows_sys::Win32::System::IO::DeviceIoControl;

fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(5)
}

fn wait_for(mut done: impl FnMut() -> bool) {
    let end = deadline();
    while !done() {
        assert!(
            Instant::now() < end,
            "profile worker did not finish in time"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn expect_refusal(mut child: Child) {
    wait_for(|| child.try_wait().unwrap().is_some());
    assert_eq!(child.wait().unwrap().code(), Some(1));
}

#[test]
#[ignore = "entry point for a child of the isolated profile tests only"]
fn worker_entry() {
    assert!(crate::desktop_lifecycle::is_isolated_mode());
    assert!(std::env::var_os("DCC_MCP_DESKTOP_CUEMESH_TOKEN").is_some());
    if let Some(proof) = std::env::var_os("DCC_BUDDY_TEST_EXITING_OWNER") {
        // Mirror run_return followed by Drop and an immediate process exit.
        let profile = Profile(worker::inherited_directory(&proof).unwrap());
        drop(profile);
        std::process::exit(0);
    }
    let _ = Profile::create();
    panic!("profile worker fell through to normal startup");
}

#[test]
fn cleanup_waits_only_for_transient_windows_locks_and_is_bounded() {
    for code in [
        ERROR_SHARING_VIOLATION,
        ERROR_LOCK_VIOLATION,
        ERROR_DIR_NOT_EMPTY,
    ] {
        let mut waits = Vec::new();
        let err = worker::retry(
            |_| Err(io::Error::from_raw_os_error(code as i32)),
            |delay| waits.push(delay),
        )
        .unwrap_err();
        assert_eq!(err.raw_os_error(), Some(code as i32));
        assert!(waits.iter().sum::<Duration>() > Duration::from_secs(1));
        assert!(waits.iter().sum::<Duration>() < Duration::from_secs(15));
    }
    assert_eq!(
        worker::retry(|_| Ok(()), |_| panic!("unnecessary delay")).unwrap(),
        1
    );
    let error = worker::retry(
        |_| Err(io::Error::from_raw_os_error(5)),
        |_| panic!("access denied must not be retried"),
    )
    .unwrap_err();
    assert_eq!(error.raw_os_error(), Some(5));
}

#[test]
fn cleanup_retries_a_real_sharing_violation_without_touching_a_peer() {
    let sandbox = tempfile::tempdir().unwrap();
    let profile = Profile::create_in(sandbox.path().to_owned()).unwrap();
    let peer = Profile::create_in(sandbox.path().to_owned()).unwrap();
    let sentinel = peer.path().join("untouched");
    fs::write(&sentinel, b"peer").unwrap();
    let owned = profile.path().to_owned();
    let cache = owned.join("desktop/EBWebView/Default");
    fs::create_dir_all(&cache).unwrap();
    let lock = OpenOptions::new()
        .create_new(true)
        .write(true)
        .share_mode(0)
        .open(cache.join("LOCK"))
        .unwrap();
    let error = profile.0.remove_once(deadline()).unwrap_err();
    assert_eq!(error.raw_os_error(), Some(ERROR_SHARING_VIOLATION as i32));
    let start = Instant::now();
    drop(profile);
    assert!(
        start.elapsed() < Duration::from_secs(1),
        "exit waited for WebView2"
    );
    // Keep the actual lock past the old in-process retry window.
    std::thread::sleep(Duration::from_millis(1150));
    assert!(owned.is_dir());
    drop(lock);
    // Delete-pending may briefly report access denied. Require a confirmed
    // absence after the worker's last handle has actually closed.
    wait_for(|| matches!(owned.try_exists(), Ok(false)));
    assert_eq!(fs::read(sentinel).unwrap(), b"peer");
}

#[test]
fn deferred_worker_outlives_its_owner_and_handles_a_shared_reader() {
    let sandbox = tempfile::tempdir().unwrap();
    let directory = Directory::create_in(sandbox.path().to_owned()).unwrap();
    let path = directory.path().to_owned();
    let file = path.join("cache");
    fs::write(&file, b"held by a reader allowing delete sharing").unwrap();
    let reader = File::open(file).unwrap();
    let log = sandbox.path().join("fixture.log");
    fs::write(&log, b"").unwrap();
    let (_, proof) = directory.transfer().unwrap();
    let mut owner = worker::command(&directory)
        .unwrap()
        .env("DCC_BUDDY_TEST_EXITING_OWNER", proof)
        .env("DCC_MCP_DESKTOP_STARTUP_LOG", &log)
        .spawn()
        .unwrap();
    drop(directory);
    wait_for(|| owner.try_wait().unwrap().is_some());
    assert!(owner.wait().unwrap().success());
    assert!(path.is_dir());
    let output = fs::read_to_string(&log).unwrap();
    assert!(output.contains("cleanup deferred worker_pid="), "{output}");
    drop(reader);
    wait_for(|| matches!(path.try_exists(), Ok(false)));
    let output = fs::read_to_string(log).unwrap();
    assert!(
        output.contains("cleanup complete deferred attempts="),
        "{output}"
    );
}

#[test]
fn links_to_unrelated_files_and_missing_markers_prevent_cleanup() {
    let sandbox = tempfile::tempdir().unwrap();
    let profile = Profile::create_in(sandbox.path().to_owned()).unwrap();
    let outside = sandbox.path().join("unrelated");
    fs::write(&outside, b"keep").unwrap();
    let path = profile.path().to_owned();
    let link = path.join("linked");
    fs::hard_link(&outside, &link).unwrap();
    assert!(profile
        .0
        .remove_once(deadline())
        .unwrap_err()
        .to_string()
        .contains("hard link"));
    fs::remove_file(&link).unwrap();
    fs::remove_file(path.join(".dcc-buddy-profile-owner")).unwrap();
    fs::write(path.join("keep"), b"unverified").unwrap();
    drop(profile);
    assert_eq!(fs::read(outside).unwrap(), b"keep");
    assert_eq!(fs::read(path.join("keep")).unwrap(), b"unverified");
}

#[test]
fn a_replacement_at_the_same_path_is_never_cleaned_on_retry_or_drop() {
    let sandbox = tempfile::tempdir().unwrap();
    let profile = Profile::create_in(sandbox.path().to_owned()).unwrap();
    let path = profile.path().to_owned();
    let moved = sandbox.path().join("moved");
    let mut first = true;
    let refused = worker::retry(
        |deadline| {
            if std::mem::take(&mut first) {
                return Err(io::Error::from_raw_os_error(ERROR_SHARING_VIOLATION as i32));
            }
            profile.0.remove_once(deadline)
        },
        |_| {
            fs::rename(&path, &moved).unwrap();
            fs::create_dir(&path).unwrap();
            // Even the original marker cannot substitute for the original directory.
            let marker = ".dcc-buddy-profile-owner";
            fs::copy(moved.join(marker), path.join(marker)).unwrap();
            fs::write(path.join("untouched"), b"replacement").unwrap();
        },
    );
    assert!(refused
        .unwrap_err()
        .to_string()
        .contains("identity changed"));
    expect_refusal(worker::start(&profile.0).unwrap());
    drop(profile);
    assert_eq!(fs::read(path.join("untouched")).unwrap(), b"replacement");
    assert!(moved.is_dir());
}

#[test]
fn malformed_requests_unrelated_handles_and_modified_proof_fail_closed() {
    let sandbox = tempfile::tempdir().unwrap();
    let parent = sandbox.path().to_owned();
    let directory = Directory::create_in(parent.clone()).unwrap();
    let (_, proof) = directory.transfer().unwrap();
    let sentinel = directory.path().join("preserve");
    fs::write(&sentinel, b"data").unwrap();
    assert!(Directory::receive(parent.clone(), File::open(&sentinel).unwrap(), &proof).is_err());
    for invalid in ["", "../user:bad", r"C:\user", &proof.to_uppercase()] {
        let (handle, _) = directory.transfer().unwrap();
        assert!(Directory::receive(parent.clone(), handle, invalid).is_err());
    }
    let other = Directory::create_in(parent.clone()).unwrap();
    let (wrong, _) = other.transfer().unwrap();
    let mismatch = Directory::receive(parent, wrong, &proof).unwrap();
    assert!(mismatch.remove_once(deadline()).is_err());
    fs::write(directory.path().join(".dcc-buddy-profile-owner"), [0; 16]).unwrap();
    assert!(directory.remove_once(deadline()).is_err());
    expect_refusal(worker::start(&directory).unwrap());
    assert_eq!(fs::read(sentinel).unwrap(), b"data");
}

// Create a mount-point reparse buffer on a brand-new fixture directory
// without invoking a shell, relying on a working directory or requiring
// the symbolic-link privilege.
fn create_test_junction(sandbox: &tempfile::TempDir) -> PathBuf {
    const FSCTL_SET_REPARSE_POINT: u32 = 0x0009_00a4;
    const MOUNT_POINT: u32 = 0xa000_0003;
    let link = sandbox.path().join("junction");
    let target = sandbox.path().join("outside");
    let path = target.to_str().unwrap();
    let target = format!(r"\??\{}", path.strip_prefix(r"\\?\").unwrap_or(path));
    let units: Vec<_> = target.encode_utf16().collect();
    let len = u16::try_from(units.len() * 2).unwrap();
    // Reparse header, substitute/print name offsets and lengths (bytes),
    // then the substitute name and an empty print name, both NUL-terminated.
    let mut data = MOUNT_POINT.to_le_bytes().to_vec();
    for word in [len + 12, 0, 0, len, len + 2, 0]
        .into_iter()
        .chain(units)
        .chain([0, 0])
    {
        data.extend_from_slice(&word.to_le_bytes());
    }
    fs::create_dir(&link).unwrap();
    let file = OpenOptions::new()
        .write(true)
        .share_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(&link)
        .unwrap();
    let mut returned = 0;
    // SAFETY: the exclusive handle, input and synchronous result are live.
    let ok = unsafe {
        DeviceIoControl(
            file.as_raw_handle(),
            FSCTL_SET_REPARSE_POINT,
            data.as_ptr().cast(),
            data.len() as u32,
            std::ptr::null_mut(),
            0,
            &mut returned,
            std::ptr::null_mut(),
        )
    };
    assert_ne!(ok, 0, "{}", io::Error::last_os_error());
    link
}

#[test]
fn junctions_in_the_parent_chain_or_nested_cache_stop_the_whole_pass() {
    let sandbox = tempfile::tempdir().unwrap();
    let outside = sandbox.path().join("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("private"), b"user").unwrap();
    let junction = create_test_junction(&sandbox);
    assert_eq!(fs::read(junction.join("private")).unwrap(), b"user");
    assert!(Profile::create_in(junction.clone()).is_err());
    let profile = Profile::create_in(sandbox.path().to_owned()).unwrap();
    let root = profile.path().to_owned();
    let cache = root.join("desktop/EBWebView/Default");
    fs::create_dir_all(&cache).unwrap();
    fs::write(root.join("preserve"), b"owned").unwrap();
    let nested = cache.join("link");
    fs::rename(junction, &nested).unwrap();
    assert!(profile.0.remove_once(deadline()).is_err());
    drop(profile);
    assert_eq!(fs::read(root.join("preserve")).unwrap(), b"owned");
    assert_eq!(fs::read(outside.join("private")).unwrap(), b"user");
    fs::remove_dir(nested).unwrap();
}

#[test]
fn clean_profiles_are_removed_immediately_and_deadlines_stop_before_deletion() {
    let sandbox = tempfile::tempdir().unwrap();
    let profile = Profile::create_in(sandbox.path().to_owned()).unwrap();
    let root = profile.path().to_owned();
    for folder in ["desktop", "browser-profile", "cdp-chrome-profile"] {
        let path = root.join(folder);
        fs::create_dir(&path).unwrap();
        fs::write(path.join("data"), b"temporary").unwrap();
    }
    assert_eq!(
        profile.0.remove_once(Instant::now()).unwrap_err().kind(),
        io::ErrorKind::TimedOut
    );
    assert!(root.join("browser-profile/data").exists());
    drop(profile);
    assert!(!root.try_exists().unwrap());
}
