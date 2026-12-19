//! Desktop owns the display defaults. The native snapshot is read-only and
//! never serializes the workbench store, credentials or a project directory.
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

const NAME: &str = "assistant-preferences-v1.json";
const MAX_BYTES: u64 = 2048;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Preferences {
    version: u8,
    theme: Theme,
    chat_font: ChatFont,
    reasoning_display_mode: Activity,
    #[serde(skip_serializing_if = "Option::is_none")]
    dictation_locale: Option<SpeechLocale>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Theme {
    Light,
    Dark,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
enum ChatFont {
    CodexSans,
    AntigravitySans,
    CrispMedium,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Activity {
    Hidden,
    Minimal,
    StepsOnly,
    Expanded,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
enum SpeechLocale {
    #[serde(rename = "zh-CN")]
    Chinese,
    #[serde(rename = "en-US")]
    English,
}

fn read(dir: &Path) -> Option<Preferences> {
    let path = dir.join(NAME);
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return None;
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    File::open(path)
        .ok()?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_BYTES {
        return None;
    }
    let prefs: Preferences = serde_json::from_slice(&bytes).ok()?;
    (prefs.version == 1).then_some(prefs)
}

fn save(dir: &Path, value: Value) -> io::Result<()> {
    let prefs: Preferences = serde_json::from_value(value)?;
    if prefs.version != 1 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Unsupported display preferences",
        ));
    }
    if read(dir).as_ref() == Some(&prefs) {
        return Ok(());
    }
    fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut tmp, &prefs)?;
    tmp.flush()?;
    tmp.persist(dir.join(NAME)).map_err(|error| error.error)?;
    Ok(())
}

/// Called only from the main Desktop WebView. Standalone brokers read the
/// same small projection on the next full snapshot, never on token delivery.
pub async fn publish(value: Value) -> Result<(), String> {
    tokio::task::spawn_blocking(move || save(&crate::resolve_cuemesh_home().join("data"), value))
        .await
        .map_err(|_| "Display preference worker unavailable".to_string())?
        .map_err(|_| "Unable to persist Assistant display preferences".to_string())
}

pub(super) async fn for_profile(database: Option<&Path>) -> Option<Value> {
    let dir = database?.parent()?.to_owned();
    let prefs = tokio::task::spawn_blocking(move || read(&dir))
        .await
        .ok()??;
    serde_json::to_value(prefs).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn settings() -> Value {
        json!({
            "version":1, "chatFont":"codex-sans", "theme":"dark",
            "reasoningDisplayMode":"steps_only", "dictationLocale":"zh-CN"
        })
    }

    #[tokio::test]
    async fn independent_brokers_see_the_latest_settings_only_in_their_profile() {
        let root = tempfile::tempdir().unwrap();
        let db = root.path().join("data/cuemesh.db");
        let other = root.path().join("other/cuemesh.db");
        assert!(for_profile(Some(&db)).await.is_none());
        save(db.parent().unwrap(), settings()).unwrap();
        assert_eq!(for_profile(Some(&db)).await, Some(settings()));
        let mut changed = settings();
        changed["theme"] = json!("light");
        changed["chatFont"] = json!("crisp-medium");
        changed["reasoningDisplayMode"] = json!("hidden");
        changed.as_object_mut().unwrap().remove("dictationLocale");
        save(db.parent().unwrap(), changed.clone()).unwrap();
        assert_eq!(for_profile(Some(&db)).await, Some(changed));
        assert!(for_profile(Some(&other)).await.is_none());
        assert!(for_profile(None).await.is_none());
        assert!(!db.exists());
    }

    #[test]
    fn malformed_or_privileged_fields_cannot_enter_a_snapshot() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join(NAME);
        for (key, value) in [
            ("version", json!(2)),
            ("theme", json!("system")),
            ("chatFont", json!("url(external)")),
            ("reasoningDisplayMode", json!("private")),
            ("dictationLocale", json!("unsupported")),
            ("openAiApiKey", json!("redacted")),
            ("workspace", json!("external")),
            ("permissionMode", json!("auto")),
        ] {
            let mut prefs = settings();
            prefs[key] = value;
            assert!(save(root.path(), prefs.clone()).is_err());
            fs::write(&file, serde_json::to_vec(&prefs).unwrap()).unwrap();
            assert!(read(root.path()).is_none());
        }
        fs::write(&file, vec![b' '; MAX_BYTES as usize + 1]).unwrap();
        assert!(read(root.path()).is_none());
        save(root.path(), settings()).unwrap();
        assert!(read(root.path()).is_some());
    }
}
