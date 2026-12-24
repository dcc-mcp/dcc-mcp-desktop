//! Owned child sidecar lifecycle guard backed by `sidecarkit::ProcessTreeGuard` (`0.3.0`).
//!
//! Ensures all Desktop-spawned sidecar processes (`dcc-mcp-server`, `agent-buddy-daemon`) and
//! their descendant trees are terminated cleanly across Windows (Job Object with
//! `KILL_ON_JOB_CLOSE | BREAKAWAY_OK` + tree sweep), macOS, and Linux, while strictly verifying
//! direct-child parent PID, executable image, and spawn time window on Windows so unowned or
//! external processes are never touched.

use std::path::Path;
use std::time::SystemTime;

use sidecarkit::ProcessTreeGuard;

#[derive(Debug)]
pub(crate) struct GatewayLifecycleGuard {
    guard: ProcessTreeGuard,
    pid: u32,
}

impl GatewayLifecycleGuard {
    pub(crate) fn attach(
        pid: u32,
        expected_executable: &Path,
        spawned_after: SystemTime,
        spawned_before: SystemTime,
    ) -> Result<Self, String> {
        #[cfg(target_os = "windows")]
        windows_spawn_window::verify_spawn_window(pid, spawned_after, spawned_before)?;

        #[cfg(not(target_os = "windows"))]
        let _ = (spawned_after, spawned_before);

        let guard = ProcessTreeGuard::new()
            .map_err(|error| format!("ProcessTreeGuard initialization failed: {error}"))?;
        guard
            .attach_verified(pid, Some(expected_executable))
            .map_err(|error| format!("gateway PID {pid}: {error}"))?;

        Ok(Self { guard, pid })
    }

    pub(crate) fn terminate(self) -> Option<Result<(), String>> {
        let pid = self.pid;
        Some(
            self.guard.terminate().map_err(|error| {
                format!("ProcessTreeGuard termination failed for PID {pid}: {error}")
            }),
        )
    }
}

#[cfg(target_os = "windows")]
mod windows_spawn_window {
    use std::ffi::c_void;
    use std::io;
    use std::time::{SystemTime, UNIX_EPOCH};

    type Handle = *mut c_void;

