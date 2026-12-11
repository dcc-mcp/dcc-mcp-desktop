//! Line-delimited JSON-RPC client for a child process such as `codex app-server`.
//!
//! Requests are correlated by id; every message that is not a response to a
//! pending request is surfaced as a notification on a channel so callers can
//! drive handshakes and forward events.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::{json, Value};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RpcError {
    Io(String),
    Protocol(String),
    Remote {
        method: String,
        message: String,
        code: Option<i64>,
    },
    Timeout {
        method: String,
        millis: u64,
    },
    Closed,
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RpcError::Io(message) => write!(f, "io error: {message}"),
            RpcError::Protocol(message) => write!(f, "protocol error: {message}"),
            RpcError::Remote {
                method,
                message,
                code,
            } => match code {
                Some(code) => write!(f, "{method} failed ({code}): {message}"),
                None => write!(f, "{method} failed: {message}"),
            },
            RpcError::Timeout { method, millis } => {
                write!(f, "{method} timed out after {millis}ms")
            }
            RpcError::Closed => write!(f, "the voice process exited"),
        }
    }
}

impl std::error::Error for RpcError {}

/// Environment variables that would flip `codex` from ChatGPT subscription auth
/// to API-key auth. They are stripped before the voice process starts.
pub const STRIPPED_ENV: [&str; 3] = ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_CHATGPT_TOKEN"];

