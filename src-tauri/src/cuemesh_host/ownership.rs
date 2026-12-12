//! Elect one publisher per user or explicit CUEMESH_HOME, exactly like the CLI.
//! Keep the lock until serve_until has finished draining all work.
use super::{resolve_cuemesh_home, CueMeshHostStatus, CUEMESH_EMBEDDED_VERSION};
use crate::cuemesh::{probe_service, read_endpoint, service_run_dir, EndpointRecord};
use cuemesh_lifecycle::{InstanceLock, LockError};
use serde_json::{json, Value};
use std::{fs, net::SocketAddr, path::PathBuf, time::Duration};

pub(super) enum Service {
    Adopt(CueMeshHostStatus),
    Start(Lease),
}

pub(super) struct Lease {
    _lock: InstanceLock,
    endpoint: PathBuf,
    published: Option<String>,
}

impl Lease {
    pub(super) fn publish(
        &mut self,
        bind: SocketAddr,
        mode: &str,
        token_required: bool,
        instance_id: &str,
    ) -> std::io::Result<()> {
        let record = json!({
            "product": "CueMesh",
            "pid": std::process::id(),
            "mode": mode,
            "bind": bind.to_string(),
            "token_required": token_required,
            "owner_pid": std::process::id(),
            "instance_id": instance_id,
            "api_version": "v1",
            "version": CUEMESH_EMBEDDED_VERSION,
        });
        let mut temp = tempfile::NamedTempFile::new_in(self.endpoint.parent().unwrap())?;
        serde_json::to_writer_pretty(&mut temp, &record)?;
        temp.persist(&self.endpoint).map_err(|e| e.error)?;
        self.published = Some(instance_id.to_owned());
        Ok(())
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        let Some(id) = &self.published else { return };
        let current = fs::read(&self.endpoint)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
        if current.is_some_and(|v| v["instance_id"].as_str() == Some(id)) {
            let _ = fs::remove_file(&self.endpoint);
        }
    }
}

async fn external(bind: SocketAddr, entry: Option<&EndpointRecord>) -> Option<CueMeshHostStatus> {
    let probe = probe_service(bind, entry).await?;
    // Adoption requires a verified CueMesh runtime. A bare 401 (token-required
    // probe with no runtime) can come from any foreign listener on the port;
    // it is surfaced by discovery for the UI, never adopted as a local service.
    let runtime = probe.runtime?;
    let locked = probe.endpoint.token_required;
    // For a wildcard bind the runtime reports its actual bind (e.g.
    // 0.0.0.0:<port>); the port must still match the published endpoint. The
    // probe returns a loopback URL, so Desktop never caches a wildcard address.
    let actual = runtime["bind"]
        .as_str()
        .and_then(|s| s.parse::<SocketAddr>().ok())
        .unwrap_or(bind);
    if actual.port() != bind.port() {
        return None;
    }
    Some(CueMeshHostStatus {
        online: !locked,
        mode: "external".into(),
        bind: actual.to_string(),
        loopback_url: probe.endpoint.base_url,
        port: bind.port(),
        lan_enabled: !actual.ip().is_loopback(),
        token_required: locked || probe.endpoint.managed_preview,
        web_bundle_hosted: !locked,
        version: runtime["version"]
            .as_str()
            .unwrap_or(if locked { "locked" } else { "unknown" })
            .into(),
        home_dir: resolve_cuemesh_home().to_string_lossy().into_owned(),
        sse_token: probe.sse_token,
        last_error: locked.then(|| "External CueMesh listener requires an API token".to_owned()),
    })
}

async fn published() -> Option<CueMeshHostStatus> {
    let entry = read_endpoint()?;
    if !cuemesh_lifecycle::is_alive(entry.pid) {
        return None;
    }
    // `probe_service` now verifies PID/instance before accepting a 401, so an
    // unauthenticated foreign listener can never be adopted here.
    external(entry.bind, Some(&entry)).await
}

pub(super) async fn acquire(port: u16) -> Result<Service, String> {
    let run = service_run_dir().ok_or("Cannot resolve the CueMesh service directory")?;
    if let Some(status) = published().await {
        return Ok(Service::Adopt(status));
    }
    let path = run.join("cuemesh.service.lock");
    // Take the lock ourselves. A previous owner may have released it between
    // the endpoint probe and here (e.g. its CLI failed to start), so we retry
    // acquisition — not just endpoint polling — within a bounded window. A
    // concurrent winner may still be migrating SQLite or publishing its port.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    let lock = loop {
        let attempt_path = path.clone();
        let attempt = tokio::task::spawn_blocking(move || InstanceLock::acquire(&attempt_path))
            .await
            .map_err(|error| error.to_string())?;
        match attempt {
            Ok(lock) => break lock,
            Err(LockError::Held) => {
                // The winner may publish its endpoint slightly after taking
                // the lock; adopt it rather than waiting for a release.
                if let Some(status) = published().await {
                    return Ok(Service::Adopt(status));
                }
                if tokio::time::Instant::now() >= deadline {
                    return Err(
                        "CueMesh service lock is held but its local endpoint could not be verified"
                            .into(),
                    );
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            Err(error) => return Err(format!("Cannot acquire the CueMesh service lock: {error}")),
        }
    };
    // We own the lock. Re-check for a service published by the previous owner
    // before booting our own embedded server.
    if let Some(status) = published().await {
        return Ok(Service::Adopt(status));
    }
    if port != 0 && std::env::var_os("CUEMESH_HOME").is_none_or(|v| v.is_empty()) {
        if let Some(status) = external(([127, 0, 0, 1], port).into(), None).await {
            return Ok(Service::Adopt(status));
        }
    }
    Ok(Service::Start(Lease {
        _lock: lock,
        endpoint: run.join("cuemesh.endpoint.json"),
        published: None,
    }))
}
