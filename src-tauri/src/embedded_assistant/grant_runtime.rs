//! A linked grant is a view of the existing workbench. Only a portable client
//! needs a private Studio runtime. Choosing the latter is a one-way transition.
use super::{runtime::Launch, Failure, Grant, Operation, Runtime, Scope, Selection, AGENT_ID};
use serde_json::{json, Value};
use std::sync::OnceLock;
use tokio::sync::{Mutex, MutexGuard, OnceCell};

#[derive(Default)]
pub(super) struct GrantRuntime(OnceLock<OnceCell<Mutex<Runtime>>>);

impl GrantRuntime {
    /// The choice is visible before the first await, even during initialization.
    pub(super) fn get(&self) -> Option<&OnceCell<Mutex<Runtime>>> {
        self.0.get()
    }

    pub(super) async fn prepare(&self, scope: &Scope, launch: Launch) -> Result<(), Failure> {
        let portable = self.0.get_or_init(OnceCell::new);
        portable
            .get_or_try_init(|| async {
                scope.resolve().await?;
                let runtime = launch(scope).await?;
                runtime.wait_until_ready().await?;
                scope.resolve().await?;
                Ok::<_, Failure>(Mutex::new(runtime))
            })
            .await?;
        Ok(())
    }

    pub(super) async fn lock(&self) -> Result<MutexGuard<'_, Runtime>, Failure> {
        Ok(self
            .get()
            .and_then(OnceCell::get)
            .ok_or(Failure::Unavailable)?
            .lock()
            .await)
    }
}

#[cfg(test)]
impl From<Mutex<Runtime>> for GrantRuntime {
    fn from(runtime: Mutex<Runtime>) -> Self {
        Self(OnceLock::from(OnceCell::new_with(Some(runtime))))
    }
}

impl Grant {
    pub(super) async fn linked_read(
        &self,
        operation: &Operation,
        selection: Option<Selection>,
        publisher: &super::workbench::Publisher,
    ) -> Result<Value, Failure> {
        self.scope.resolve().await?;
        if self.runtime.get().is_some() {
            return Err(Failure::Conflict);
        }
        let Some(hint) = publisher.binding(&self.scope.instance) else {
            self.retire_workbench();
            return Err(Failure::Unavailable);
        };
        let reply = match (operation, selection) {
            (Operation::GetSnapshot, Some(query)) if query.session_id.is_none() => {
                // The broker has no session to enumerate. The real workbench loads its
                // own roster, preferences, history and model limits from its service.
                let mut state = json!({
                    "agent": {"id": AGENT_ID, "name": "DCC Buddy"},
                    "sessions": [], "messages": [], "sessionId": null, "runs": [], "after": -1,
                });
                self.publish_workbench(&mut state, Some(hint));
                if state.get("workbench").is_none() {
                    return Err(Failure::Conflict);
                }
                state
            }
            (Operation::Status, None) => json!({
                "state": "ready", "agentId": AGENT_ID, "expiresAt": self.expires_at,
            }),
            _ => return Err(Failure::ConversationUnavailable),
        };
        operation.authorize_reply(&self.scope)?;
        Ok(reply)
    }
}
