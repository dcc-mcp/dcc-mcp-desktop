//! A narrow, native handoff to the independently installed DCC Buddy Voice client.
//! Desktop owns the executable path and loopback endpoint. No credentials are exported.
use serde::{Deserialize, Serialize};
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{mpsc, Mutex},
    time::Duration,
};

/// Bounded window for a negotiated Voice receiver's acceptance response.
const ACCEPTANCE_TIMEOUT: Duration = Duration::from_secs(10);
/// Maximum size of an acceptance line; a silent client cannot stream
/// unbounded output into the pipe reader.
const ACCEPTANCE_LINE_LIMIT: u64 = 4096;

#[derive(Deserialize, Serialize)]
pub struct Model {
    value: String,
    label: String,
}

#[derive(Deserialize, Serialize)]
pub struct Choice {
    agent: String,
    model: String,
    effort: String,
    tier: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DccTarget {
    app: String,
    instance_id: String,
    pid: u32,
}

#[derive(Deserialize, Serialize)]
pub struct Request {
    choice: Choice,
    session: Option<String>,
    models: Vec<Model>,
    #[serde(default, rename = "dccTarget")]
    dcc_target: Option<DccTarget>,
}

struct ActiveChild {
    child: Child,
    acceptance_rx: Option<mpsc::Receiver<Result<String, String>>>,
}

static ACTIVE: Mutex<Option<ActiveChild>> = Mutex::new(None);

fn identifier(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 256
        && !matches!(s, "." | "..")
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
}

fn handoff(req: Request, port: u16) -> Result<Vec<u8>, String> {
    if !identifier(&req.choice.agent)
        || req.session.as_deref().is_some_and(|id| !identifier(id))
        || req.models.len() > 256
        || port == 0
    {
        return Err("invalid_context".into());
    }
    let mut data = serde_json::json!({
        "version": 1,
        "port": port,
        "choice": req.choice,
        "session": req.session,
        "models": req.models,
        "listen": true
    });
    if let Some(target) = req.dcc_target {
        if target.pid == 0
            || !identifier(&target.app)
            || !identifier(&target.instance_id)
            || req.session.is_none()
        {
            return Err("invalid_context".into());
        }
        // A legacy client rejects unknown fields. It must never silently
        // widen a bound Desktop call into an unbound computer session.
        data["dccTarget"] = serde_json::json!(target);
    }
    let bytes = serde_json::to_vec(&data).map_err(|_| "invalid_context")?;
    if bytes.len() > 65535 {
        return Err("invalid_context".into());
    }
    Ok(bytes)
}

/// Validate one acceptance JSON line from a negotiated Voice receiver.
fn parse_acceptance(line: &str) -> Result<(), String> {
    let response: serde_json::Value =
        serde_json::from_str(line.trim()).map_err(|_| "acceptance_failed".to_string())?;
    match response
        .get("accepted")
        .and_then(serde_json::Value::as_bool)
    {
        Some(true) => Ok(()),
        Some(false) => Err("launch_rejected".into()),
        None => Err("acceptance_failed".into()),
    }
}

/// Spawn a single reusable line reader over the receiver's stdout pipe.
/// Keeping one `BufReader` alive across requests preserves buffered bytes for
/// subsequent handoffs while bounding each line to avoid unbounded memory use.
fn spawn_acceptance_reader<R: Read + Send + 'static>(
    reader: R,
) -> mpsc::Receiver<Result<String, String>> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        loop {
            let mut line = Vec::new();
            let result = (&mut reader)
                .take(ACCEPTANCE_LINE_LIMIT + 1)
                .read_until(b'\n', &mut line)
                .map_err(|_| "acceptance_failed".to_string())
                .and_then(|read| {
                    if read == 0 {
                        return Err("acceptance_failed".into());
                    }
                    if line.len() as u64 > ACCEPTANCE_LINE_LIMIT {
                        return Err("acceptance_failed".into());
                    }
                    String::from_utf8(line).map_err(|_| "acceptance_failed".into())
                });
            let done = result.is_err();
            if tx.send(result).is_err() || done {
                break;
            }
        }
    });
    rx
}

