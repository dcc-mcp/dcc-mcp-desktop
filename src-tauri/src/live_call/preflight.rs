//! Provider preflight for a live call.
//!
//! A call fails in two very different ways, and the user needs to be told which
//! one happened: no ChatGPT sign-in, or a Codex backend that was pointed at a
//! local gateway. The second is easy to miss because the gateway answers with
//! its own 404 and a list of unrelated endpoints, which says nothing to a person.

use serde_json::Value;

/// `model_provider` names that route Codex at OpenAI itself.
const OFFICIAL_PROVIDERS: [&str; 2] = ["openai", "openai-chatgpt"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Preflight {
    Ready,
    /// Not signed in, or signed in with an API key rather than a ChatGPT plan.
    AuthRequired {
        detail: String,
    },
    /// Codex is pointed at a gateway that has no realtime endpoint.
    ProviderMisconfigured {
        provider: String,
        base_url: String,
    },
}

impl Preflight {
    pub fn code(&self) -> &'static str {
        match self {
            Preflight::Ready => "ready",
            Preflight::AuthRequired { .. } => "auth_required",
            Preflight::ProviderMisconfigured { .. } => "provider_misconfigured",
        }
    }

    /// Message for the call bar. Kept in English in Rust; clients localize by `code()`.
    pub fn message(&self) -> String {
        match self {
            Preflight::Ready => String::new(),
            Preflight::AuthRequired { detail } => {
                if detail.is_empty() {
                    "Sign in to Codex with a ChatGPT account before starting a live call."
                        .to_string()
                } else {
                    format!(
                        "Sign in to Codex with a ChatGPT account before starting a live call. {detail}"
                    )
                }
            }
            Preflight::ProviderMisconfigured {
                provider,
                base_url,
            } => format!(
                "Codex backend is overridden by '{provider}' ({base_url}), which does not serve live voice endpoints. \
                 Reset model_provider to openai in ~/.codex/config.toml or configure a voice provider in CueMesh."
            ),
        }
    }
}

/// Decide whether a call can start, from `account/read` and `config/read`.
///
/// `account` is the whole result of `account/read`; `config` is the `config`
/// object of `config/read`.
pub fn evaluate(account: &Value, config: &Value) -> Preflight {
    let account_type = account
        .get("account")
        .and_then(|value| value.get("type"))
        .and_then(Value::as_str)
        .unwrap_or("none");

    if account_type != "chatgpt" {
        let detail = match account_type {
            "none" => String::new(),
            "apikey" => {
                "Currently signed in with an API Key; live voice requires a ChatGPT subscription."
                    .to_string()
            }
            other => format!("Current account type is {other}."),
        };
        return Preflight::AuthRequired { detail };
    }

    let provider = config
        .get("model_provider")
        .and_then(Value::as_str)
        .unwrap_or("openai")
        .to_string();

    // A non-official provider only breaks realtime when it also redirects the
    // OpenAI base URL; a custom provider that leaves the base URL alone is fine.
    let base_url = config
        .get("openai_base_url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    if !OFFICIAL_PROVIDERS.contains(&provider.as_str()) && !base_url.is_empty() {
        return Preflight::ProviderMisconfigured { provider, base_url };
    }

    Preflight::Ready
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn chatgpt() -> Value {
        json!({ "account": { "type": "chatgpt", "planType": "promax" } })
    }

    #[test]
    fn a_signed_in_official_setup_is_ready() {
        let config = json!({ "model_provider": "openai" });
        assert_eq!(evaluate(&chatgpt(), &config), Preflight::Ready);
    }

    #[test]
    fn missing_account_is_auth_required() {
        let account = json!({ "account": null });
        let verdict = evaluate(&account, &json!({}));
        assert_eq!(verdict.code(), "auth_required");
        assert!(verdict.message().contains("Sign in"));
    }

    #[test]
    fn api_key_login_is_rejected_with_a_specific_reason() {
        let account = json!({ "account": { "type": "apikey" } });
        let verdict = evaluate(&account, &json!({}));
        assert_eq!(verdict.code(), "auth_required");
        assert!(verdict.message().contains("API Key"));
    }

    #[test]
    fn a_gateway_taking_over_the_backend_is_reported_as_misconfigured() {
        let config = json!({
            "model_provider": "local-gateway",
            "openai_base_url": "http://127.0.0.1:8080/backend-api/codex"
        });
        let verdict = evaluate(&chatgpt(), &config);
        assert_eq!(verdict.code(), "provider_misconfigured");
        let message = verdict.message();
        assert!(message.contains("local-gateway"));
        assert!(message.contains("127.0.0.1:8080"));
    }

    #[test]
    fn a_custom_provider_without_a_base_url_override_still_works() {
        let config = json!({ "model_provider": "custom" });
        assert_eq!(evaluate(&chatgpt(), &config), Preflight::Ready);
    }

    #[test]
    fn an_official_provider_with_a_base_url_is_not_flagged() {
        let config = json!({
            "model_provider": "openai",
            "openai_base_url": "https://api.openai.com/v1"
        });
        assert_eq!(evaluate(&chatgpt(), &config), Preflight::Ready);
    }

    #[test]
    fn ready_has_no_message_to_show() {
        assert!(Preflight::Ready.message().is_empty());
    }
}
