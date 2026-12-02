pub(super) use platform::GatewayLifecycleGuard;

#[cfg(not(target_os = "windows"))]
mod platform {
    #[derive(Debug)]
    pub(crate) struct GatewayLifecycleGuard;

    impl GatewayLifecycleGuard {
        pub(crate) fn attach(
            _pid: u32,
            _expected_executable: &std::path::Path,
            _spawned_after: std::time::SystemTime,
            _spawned_before: std::time::SystemTime,
        ) -> Result<Self, String> {
            Ok(Self)
        }

        pub(crate) fn terminate(self) -> Option<Result<(), String>> {
            None
        }
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use std::ffi::c_void;
    use std::io;
    use std::mem::{self, size_of};
    use std::os::windows::ffi::OsStringExt;
    use std::path::{Path, PathBuf};
    use std::ptr;
    use std::time::{SystemTime, UNIX_EPOCH};

    type Handle = *mut c_void;

    const FILETIME_UNIX_EPOCH_DELTA: u64 = 116_444_736_000_000_000;
    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
    const PROCESS_BASIC_INFORMATION_CLASS: u32 = 0;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const PROCESS_SET_QUOTA: u32 = 0x0100;
    const PROCESS_SYNCHRONIZE: u32 = 0x0010_0000;
    const PROCESS_TERMINATE: u32 = 0x0001;
    const WAIT_FAILED: u32 = u32::MAX;
    const WAIT_TIMEOUT: u32 = 258;

    #[repr(C)]
    struct JobObjectBasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    #[repr(C)]
    struct ProcessBasicInformation {
        exit_status: i32,
        peb_base_address: *mut c_void,
        affinity_mask: usize,
        base_priority: i32,
        unique_process_id: usize,
        inherited_from_unique_process_id: usize,
    }

    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    #[derive(Debug)]
    struct ProcessIdentity {
        pid: u32,
        parent_pid: u32,
        created_at_100ns: u64,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        #[link_name = "AssignProcessToJobObject"]
        fn assign_process_to_job_object(job: Handle, process: Handle) -> i32;
        #[link_name = "CloseHandle"]
        fn close_handle(handle: Handle) -> i32;
        #[link_name = "CreateJobObjectW"]
        fn create_job_object(attributes: *const c_void, name: *const u16) -> Handle;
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
        #[link_name = "QueryFullProcessImageNameW"]
        fn query_full_process_image_name(
            process: Handle,
            flags: u32,
            executable_name: *mut u16,
            size: *mut u32,
        ) -> i32;
        #[link_name = "SetInformationJobObject"]
        fn set_information_job_object(
            job: Handle,
            information_class: u32,
            information: *const c_void,
            information_length: u32,
        ) -> i32;
        #[link_name = "TerminateJobObject"]
        fn terminate_job_object(job: Handle, exit_code: u32) -> i32;
        #[link_name = "WaitForSingleObject"]
        fn wait_for_single_object(handle: Handle, milliseconds: u32) -> u32;
    }

    #[link(name = "ntdll")]
    unsafe extern "system" {
        #[link_name = "NtQueryInformationProcess"]
        fn nt_query_information_process(
            process: Handle,
            information_class: u32,
            information: *mut c_void,
            information_length: u32,
            return_length: *mut u32,
        ) -> i32;
    }