fn await_acceptance(
    rx: &mpsc::Receiver<Result<String, String>>,
    timeout: Duration,
) -> Result<(), String> {
    let line = match rx.recv_timeout(timeout) {
        Ok(result) => result?,
        Err(mpsc::RecvTimeoutError::Timeout) => return Err("acceptance_timeout".into()),
        Err(mpsc::RecvTimeoutError::Disconnected) => return Err("acceptance_failed".into()),
    };
    parse_acceptance(&line)
}

fn stop_child(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

/// The installed Voice receiver rejects unknown fields, so the negotiated
/// acceptance protocol is only enabled for compatible receiver builds.
fn negotiated_receiver() -> bool {
    false
}

fn start(req: Request) -> Result<(), String> {
    let (url, requires_auth, lan) =
        crate::cuemesh_host::hosted_loopback_endpoint().ok_or("service_unavailable")?;
    if requires_auth || lan {
        return Err("shared_endpoint".into());
    }
    let port = url
        .strip_prefix("http://127.0.0.1:")
        .and_then(|p| p.parse().ok())
        .ok_or("invalid_endpoint")?;
    let expects_acceptance = negotiated_receiver();
    let mut payload = handoff(req, port)?;
    payload.push(b'\n');
    let exe = PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("install_required")?)
        .join("DccBuddy")
        .join("Voice")
        .join("dcc-buddy-voice.exe");
    if !exe.is_file() {
        return Err("install_required".into());
    }
    let mut lock = ACTIVE.lock().map_err(|_| "unavailable")?;
    if let Some(active) = lock.as_mut() {
        if active
            .child
            .try_wait()
            .map_err(|_| "unavailable")?
            .is_none()
        {
            let write_result =
                active
                    .child
                    .stdin
                    .as_mut()
                    .ok_or("launch_failed")
                    .and_then(|stdin| {
                        stdin
                            .write_all(&payload)
                            .and_then(|_| stdin.flush())
                            .map_err(|_| "launch_failed")
                    });
            if let Err(err) = write_result {
                stop_child(&mut active.child);
                *lock = None;
                return Err(err.into());
            }
            if expects_acceptance {
                let result = match active.acceptance_rx.as_ref() {
                    Some(rx) => await_acceptance(rx, ACCEPTANCE_TIMEOUT),
                    None => Err("acceptance_unavailable".into()),
                };
                if let Err(err) = result {
                    if err != "launch_rejected" {
                        stop_child(&mut active.child);
                        *lock = None;
                    }
                    return Err(err);
                }
            }
            return Ok(());
        }
        *lock = None;
    }
    let mut child = Command::new(&exe)
        .arg("--desktop")
        .env_remove("CUEMESH_TOKEN")
        .env_remove("CUEMESH_API_URL")
        .env_remove("DCC_BUDDY_SESSION")
        .stdin(Stdio::piped())
        .stdout(if expects_acceptance {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "launch_failed")?;
    let mut acceptance_rx = None;
    let launch = (|| -> Result<(), String> {
        let stdin = child.stdin.as_mut().ok_or("launch_failed")?;
        stdin.write_all(&payload).map_err(|_| "launch_failed")?;
        stdin.flush().map_err(|_| "launch_failed")?;
        if expects_acceptance {
            let stdout = child.stdout.take().ok_or("acceptance_unavailable")?;
            let rx = spawn_acceptance_reader(stdout);
            await_acceptance(&rx, ACCEPTANCE_TIMEOUT)?;
            acceptance_rx = Some(rx);
        }
        Ok(())
    })();
    if let Err(err) = launch {
        stop_child(&mut child);
        return Err(err);
    }
    *lock = Some(ActiveChild {
        child,
        acceptance_rx,
    });
    Ok(())
}

#[tauri::command]
pub async fn open_voice_control(webview: tauri::Webview, request: Request) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("untrusted_caller".into());
    }
    tauri::async_runtime::spawn_blocking(move || start(request))
        .await
        .map_err(|_| "launch_failed".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Request {
        Request {
            choice: Choice {
                agent: "codex".into(),
                model: "model-a".into(),
                effort: "medium".into(),
                tier: "standard".into(),
            },
            session: Some("ses_34".into()),
            dcc_target: None,
            models: vec![Model {
                value: "model-a".into(),
                label: "A".into(),
            }],
        }
    }

    #[test]
    fn handoff_is_versioned_and_scoped() {
        let value: serde_json::Value =
            serde_json::from_slice(&handoff(sample(), 4159).unwrap()).unwrap();
        assert_eq!(value["version"], 1);
        assert_eq!(value["listen"], true);
        assert_eq!(value["session"], "ses_34");
        assert_eq!(value["port"], 4159);
        assert!(value.get("token").is_none());
        assert!(value.get("path").is_none());
    }

    #[test]
    fn preserve_exact_dcc_selection_and_reject_incomplete_bindings() {
        let mut req = sample();
        req.dcc_target = Some(DccTarget {
            app: "demo".into(),
            instance_id: "c455b256-1f12-4589-ad51-368912be836b".into(),
            pid: 42,
        });
        let data: serde_json::Value = serde_json::from_slice(&handoff(req, 4159).unwrap()).unwrap();
        assert_eq!(data["dccTarget"]["pid"], 42);
        assert_eq!(data["dccTarget"]["app"], "demo");
        assert!(data["dccTarget"]["instanceId"].is_string());
        let mut invalid = sample();
        invalid.dcc_target = Some(DccTarget {
            app: "demo".into(),
            instance_id: "id".into(),
            pid: 0,
        });
        assert!(handoff(invalid, 4159).is_err());
    }

    #[test]
    fn invalid_selectors_are_rejected_before_launch() {
        let mut invalid = sample();
        invalid.session = Some("../other".into());
        assert!(handoff(invalid, 4159).is_err());
        assert!(handoff(sample(), 0).is_err());
    }

    #[test]
    fn handoff_omits_acceptance_for_installed_receiver() {
        let data: serde_json::Value =
            serde_json::from_slice(&handoff(sample(), 4159).unwrap()).unwrap();
        assert!(data.get("acceptance").is_none());
        assert_eq!(data["version"], 1);
        assert_eq!(data["listen"], true);
    }

    #[test]
    fn acceptance_reader_times_out_on_partial_line() {
        let (reader, mut writer) = std::io::pipe().unwrap();
        let rx = spawn_acceptance_reader(reader);
        writer.write_all(b"{\"accepted\":true").unwrap();
        writer.flush().unwrap();
        assert_eq!(
            await_acceptance(&rx, Duration::from_millis(120)),
            Err("acceptance_timeout".into())
        );
        drop(writer);
    }

    #[test]
    fn acceptance_reader_reuses_pipe_and_parses_responses() {
        let (reader, mut writer) = std::io::pipe().unwrap();
        let rx = spawn_acceptance_reader(reader);
        writer
            .write_all(b"{\"accepted\":true}\n{\"accepted\":false}\nnot json\n{}\n")
            .unwrap();
        writer.flush().unwrap();
        drop(writer);
        assert_eq!(await_acceptance(&rx, Duration::from_secs(2)), Ok(()));
        assert_eq!(
            await_acceptance(&rx, Duration::from_secs(2)),
            Err("launch_rejected".into())
        );
        assert_eq!(
            await_acceptance(&rx, Duration::from_secs(2)),
            Err("acceptance_failed".into())
        );
        assert_eq!(
            await_acceptance(&rx, Duration::from_secs(2)),
            Err("acceptance_failed".into())
        );
        assert_eq!(
            await_acceptance(&rx, Duration::from_secs(2)),
            Err("acceptance_failed".into())
        );
    }

    #[test]
    fn acceptance_reader_rejects_oversized_lines() {
        let (reader, mut writer) = std::io::pipe().unwrap();
        let rx = spawn_acceptance_reader(reader);
        std::thread::spawn(move || {
            let _ = writer.write_all(&vec![b'a'; ACCEPTANCE_LINE_LIMIT as usize + 64]);
        });
        assert_eq!(
            await_acceptance(&rx, Duration::from_secs(2)),
            Err("acceptance_failed".into())
        );
    }
}
