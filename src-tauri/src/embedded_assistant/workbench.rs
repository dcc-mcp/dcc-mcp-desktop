//! A linked editor may display the actual in-process Desktop workbench.
//! No URL, path, credentials, task lease or generic native command crosses the boundary.
use super::Instance;
use serde_json::{json, Value};
use std::sync::OnceLock;

#[derive(Default)]
pub(super) struct Publisher(OnceLock<Box<dyn Fn() -> Option<u16> + Send + Sync>>);

impl Publisher {
    /// Desktop starts CueMesh and the native listener concurrently. Give a
    /// starting in-process owner a short chance to publish its verified port.
    /// Standalone deployments have no publisher and incur no extra wait.
    pub(super) async fn available(&self, instance: &Instance) -> bool {
        if self.0.get().is_none() {
            return false;
        }
        for _ in 0..20 {
            if self.binding(instance).is_some() {
                return true;
            }
            tokio::time::sleep(std::time::Duration::from_millis(75)).await;
        }
        self.binding(instance).is_some()
    }

    pub(super) fn publish(&self, resolve: impl Fn() -> Option<u16> + Send + Sync + 'static) {
        let _ = self.0.set(Box::new(resolve));
    }

    pub(super) fn binding(&self, instance: &Instance) -> Option<Value> {
        instance.validate().ok()?;
        let port = self.0.get()?().filter(|port| *port > 0)?;
        let digest = web_digest()?;
        Some(json!({
            "version": 1,
            "port": port,
            "hostPid": instance.pid,
            "instanceId": instance.instance_id,
            "dccType": instance.dcc_type,
            "webSha256": digest
        }))
    }
}

fn web_digest() -> Option<&'static str> {
    static DIGEST: OnceLock<Option<String>> = OnceLock::new();
    DIGEST
        .get_or_init(|| {
            let inventory: Value = serde_json::from_str(super::preview_assets::CURRENT).ok()?;
            let pin: Value =
                serde_json::from_str(include_str!("../../../docs/assistant-build-pin.json"))
                    .ok()?;
            let digest = inventory["sha256"].as_str()?;
            (pin["sha256"].as_str()? == digest
                && digest.len() == 64
                && digest
                    .bytes()
                    .all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f')))
            .then(|| digest.to_owned())
        })
        .as_deref()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicU16, Ordering},
        Arc,
    };
    use uuid::Uuid;

    #[test]
    fn only_the_owning_desktop_binds_the_current_editor_and_current_port() {
        let mut instance = Instance {
            instance_id: Uuid::new_v4(),
            pid: 238,
            dcc_type: "maya".to_owned(),
        };
        let entry = Publisher::default();
        assert_eq!(entry.binding(&instance), None);
        let port = Arc::new(AtomicU16::new(0));
        let live = port.clone();
        entry.publish(move || Some(live.load(Ordering::SeqCst)));
        assert_eq!(entry.binding(&instance), None);
        for chosen in [40201, 40517] {
            port.store(chosen, Ordering::SeqCst);
            let binding = entry.binding(&instance).unwrap();
            assert_eq!(binding["port"], chosen);
            assert_eq!(binding["instanceId"], json!(instance.instance_id));
            assert_eq!(binding["hostPid"], instance.pid);
            assert_eq!(binding["dccType"], "maya");
            assert_eq!(binding["webSha256"].as_str().unwrap().len(), 64);
            assert_eq!(binding.as_object().unwrap().len(), 6);
        }
        instance.pid = 0;
        assert_eq!(entry.binding(&instance), None);
    }
}
