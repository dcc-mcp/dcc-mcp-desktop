#[cfg(windows)]
use serde::Serialize;
use std::sync::Arc;
#[cfg(windows)]
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, MutexGuard,
};
#[cfg(windows)]
use tauri::Emitter;
use tauri::{State, WebviewWindow};

#[cfg(windows)]
const NATIVE_FINISH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(4);

#[cfg(windows)]
#[derive(Clone, Serialize)]
struct VoiceEvent {
    session_id: String,
    kind: String,
    text: String,
}

/// Sink for native dictation events. The two strings are `(kind, text)` using
/// the existing event kinds: `ready`, `interim`, `final`, `error`, and `ended`.
pub type DictationSink = Arc<dyn Fn(&str, &str) + Send + Sync + 'static>;

#[derive(Default)]
pub struct VoiceManager {
    #[cfg(windows)]
    active: Mutex<Option<VoiceProcess>>,
}

#[cfg(windows)]
#[derive(Default)]
struct VoiceControl {
    finish_requested: AtomicBool,
    timed_out: AtomicBool,
    cancelled: AtomicBool,
}

#[cfg(windows)]
struct VoiceProcess {
    session_id: String,
    child: std::process::Child,
    control: Arc<VoiceControl>,
}

impl VoiceManager {
    #[cfg(windows)]
    fn lock_active(&self) -> MutexGuard<'_, Option<VoiceProcess>> {
        self.active
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    #[cfg(windows)]
    fn take_matching(
        &self,
        session_id: &str,
        control: Option<&Arc<VoiceControl>>,
    ) -> Option<VoiceProcess> {
        let mut active = self.lock_active();
        let matches = active.as_ref().is_some_and(|process| {
            process.session_id == session_id
                && control.is_none_or(|expected| Arc::ptr_eq(&process.control, expected))
        });
        matches.then(|| active.take()).flatten()
    }

    pub fn stop_all(&self) {
        crate::voice_bridge::VoiceBridgeSupervisor::shared().stop();
        #[cfg(windows)]
        let process = {
            let mut active = self.lock_active();
            active.take()
        };
        #[cfg(windows)]
        if let Some(mut process) = process {
            process.control.cancelled.store(true, Ordering::SeqCst);
            let _ = terminate(&mut process);
        }
    }
}

#[cfg(windows)]
fn terminate(process: &mut VoiceProcess) -> Result<(), String> {
    if matches!(process.child.try_wait(), Ok(Some(_))) {
        return Ok(());
    }
    let _ = sidecarkit::terminate_process_tree(process.child.id());
    let killed = process.child.kill();
    let waited = process.child.wait();
    if waited.is_ok() {
        Ok(())
    } else if killed.is_ok() {
        Err("Native dictation was terminated but its exit status is unavailable".into())
    } else {
        Err("Unable to stop native dictation".into())
    }
}

#[cfg(windows)]
fn valid_session_id(session_id: &str) -> bool {
    !session_id.is_empty() && session_id.len() <= 128
}

