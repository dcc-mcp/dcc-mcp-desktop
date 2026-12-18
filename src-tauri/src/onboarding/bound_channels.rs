//! Only the embedded service may supply the minimal list and correlate an existing connection.
//! No installation discovery, credential APIs, reconnect, new subscriptions, or message endpoints.
#[cfg(test)]
mod loopback_tests;

use crate::cuemesh_host::hosted_bearer_for_loopback_url;
#[cfg(not(test))]
use crate::cuemesh_host::hosted_loopback_endpoint;
#[cfg(test)]
use loopback_tests::hosted_loopback_endpoint;
use reqwest::{Client, RequestBuilder, StatusCode};
use serde::{Deserialize, Serialize};
use std::time::Duration;

const PRIMARY: &str = "voxy-lead";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Channel {
    id: String,
    #[serde(skip_serializing)]
    agent_id: String,
    bot_name: String,
    connected: bool,
}

#[derive(Deserialize)]
struct Channels {
    channels: Vec<Channel>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    request_id: String,
    agent_id: String,
    installation_id: String,
    connected: bool,
    ok: bool,
}

#[derive(PartialEq, Eq, Clone)]
pub struct Challenge {
    installation: String,
    request_id: String,
}

impl Challenge {
    pub fn new(installation: String) -> Result<Self> {
        if !valid_id(&installation) {
            return Err("invalid");
        }
        Ok(Self {
            installation,
            request_id: uuid::Uuid::new_v4().to_string(),
        })
    }

    fn accepts(&self, receipt: &Receipt) -> bool {
        receipt.ok
            && receipt.connected
            && receipt.agent_id == PRIMARY
            && receipt.installation_id == self.installation
            && receipt.request_id == self.request_id
    }

    pub async fn verify(&self) -> Result<()> {
        let service = Service::local()?;
        let candidate = service
            .list()
            .await?
            .into_iter()
            .find(|c| c.id == self.installation)
            .ok_or("missing")?;
        if !candidate.connected {
            return Err("offline");
        }
        let request = service
            .client
            .post(format!("{}/{}/verify", service.path, self.installation))
            .json(&serde_json::json!({"request_id":self.request_id}));
        let receipt: Receipt = service.send(request).await?;
        if !self.accepts(&receipt) {
            return Err("unverified");
        }
        Ok(())
    }
}

fn valid_id(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

struct Service {
    base: String,
    path: String,
    protected: bool,
    client: Client,
}

impl Service {
    fn local() -> Result<Self> {
        let (base, protected, _) = hosted_loopback_endpoint().ok_or("noService")?;
        let path = format!("{base}/api/v1/personal/{PRIMARY}/wecom/channels");
        let client = Client::builder()
            .timeout(Duration::from_secs(12))
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "noService")?;
        Ok(Self {
            base,
            path,
            protected,
            client,
        })
    }

    async fn send<T: serde::de::DeserializeOwned>(&self, mut request: RequestBuilder) -> Result<T> {
        if self.protected {
            request =
                request.bearer_auth(hosted_bearer_for_loopback_url(&self.base).ok_or("noService")?);
        }
        let response = request.send().await.map_err(|_| "unverified")?;
        if response.status() == StatusCode::NOT_FOUND {
            return Err("unavailable");
        }
        if !response.status().is_success() {
            return Err("unverified");
        }
        let data = response.json::<T>().await.map_err(|_| "unverified")?;
        let (base, protected, _) = hosted_loopback_endpoint().ok_or("noService")?;
        if self.base != base || self.protected != protected {
            return Err("changed");
        }
        Ok(data)
    }

    async fn list(&self) -> Result<Vec<Channel>> {
        let data: Channels = self.send(self.client.get(&self.path)).await?;
        let mut ids = std::collections::HashSet::new();
        if data
            .channels
            .iter()
            .any(|c| c.agent_id != PRIMARY || !valid_id(&c.id) || !ids.insert(c.id.as_str()))
        {
            return Err("invalid");
        }
        Ok(data.channels)
    }
}

#[tauri::command]
pub async fn read_bound_channels<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
) -> Result<Vec<Channel>> {
    if window.label() != "main" {
        return Err("wrong_window");
    }
    Service::local()?.list().await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_this_request_channel_and_agent_can_complete() {
        let attempt = Challenge::new("channel-1".into()).unwrap();
        let mut receipt = Receipt {
            request_id: attempt.request_id.clone(),
            agent_id: PRIMARY.into(),
            installation_id: "channel-1".into(),
            connected: true,
            ok: true,
        };
        assert!(attempt.accepts(&receipt));
        assert!(!Challenge::new("channel-1".into())
            .unwrap()
            .accepts(&receipt));
        receipt.ok = false;
        assert!(!attempt.accepts(&receipt));
        receipt.ok = true;
        receipt.connected = false;
        assert!(!attempt.accepts(&receipt));
        receipt.connected = true;
        receipt.agent_id = "other".into();
        assert!(!attempt.accepts(&receipt));
        receipt.agent_id = PRIMARY.into();
        receipt.installation_id = "other".into();
        assert!(!attempt.accepts(&receipt));
        for id in ["", "../installations", "a/b", "%2f", "a?x"] {
            assert!(Challenge::new(id.into()).is_err())
        }
    }
    #[test]
    fn projects_only_public_channel_fields() {
        let item = Channel {
            id: "c".into(),
            agent_id: PRIMARY.into(),
            bot_name: "name".into(),
            connected: false,
        };
        assert_eq!(
            serde_json::to_value(item).unwrap(),
            serde_json::json!({"id":"c","bot_name":"name","connected":false})
        );
    }
}