    const FILETIME_UNIX_EPOCH_DELTA: u64 = 116_444_736_000_000_000;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const PROCESS_SYNCHRONIZE: u32 = 0x0010_0000;
    const WAIT_FAILED: u32 = u32::MAX;
    const WAIT_TIMEOUT: u32 = 258;

    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        #[link_name = "CloseHandle"]
        fn close_handle(handle: Handle) -> i32;
        #[link_name = "GetProcessTimes"]
        fn get_process_times(
            process: Handle,
            creation_time: *mut FileTime,
            exit_time: *mut FileTime,
            kernel_time: *mut FileTime,
            user_time: *mut FileTime,
        ) -> i32;
        #[link_name = "OpenProcess"]
        fn open_process(access: u32, inherit_handle: i32, process_id: u32) -> Handle;
        #[link_name = "WaitForSingleObject"]
        fn wait_for_single_object(handle: Handle, milliseconds: u32) -> u32;
    }

    struct OwnedHandle(Handle);

    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    close_handle(self.0);
                }
            }
        }
    }

    pub(super) fn verify_spawn_window(
        expected_pid: u32,
        spawned_after: SystemTime,
        spawned_before: SystemTime,
    ) -> Result<(), String> {
        let raw = unsafe {
            open_process(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                0,
                expected_pid,
            )
        };
        if raw.is_null() {
            return Err(format!(
                "OpenProcess failed for gateway PID {expected_pid}: {}",
                io::Error::last_os_error()
            ));
        }
        let process = OwnedHandle(raw);

        let wait_result = unsafe { wait_for_single_object(process.0, 0) };
        if wait_result == WAIT_FAILED {
            return Err(format!(
                "WaitForSingleObject failed for gateway PID {expected_pid}: {}",
                io::Error::last_os_error()
            ));
        }
        if wait_result != WAIT_TIMEOUT {
            return Err(format!(
                "gateway PID {expected_pid} exited before ownership could be established"
            ));
        }

        let mut creation = FileTime { low: 0, high: 0 };
        let mut exit = FileTime { low: 0, high: 0 };
        let mut kernel = FileTime { low: 0, high: 0 };
        let mut user = FileTime { low: 0, high: 0 };
        if unsafe { get_process_times(process.0, &mut creation, &mut exit, &mut kernel, &mut user) }
            == 0
        {
            return Err(format!(
                "GetProcessTimes failed for gateway PID {expected_pid}: {}",
                io::Error::last_os_error()
            ));
        }

        let created_at_100ns = (u64::from(creation.high) << 32) | u64::from(creation.low);
        let after_ticks = filetime_ticks(spawned_after)?;
        let before_ticks = filetime_ticks(spawned_before)?;
        if before_ticks < after_ticks {
            return Err(format!(
                "system clock moved backwards while spawning gateway PID {expected_pid}"
            ));
        }
        if created_at_100ns < after_ticks || created_at_100ns > before_ticks {
            return Err(format!(
                "gateway PID {expected_pid} creation time {created_at_100ns} is outside the spawn window {after_ticks}..={before_ticks}; refusing ownership"
            ));
        }
        Ok(())
    }

    fn filetime_ticks(time: SystemTime) -> Result<u64, String> {
        let since_epoch = time
            .duration_since(UNIX_EPOCH)
            .map_err(|error| format!("spawn timestamp predates the Unix epoch: {error}"))?;
        let since_epoch_100ns = since_epoch
            .as_secs()
            .checked_mul(10_000_000)
            .and_then(|seconds| seconds.checked_add(u64::from(since_epoch.subsec_nanos() / 100)))
            .ok_or_else(|| "spawn timestamp exceeds the Windows FILETIME range".to_string())?;
        since_epoch_100ns
            .checked_add(FILETIME_UNIX_EPOCH_DELTA)
            .ok_or_else(|| "spawn timestamp exceeds the Windows FILETIME range".to_string())
    }
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;
    use std::io;
    use std::path::PathBuf;
    use std::process::{Child, Command, Stdio};
    use std::thread;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    struct TestChild(Child);

    impl Drop for TestChild {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    fn powershell_executable() -> PathBuf {
        std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .expect("SystemRoot is available on Windows")
            .join("System32\\WindowsPowerShell\\v1.0\\powershell.exe")
    }

    fn spawn_sleeper() -> (TestChild, SystemTime, SystemTime) {
        use std::os::windows::process::CommandExt;
        let spawned_after = SystemTime::now();
        let child = TestChild(
            Command::new(powershell_executable())
                .args([
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "Start-Sleep -Seconds 60",
                ])
                .creation_flags(0x0800_0000)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn isolated test child"),
        );
        (child, spawned_after, SystemTime::now())
    }

    fn sleeper() -> TestChild {
        spawn_sleeper().0
    }

    fn wait_for_contents(path: &std::path::Path, timeout: Duration) -> String {
        let deadline = Instant::now() + timeout;
        loop {
            match std::fs::read_to_string(path) {
                Ok(contents) if !contents.trim().is_empty() => return contents.trim().to_string(),
                Ok(_) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) if error.raw_os_error() == Some(32) => {}
                Err(error) => panic!("reading {} failed: {error}", path.display()),
            }
            assert!(
                Instant::now() < deadline,
                "timed out waiting for {}",
                path.display()
            );
            thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn dropping_job_terminates_only_the_attached_child() {
        let (mut attached, spawned_after, spawned_before) = spawn_sleeper();
        let mut unrelated = sleeper();

        let guard = GatewayLifecycleGuard::attach(
            attached.0.id(),
            &powershell_executable(),
            spawned_after,
            spawned_before,
        )
        .expect("attach test child to sidecarkit ProcessTreeGuard");

        assert!(attached.0.try_wait().unwrap().is_none());
        assert!(unrelated.0.try_wait().unwrap().is_none());

        drop(guard);
        let deadline = Instant::now() + Duration::from_secs(5);
        while attached.0.try_wait().unwrap().is_none() {
            assert!(
                Instant::now() < deadline,
                "attached test child survived ProcessTreeGuard closure"
            );
            thread::sleep(Duration::from_millis(25));
        }

        assert!(
            unrelated.0.try_wait().unwrap().is_none(),
            "unattached test child must not be terminated"
        );
    }

    #[test]
    fn refuses_a_process_not_parented_by_desktop_without_terminating_it() {
        let markers = tempfile::tempdir().expect("create private identity test directory");
        let pid_path = markers.path().join("ready");
        let checked_path = markers.path().join("checked");
        let done_path = markers.path().join("done");

        // The grandchild must be alive during the ownership check and make
        // progress after it. Never infer either from a fixed sleep interval.
        let launcher_script = r#"
$childScript = @'
$ErrorActionPreference = 'Stop'
$root = $env:DCC_SIDECAR_TEST_DIR
[IO.File]::WriteAllText((Join-Path $root 'ready'), [string]$PID)
$checked = Join-Path $root 'checked'
$timer = [Diagnostics.Stopwatch]::StartNew()
while (-not [IO.File]::Exists($checked)) {
    if ($timer.Elapsed.TotalSeconds -ge 15 -or -not [IO.Directory]::Exists($root)) { exit 1 }
    Start-Sleep -Milliseconds 20
}
[IO.File]::WriteAllText((Join-Path $root 'done'), 'done')
'@
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($childScript))
$child = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded) -WindowStyle Hidden -PassThru
$child.WaitForExit()
"#;
        use std::os::windows::process::CommandExt;
        let spawned_after = SystemTime::now();
        let _launcher = TestChild(
            Command::new(powershell_executable())
                .args([
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    launcher_script,
                ])
                .creation_flags(0x0800_0000)
                .env("DCC_SIDECAR_TEST_DIR", markers.path())
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn identity-mismatch launcher"),
        );

        // This bound covers two cold PowerShell launches on a busy Windows runner.
        let child_pid: u32 = wait_for_contents(&pid_path, Duration::from_secs(20))
            .parse()
            .expect("parse grandchild PID");
        let error = GatewayLifecycleGuard::attach(
            child_pid,
            &powershell_executable(),
            spawned_after,
            SystemTime::now(),
        )
        .expect_err("must reject a process not parented by Desktop");
        assert!(error.contains("not a direct child"), "{error}");
        std::fs::write(checked_path, b"checked").expect("release the grandchild");
        assert_eq!(
            wait_for_contents(&done_path, Duration::from_secs(5)),
            "done",
            "identity rejection must not terminate the unowned process"
        );
    }

    #[test]
    fn refuses_a_matching_time_window_for_the_wrong_executable() {
        let (mut child, spawned_after, spawned_before) = spawn_sleeper();
        let expected_executable = std::env::current_exe().expect("resolve test executable");

        let error = GatewayLifecycleGuard::attach(
            child.0.id(),
            &expected_executable,
            spawned_after,
            spawned_before,
        )
        .expect_err("must reject the wrong process image");
        assert!(error.contains("does not match expected"), "{error}");
        assert!(
            child.0.try_wait().unwrap().is_none(),
            "path rejection must not terminate the unowned process"
        );
    }

    #[test]
    fn refuses_a_matching_executable_outside_the_spawn_window() {
        let mut child = sleeper();

        let error = GatewayLifecycleGuard::attach(
            child.0.id(),
            &powershell_executable(),
            UNIX_EPOCH,
            UNIX_EPOCH + Duration::from_secs(1),
        )
        .expect_err("must reject a process created outside the spawn window");
        assert!(error.contains("outside the spawn window"), "{error}");
        assert!(
            child.0.try_wait().unwrap().is_none(),
            "time-window rejection must not terminate the unowned process"
        );
    }
}