    #[derive(Debug)]
    struct OwnedHandle(Handle);

    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            unsafe {
                close_handle(self.0);
            }
        }
    }

    #[derive(Debug)]
    pub(crate) struct GatewayLifecycleGuard {
        job: OwnedHandle,
        identity: ProcessIdentity,
    }

    // The kernel handle is used only through the owning manager's mutex.
    unsafe impl Send for GatewayLifecycleGuard {}

    impl GatewayLifecycleGuard {
        pub(crate) fn attach(
            pid: u32,
            expected_executable: &Path,
            spawned_after: SystemTime,
            spawned_before: SystemTime,
        ) -> Result<Self, String> {
            // CommandChild exposes only a PID. The checks below prove the opened object's parent,
            // image, and spawn window, but only an original process handle can exclude a rapid PID
            // reuse by another same-parent, same-image child created in the same clock window.
            // The process handle pins one kernel process object. Parent PID and creation time are
            // read from that same object before it can be assigned to the lifecycle job.
            let process = open_owned_process(pid)?;
            let identity = process_identity(&process, pid, spawned_after, spawned_before)?;
            verify_process_image(&process, pid, expected_executable)?;
            let desktop_pid = std::process::id();
            if identity.parent_pid != desktop_pid {
                return Err(format!(
                    "gateway PID {pid} is not a direct child of Desktop PID {desktop_pid} (parent PID {}); refusing ownership",
                    identity.parent_pid
                ));
            }

            let job = create_owned_job()?;
            set_kill_on_close(&job)?;
            if unsafe { assign_process_to_job_object(job.0, process.0) } == 0 {
                return Err(format!(
                    "AssignProcessToJobObject failed for gateway PID {pid}: {}",
                    io::Error::last_os_error()
                ));
            }

            Ok(Self { job, identity })
        }

        pub(crate) fn terminate(self) -> Option<Result<(), String>> {
            let result = if unsafe { terminate_job_object(self.job.0, 1) } == 0 {
                Err(format!(
                    "TerminateJobObject failed for gateway PID {} created at {}: {}",
                    self.identity.pid,
                    self.identity.created_at_100ns,
                    io::Error::last_os_error()
                ))
            } else {
                Ok(())
            };
            Some(result)
        }
    }

    fn create_owned_job() -> Result<OwnedHandle, String> {
        let handle = unsafe { create_job_object(ptr::null(), ptr::null()) };
        if handle.is_null() {
            return Err(format!(
                "CreateJobObjectW failed: {}",
                io::Error::last_os_error()
            ));
        }
        Ok(OwnedHandle(handle))
    }

    fn open_owned_process(pid: u32) -> Result<OwnedHandle, String> {
        let handle = unsafe {
            open_process(
                PROCESS_QUERY_LIMITED_INFORMATION
                    | PROCESS_SET_QUOTA
                    | PROCESS_SYNCHRONIZE
                    | PROCESS_TERMINATE,
                0,
                pid,
            )
        };
        if handle.is_null() {
            return Err(format!(
                "OpenProcess failed for gateway PID {pid}: {}",
                io::Error::last_os_error()
            ));
        }
        Ok(OwnedHandle(handle))
    }

    fn set_kill_on_close(job: &OwnedHandle) -> Result<(), String> {
        let mut information: JobObjectExtendedLimitInformation = unsafe { mem::zeroed() };
        information.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let result = unsafe {
            set_information_job_object(
                job.0,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                (&information as *const JobObjectExtendedLimitInformation).cast(),
                size_of::<JobObjectExtendedLimitInformation>() as u32,
            )
        };
        if result == 0 {
            return Err(format!(
                "SetInformationJobObject(KILL_ON_JOB_CLOSE) failed: {}",
                io::Error::last_os_error()
            ));
        }
        Ok(())
    }

    fn process_identity(
        process: &OwnedHandle,
        expected_pid: u32,
        spawned_after: SystemTime,
        spawned_before: SystemTime,
    ) -> Result<ProcessIdentity, String> {
        let mut basic_information: ProcessBasicInformation = unsafe { mem::zeroed() };
        let status = unsafe {
            nt_query_information_process(
                process.0,
                PROCESS_BASIC_INFORMATION_CLASS,
                (&mut basic_information as *mut ProcessBasicInformation).cast(),
                size_of::<ProcessBasicInformation>() as u32,
                ptr::null_mut(),
            )
        };
        if status < 0 {
            return Err(format!(
                "NtQueryInformationProcess failed for PID {expected_pid}: NTSTATUS 0x{:08X}",
                status as u32
            ));
        }
        let actual_pid = u32::try_from(basic_information.unique_process_id).map_err(|_| {
            format!(
                "opened process reports an invalid PID {}, expected gateway PID {expected_pid}",
                basic_information.unique_process_id
            )
        })?;
        if actual_pid != expected_pid {
            return Err(format!(
                "opened process reports PID {actual_pid}, expected gateway PID {expected_pid}; refusing ownership"
            ));
        }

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

        let parent_pid = u32::try_from(basic_information.inherited_from_unique_process_id)
            .map_err(|_| {
                format!(
                    "gateway PID {expected_pid} reports an invalid parent PID {}",
                    basic_information.inherited_from_unique_process_id
                )
            })?;

        let created_at_100ns = (u64::from(creation.high) << 32) | u64::from(creation.low);
        let spawned_after = filetime_ticks(spawned_after)?;
        let spawned_before = filetime_ticks(spawned_before)?;
        if spawned_before < spawned_after {
            return Err(format!(
                "system clock moved backwards while spawning gateway PID {expected_pid}"
            ));
        }
        if created_at_100ns < spawned_after || created_at_100ns > spawned_before {
            return Err(format!(
                "gateway PID {expected_pid} creation time {created_at_100ns} is outside the spawn window {spawned_after}..={spawned_before}; refusing ownership"
            ));
        }

        Ok(ProcessIdentity {
            pid: expected_pid,
            parent_pid,
            created_at_100ns,
        })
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

    fn verify_process_image(
        process: &OwnedHandle,
        expected_pid: u32,
        expected_executable: &Path,
    ) -> Result<(), String> {
        let expected_executable = std::fs::canonicalize(expected_executable).map_err(|error| {
            format!(
                "failed to resolve expected gateway executable {}: {error}",
                expected_executable.display()
            )
        })?;

        let mut buffer = vec![0_u16; 32_768];
        let mut size = buffer.len() as u32;
        if unsafe { query_full_process_image_name(process.0, 0, buffer.as_mut_ptr(), &mut size) }
            == 0
        {
            return Err(format!(
                "QueryFullProcessImageNameW failed for gateway PID {expected_pid}: {}",
                io::Error::last_os_error()
            ));
        }
        let size = usize::try_from(size).map_err(|_| {
            "QueryFullProcessImageNameW returned an invalid path length".to_string()
        })?;
        let actual_executable = PathBuf::from(std::ffi::OsString::from_wide(&buffer[..size]));
        let actual_executable = std::fs::canonicalize(&actual_executable).map_err(|error| {
            format!(
                "failed to resolve actual gateway executable {}: {error}",
                actual_executable.display()
            )
        })?;

        let expected = expected_executable.to_string_lossy();
        let actual = actual_executable.to_string_lossy();
        if expected != actual && !expected.eq_ignore_ascii_case(&actual) {
            return Err(format!(
                "gateway PID {expected_pid} executable is {actual}, expected {expected}; refusing ownership"
            ));
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;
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
                    Ok(contents) => return contents.trim().to_string(),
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
            // This process is never assigned to the lifecycle job and represents an external
            // gateway: closing the owned job must leave it running.
            let mut unrelated = sleeper();

            // The shell plugin first assigns the suspended child to its own process-group job.
            // Reproduce that outer job so this test covers the nested production path.
            let outer_job = create_owned_job().expect("create process-group test job");
            let process = open_owned_process(attached.0.id()).expect("open attached test child");
            assert_ne!(
                unsafe { assign_process_to_job_object(outer_job.0, process.0) },
                0,
                "assign attached test child to process-group test job: {}",
                io::Error::last_os_error()
            );

            let guard = GatewayLifecycleGuard::attach(
                attached.0.id(),
                &powershell_executable(),
                spawned_after,
                spawned_before,
            )
            .expect("attach test child to lifecycle job");

            assert!(attached.0.try_wait().unwrap().is_none());
            assert!(unrelated.0.try_wait().unwrap().is_none());

            drop(guard);
            let deadline = Instant::now() + Duration::from_secs(5);
            while attached.0.try_wait().unwrap().is_none() {
                assert!(
                    Instant::now() < deadline,
                    "attached test child survived job closure"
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
            let marker_base = std::env::temp_dir().join(format!(
                "dcc-sidecar-identity-{}-{}",
                std::process::id(),
                Instant::now().elapsed().as_nanos()
            ));
            let pid_path = marker_base.with_extension("pid");
            let done_path = marker_base.with_extension("done");
            let _ = std::fs::remove_file(&pid_path);
            let _ = std::fs::remove_file(&done_path);

            let launcher_script = r#"
$childScript = 'Set-Content -LiteralPath $env:DCC_SIDECAR_TEST_CHILD_PID -Value $PID; Start-Sleep -Milliseconds 750; Set-Content -LiteralPath $env:DCC_SIDECAR_TEST_CHILD_DONE -Value done'
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($childScript))
$child = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded) -WindowStyle Hidden -PassThru
$child.WaitForExit()
"#;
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
                    .env("DCC_SIDECAR_TEST_CHILD_PID", &pid_path)
                    .env("DCC_SIDECAR_TEST_CHILD_DONE", &done_path)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .expect("spawn identity-mismatch launcher"),
            );

            let child_pid: u32 = wait_for_contents(&pid_path, Duration::from_secs(5))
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
            assert_eq!(
                wait_for_contents(&done_path, Duration::from_secs(5)),
                "done",
                "identity rejection must not terminate the unowned process"
            );

            let _ = std::fs::remove_file(pid_path);
            let _ = std::fs::remove_file(done_path);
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
            assert!(error.contains("executable is"), "{error}");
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
}