#[cfg(windows)]
pub fn cancel_session(manager: &VoiceManager, session_id: &str) -> Result<(), String> {
    if !valid_session_id(session_id) {
        return Err("Invalid native dictation session".into());
    }
    let mut active = manager.lock_active();
    if let Some(process) = active
        .as_mut()
        .filter(|process| process.session_id == session_id)
    {
        process.control.cancelled.store(true, Ordering::SeqCst);
        let result = terminate(process);
        active.take();
        return result;
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn cancel_session(_manager: &VoiceManager, _session_id: &str) -> Result<(), String> {
    Err("Native dictation is only available on Windows".into())
}

#[cfg(windows)]
fn expire_finish(
    manager: &VoiceManager,
    session_id: &str,
    control: &Arc<VoiceControl>,
) -> Result<(), String> {
    let mut active = manager.lock_active();
    if let Some(process) = active.as_mut().filter(|process| {
        process.session_id == session_id && Arc::ptr_eq(&process.control, control)
    }) {
        process.control.timed_out.store(true, Ordering::SeqCst);
        let result = terminate(process);
        active.take();
        return result;
    }
    Ok(())
}

#[cfg(windows)]
fn unexpected_exit_error(
    ready_seen: bool,
    reported_error: bool,
    finish_requested: bool,
    timed_out: bool,
    cancelled: bool,
) -> Option<&'static str> {
    if timed_out {
        Some("finish_timeout")
    } else if reported_error || finish_requested || cancelled {
        None
    } else if ready_seen {
        Some("recognition_ended")
    } else {
        Some("start_failed")
    }
}

#[cfg(windows)]
fn valid_language(language: &str) -> bool {
    !language.is_empty()
        && language.len() <= 35
        && language
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
}

#[cfg(windows)]
fn window_sink(window: WebviewWindow, session_id: String) -> DictationSink {
    let window = Mutex::new(window);
    Arc::new(move |kind, text| {
        if let Ok(window) = window.lock() {
            let _ = window.emit(
                "native-voice",
                VoiceEvent {
                    session_id: session_id.clone(),
                    kind: kind.into(),
                    text: text.into(),
                },
            );
        }
    })
}

/// Start the shared native dictation process for a broker-owned session.
#[cfg(windows)]
pub fn start_session(
    manager: Arc<VoiceManager>,
    session_id: String,
    language: String,
    sink: DictationSink,
) -> Result<(), String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::io::{BufRead, BufReader};
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    if !valid_session_id(&session_id) {
        return Err("Invalid native dictation session".into());
    }
    if !valid_language(&language) {
        return Err("Invalid native dictation request".into());
    }
    let mut active = manager.lock_active();
    if active.is_some() {
        return Err("A voice session is already active".into());
    }
    let system_root =
        std::env::var_os("SystemRoot").ok_or("Windows system directory unavailable")?;
    let executable = std::path::PathBuf::from(system_root)
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let script: Vec<u8> = include_str!("windows_voice.ps1")
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    let encoded = STANDARD.encode(script);
    let mut child = Command::new(executable)
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            &encoded,
        ])
        .env("DCC_MCP_VOICE_LANGUAGE", language)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(0x08000000)
        .spawn()
        .map_err(|_| "Unable to start Windows dictation".to_string())?;
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("Unable to read Windows dictation".into());
    };
    let control = Arc::new(VoiceControl::default());
    *active = Some(VoiceProcess {
        session_id: session_id.clone(),
        child,
        control: control.clone(),
    });
    drop(active);

    let reader_manager = Arc::clone(&manager);
    let reader_session = session_id.clone();
    let reader_control = control;
    let reader_sink = sink;
    let reader = std::thread::Builder::new()
        .name(format!("native-voice-reader-{session_id}"))
        .spawn(move || {
            let mut reported_error = false;
            let mut ready_seen = false;
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) {
                    if let (Some(kind), Some(text)) = (
                        value.get("type").and_then(|value| value.as_str()),
                        value.get("text").and_then(|value| value.as_str()),
                    ) {
                        if matches!(kind, "ready" | "interim" | "final" | "error") {
                            reported_error |= kind == "error";
                            ready_seen |= kind == "ready";
                            reader_sink(kind, text);
                        }
                    }
                }
            }

            let process = reader_manager.take_matching(&reader_session, Some(&reader_control));
            if let Some(mut process) = process {
                let _ = process.child.wait();
            }
            let timed_out = reader_control.timed_out.load(Ordering::SeqCst);
            let cancelled = reader_control.cancelled.load(Ordering::SeqCst);
            let finish_requested = reader_control.finish_requested.load(Ordering::SeqCst);
            if let Some(error) = unexpected_exit_error(
                ready_seen,
                reported_error,
                finish_requested,
                timed_out,
                cancelled,
            ) {
                reader_sink("error", error);
            }
            reader_sink("ended", "");
        });
    if reader.is_err() {
        let _ = cancel_session(&manager, &session_id);
        return Err("Unable to monitor Windows dictation".into());
    }
    Ok(())
}

/// Request a graceful finish and schedule the shared merge timeout.
///
/// The sink receives `("error", "finish_timeout")` only when the timeout
/// worker cannot terminate the owned process. A successful timeout is reported
/// by the reader thread together with the terminal `ended` event.
#[cfg(windows)]
pub fn finish_session(
    manager: Arc<VoiceManager>,
    session_id: String,
    sink: DictationSink,
) -> Result<(), String> {
    use std::io::Write;

    if !valid_session_id(&session_id) {
        return Err("Invalid native dictation session".into());
    }
    let request = {
        let mut active = manager.lock_active();
        let Some(process) = active
            .as_mut()
            .filter(|process| process.session_id == session_id)
        else {
            return Ok(());
        };
        if process
            .control
            .finish_requested
            .swap(true, Ordering::SeqCst)
        {
            return Ok(());
        }
        process
            .child
            .stdin
            .as_mut()
            .ok_or_else(|| "Native dictation input is unavailable".to_string())
            .and_then(|stdin| {
                stdin
                    .write_all(b"finish\n")
                    .and_then(|_| stdin.flush())
                    .map_err(|_| "Unable to finish native dictation".to_string())
            })
            .map(|_| Arc::clone(&process.control))
    };
    let control = match request {
        Ok(control) => control,
        Err(error) => {
            let _ = cancel_session(&manager, &session_id);
            return Err(error);
        }
    };
    let timeout_manager = Arc::clone(&manager);
    let timeout_session = session_id.clone();
    let timeout_control = control;
    let timeout_sink = sink;
    let spawned = std::thread::Builder::new()
        .name(format!("native-voice-timeout-{session_id}"))
        .spawn(move || {
            std::thread::sleep(NATIVE_FINISH_TIMEOUT);
            if expire_finish(&timeout_manager, &timeout_session, &timeout_control).is_err() {
                timeout_sink("error", "finish_timeout");
            }
        });
    if spawned.is_err() {
        let _ = cancel_session(&manager, &session_id);
        return Err("Unable to schedule the native dictation timeout".into());
    }
    Ok(())
}

