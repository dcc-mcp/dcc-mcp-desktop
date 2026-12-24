//! Tauri may exit before the asynchronous HTTP listener gets a final poll.
//! Own the published address synchronously so the exit path can withdraw it.

use super::{discovery, Assistant};
use std::sync::{Arc, Mutex, Weak};

#[derive(Default)]
struct State {
    stopped: bool,
    publication: Option<discovery::Publication>,
    assistant: Weak<Assistant>,
}

#[derive(Default)]
pub(super) struct ListenerOwner {
    state: Mutex<State>,
    pub(super) stop: Arc<tokio::sync::Notify>,
}

impl ListenerOwner {
    pub(super) fn publish(
        &self,
        prepared: Option<discovery::Prepared>,
        assistant: &Arc<Assistant>,
    ) -> std::io::Result<bool> {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if state.stopped {
            return Ok(false);
        }
        state.assistant = Arc::downgrade(assistant);
        state.publication = prepared.map(discovery::Prepared::publish).transpose()?;
        Ok(true)
    }

    pub(super) fn shutdown(&self) {
        let (publication, assistant) = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if state.stopped {
                return;
            }
            state.stopped = true;
            (state.publication.take(), state.assistant.upgrade())
        };
        if let Some(assistant) = assistant {
            assistant.grants.close();
        }
        drop(publication);
        self.stop.notify_one();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::embedded_assistant::{Gateway, Grants};

    fn test_broker() -> Arc<Assistant> {
        Arc::new(Assistant {
            host: "127.0.0.1:12341".into(),
            gateway: Gateway {
                client: reqwest::Client::new(),
                base: String::new(),
            },
            pairing: tokio::sync::Mutex::new(()),
            grants: Grants::default(),
        })
    }

    #[test]
    fn exit_unpublishes_synchronously_and_cannot_clear_successor() {
        let temp = tempfile::tempdir().unwrap();
        let owner = ListenerOwner::default();
        let assistant = test_broker();
        let path = temp.path().join("assistant-v1.json");
        let pending = discovery::Prepared::new(temp.path(), &assistant.host).unwrap();
        assert!(!path.exists());
        assert!(owner.publish(pending, &assistant).unwrap());
        assert!(path.is_file());
        owner.shutdown();
        assert!(assistant
            .grants
            .closed
            .load(std::sync::atomic::Ordering::Acquire));
        assert!(!path.exists());
        let next = discovery::Publication::claim(temp.path(), "127.0.0.1:12342")
            .unwrap()
            .unwrap();
        owner.shutdown();
        assert!(path.is_file());
        drop(next);
        assert!(!path.exists());
    }

    #[test]
    fn exit_before_publish_suppresses_late_startup() {
        let temp = tempfile::tempdir().unwrap();
        let owner = ListenerOwner::default();
        let assistant = test_broker();
        let pending = discovery::Prepared::new(temp.path(), &assistant.host).unwrap();
        owner.shutdown();
        assert!(!owner.publish(pending, &assistant).unwrap());
        assert!(!temp.path().join("assistant-v1.json").exists());
    }
}