/// Resolve a program name the way a shell would. On Windows `codex` is usually a
/// `.cmd` shim from npm, which `Command::new` will not find on its own, and the
/// extensionless file next to it is a POSIX shim Windows cannot execute.
pub fn resolve_program(program: &Path) -> Option<PathBuf> {
    let bare = program.extension().is_none()
        && program
            .parent()
            .map(|parent| parent.as_os_str().is_empty())
            .unwrap_or(true);
    if !bare {
        return program.exists().then(|| program.to_path_buf());
    }

    let path_var = std::env::var_os("PATH").unwrap_or_default();
    let extensions: &[&str] = if cfg!(windows) {
        &[".exe", ".cmd", ".bat"]
    } else {
        &["", ".exe", ".cmd", ".bat"]
    };
    for directory in std::env::split_paths(&path_var) {
        for extension in extensions {
            let candidate = directory.join(format!("{}{extension}", program.display()));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

pub struct RpcClient {
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    tree_guard: Mutex<Option<sidecarkit::ProcessTreeGuard>>,
    pending: Arc<Mutex<HashMap<u64, Sender<Value>>>>,
    notifications: Mutex<Receiver<Value>>,
    next_id: AtomicU64,
    closed: Arc<AtomicBool>,
}

impl RpcClient {
    pub fn spawn(
        program: &Path,
        args: &[String],
        cwd: Option<&Path>,
        envs: &[(String, String)],
    ) -> Result<Arc<Self>, RpcError> {
        let resolved = resolve_program(program);
        let mut command = Command::new(resolved.as_deref().unwrap_or(program));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        command
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(cwd) = cwd {
            command.current_dir(cwd);
        }
        for (key, value) in envs {
            command.env(key, value);
        }
        for key in STRIPPED_ENV {
            command.env_remove(key);
        }

        let mut child = command
            .spawn()
            .map_err(|error| RpcError::Io(format!("failed to start voice process: {error}")))?;

        let tree_guard = sidecarkit::ProcessTreeGuard::new().ok().and_then(|guard| {
            guard.attach_verified(child.id(), None).ok()?;
            Some(guard)
        });

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| RpcError::Io("voice process has no stdin".to_string()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| RpcError::Io("voice process has no stdout".to_string()))?;

        let pending: Arc<Mutex<HashMap<u64, Sender<Value>>>> = Arc::new(Mutex::new(HashMap::new()));
        let (notify_tx, notify_rx) = mpsc::channel::<Value>();
        let closed = Arc::new(AtomicBool::new(false));

        {
            let pending = Arc::clone(&pending);
            let closed = Arc::clone(&closed);
            thread::spawn(move || {
                let reader = BufReader::new(stdout);
                for line in reader.lines() {
                    let Ok(line) = line else { break };
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
                        continue;
                    };
                    if let Some(id) = value.get("id").and_then(Value::as_u64) {
                        let waiter = pending.lock().expect("pending map poisoned").remove(&id);
                        if let Some(waiter) = waiter {
                            let _ = waiter.send(value);
                            continue;
                        }
                    }
                    let _ = notify_tx.send(value);
                }
                closed.store(true, Ordering::SeqCst);
            });
        }

        Ok(Arc::new(Self {
            stdin: Mutex::new(Some(stdin)),
            child: Mutex::new(Some(child)),
            tree_guard: Mutex::new(tree_guard),
            pending,
            notifications: Mutex::new(notify_rx),
            next_id: AtomicU64::new(1),
            closed,
        }))
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    pub fn request(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, RpcError> {
        if self.is_closed() {
            return Err(RpcError::Closed);
        }

        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::channel::<Value>();
        self.pending
            .lock()
            .expect("pending map poisoned")
            .insert(id, tx);

        let payload = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        self.write_line(&payload)?;

        match rx.recv_timeout(timeout) {
            Ok(value) => {
                if let Some(error) = value.get("error") {
                    let message = error
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("unknown error")
                        .to_string();
                    let code = error.get("code").and_then(Value::as_i64);
                    return Err(RpcError::Remote {
                        method: method.to_string(),
                        message,
                        code,
                    });
                }
                Ok(value.get("result").cloned().unwrap_or(Value::Null))
            }
            Err(RecvTimeoutError::Timeout) => {
                self.pending
                    .lock()
                    .expect("pending map poisoned")
                    .remove(&id);
                Err(RpcError::Timeout {
                    method: method.to_string(),
                    millis: timeout.as_millis() as u64,
                })
            }
            Err(RecvTimeoutError::Disconnected) => Err(RpcError::Closed),
        }
    }

    pub fn notify(&self, method: &str) -> Result<(), RpcError> {
        let payload = json!({ "jsonrpc": "2.0", "method": method });
        self.write_line(&payload)
    }

    pub fn next_notification(&self, timeout: Duration) -> Result<Value, RpcError> {
        let receiver = self
            .notifications
            .lock()
            .expect("notification receiver poisoned");
        match receiver.recv_timeout(timeout) {
            Ok(value) => Ok(value),
            Err(RecvTimeoutError::Timeout) => Err(RpcError::Timeout {
                method: "notification".to_string(),
                millis: timeout.as_millis() as u64,
            }),
            Err(RecvTimeoutError::Disconnected) => Err(RpcError::Closed),
        }
    }

    /// Gracefully close stdin when uncontended, wait briefly for polite exit, then terminate
    /// the entire OS process tree. Safe and idempotent to call before `Drop` (e.g., when a pump
    /// thread still holds an `Arc<RpcClient>` or another thread is blocked inside `write_line`).
    pub fn shutdown(&self, grace: Duration) {
        self.closed.store(true, Ordering::SeqCst);
        // Never block on `self.stdin`: a stalled writer holding the stdin mutex must not stall
        // teardown. Killing the child/process tree breaks the pipe and unblocks any stuck write.
        let stdin_closed = match self.stdin.try_lock() {
            Ok(mut guard) => {
                guard.take();
                true
            }
            Err(std::sync::TryLockError::Poisoned(poisoned)) => {
                poisoned.into_inner().take();
                true
            }
            Err(std::sync::TryLockError::WouldBlock) => false,
        };

        let mut exited = false;
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                if stdin_closed && !grace.is_zero() {
                    let deadline = std::time::Instant::now() + grace;
                    loop {
                        if matches!(child.try_wait(), Ok(Some(_))) {
                            exited = true;
                            break;
                        }
                        if std::time::Instant::now() >= deadline {
                            break;
                        }
                        thread::sleep(Duration::from_millis(50));
                    }
                }
                if !exited {
                    if let Ok(mut tree) = self.tree_guard.lock() {
                        if let Some(tree_guard) = tree.take() {
                            let _ = tree_guard.terminate();
                        }
                    }
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }
        if let Ok(mut tree) = self.tree_guard.lock() {
            // Always terminate any lingering grandchildren (e.g. `.cmd -> node -> codex`).
            if let Some(tree_guard) = tree.take() {
                let _ = tree_guard.terminate();
            }
        }
        if let Ok(mut guard) = self.stdin.try_lock() {
            guard.take();
        }
    }

    fn write_line(&self, payload: &Value) -> Result<(), RpcError> {
        let encoded = serde_json::to_string(payload)
            .map_err(|error| RpcError::Protocol(format!("failed to encode request: {error}")))?;
        let mut guard = self.stdin.lock().expect("stdin poisoned");
        let stdin = guard.as_mut().ok_or(RpcError::Closed)?;
        writeln!(stdin, "{encoded}").map_err(|error| RpcError::Io(error.to_string()))?;
        stdin
            .flush()
            .map_err(|error| RpcError::Io(error.to_string()))
    }
}

impl Drop for RpcClient {
    fn drop(&mut self) {
        // Closing stdin is the polite hangup: an app-server with no input exits
        // on its own, which also covers the `.cmd` shim case where the real
        // process is a grandchild of the one we spawned.
        self.shutdown(Duration::from_millis(600));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_api_key_helpers_name_the_same_env_vars() {
        assert!(STRIPPED_ENV.contains(&"OPENAI_API_KEY"));
    }

    #[test]
    fn resolves_a_bare_program_through_path() {
        #[cfg(windows)]
        {
            let resolved = resolve_program(Path::new("cmd")).expect("cmd.exe is on PATH");
            assert!(resolved.to_string_lossy().to_lowercase().ends_with(".exe"));
        }
        #[cfg(not(windows))]
        {
            let resolved = resolve_program(Path::new("sh")).expect("sh is on PATH");
            assert!(resolved.is_file());
        }
    }

    #[test]
    fn keeps_an_explicit_path_as_given() {
        assert!(resolve_program(Path::new("./definitely-not-here-binary")).is_none());
    }

    #[test]
    fn shutdown_does_not_block_when_stdin_mutex_is_held() {
        let client = RpcClient::spawn(
            Path::new("node"),
            &["-e".to_string(), "setInterval(() => {}, 1000);".to_string()],
            None,
            &[],
        )
        .expect("spawn node sleeper");

        // Simulate a concurrent writer stuck holding the stdin mutex on a stalled pipe.
        let _held_stdin = client.stdin.lock().expect("lock stdin");

        let started = std::time::Instant::now();
        client.shutdown(Duration::from_millis(600));
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "shutdown must terminate the child immediately without waiting on stdin, took {:?}",
            started.elapsed()
        );
        assert!(client.is_closed());
    }
}