#[tauri::command]
pub fn cancel_native_voice(
    manager: State<'_, Arc<VoiceManager>>,
    session_id: String,
) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (manager, session_id);
        Err("Native dictation is only available on Windows".into())
    }
    #[cfg(windows)]
    {
        cancel_session(&manager, &session_id)
    }
}

#[tauri::command]
pub fn stop_native_voice(
    manager: State<'_, Arc<VoiceManager>>,
    session_id: String,
) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (manager, session_id);
        Err("Native dictation is only available on Windows".into())
    }
    #[cfg(windows)]
    {
        cancel_session(&manager, &session_id)
    }
}

#[tauri::command]
pub fn finish_native_voice(
    window: WebviewWindow,
    manager: State<'_, Arc<VoiceManager>>,
    session_id: String,
) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (window, manager, session_id);
        Err("Native dictation is only available on Windows".into())
    }
    #[cfg(windows)]
    {
        if window.label() != "main" {
            return Err("Invalid native dictation request".into());
        }
        let sink = window_sink(window, session_id.clone());
        finish_session(manager.inner().clone(), session_id, sink)
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    fn test_process(session_id: &str, control: Arc<VoiceControl>) -> VoiceProcess {
        let executable = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let child = Command::new(executable)
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Start-Sleep -Seconds 30",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x08000000)
            .spawn()
            .unwrap();
        VoiceProcess {
            session_id: session_id.into(),
            child,
            control,
        }
    }

    #[test]
    fn timeout_kills_and_releases_only_the_matching_control() {
        let manager = VoiceManager::default();
        let control = Arc::new(VoiceControl::default());
        let wrong_control = Arc::new(VoiceControl::default());
        *manager.lock_active() = Some(test_process("session", control.clone()));

        expire_finish(&manager, "session", &wrong_control).unwrap();
        assert!(manager.lock_active().is_some());
        assert!(!control.timed_out.load(Ordering::SeqCst));

        expire_finish(&manager, "session", &control).unwrap();
        assert!(manager.lock_active().is_none());
        assert!(control.timed_out.load(Ordering::SeqCst));
    }

    #[test]
    fn cancel_is_immediate_and_idempotent() {
        let manager = VoiceManager::default();
        let control = Arc::new(VoiceControl::default());
        *manager.lock_active() = Some(test_process("session", control.clone()));

        cancel_session(&manager, "session").unwrap();
        cancel_session(&manager, "session").unwrap();
        assert!(manager.lock_active().is_none());
        assert!(control.cancelled.load(Ordering::SeqCst));
    }

    #[test]
    fn unexpected_native_exit_is_never_reported_as_a_clean_stop() {
        assert_eq!(
            unexpected_exit_error(false, false, false, false, false),
            Some("start_failed")
        );
        assert_eq!(
            unexpected_exit_error(true, false, false, false, false),
            Some("recognition_ended")
        );
        assert_eq!(
            unexpected_exit_error(true, false, false, true, false),
            Some("finish_timeout")
        );
        assert_eq!(unexpected_exit_error(true, false, true, false, false), None);
        assert_eq!(unexpected_exit_error(true, false, false, false, true), None);
        assert_eq!(
            unexpected_exit_error(false, true, false, false, false),
            None
        );
    }
}

#[tauri::command]
pub fn start_native_voice(
    window: WebviewWindow,
    manager: State<'_, Arc<VoiceManager>>,
    session_id: String,
    language: String,
) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (window, manager, session_id, language);
        Err("Native dictation is only available on Windows".into())
    }
    #[cfg(windows)]
    {
        if window.label() != "main" || !valid_session_id(&session_id) || !valid_language(&language)
        {
            return Err("Invalid native dictation request".into());
        }
        let sink = window_sink(window, session_id.clone());
        start_session(manager.inner().clone(), session_id, language, sink)
    }
}
