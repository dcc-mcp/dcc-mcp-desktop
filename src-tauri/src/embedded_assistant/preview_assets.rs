//! Exact release allowlist. ZIP metadata is consulted only after verification.
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    fs::File,
    io::{Cursor, Read},
    path::Path,
};

const LEGACY_HASH: &str = "11b3018e1251218a355ab3ef6ded7e3ac9701762fc336c629fa2af58ee6892f2";
const LEGACY_LIMIT: u64 = 2 * 1024 * 1024;
const LEGACY_CSS: &str = "assets/index-DG2wwwpw.css";
const LEGACY_FILES: &[&str] = &[
    "host.js",
    "assets/host-DLWrA0wM.js",
    "assets/Markdown-DFW2187q.js",
    "assets/index-D19MB-wU.js",
    LEGACY_CSS,
];
const ASSET_LIMIT: u64 = 4 * 1024 * 1024;
const EXPANDED_LIMIT: usize = 32 * 1024 * 1024;
const PIN: &str = include_str!("preview-motion.json");
const HANDOFF: &str = include_str!("preview-handoff.json");
const STREAM: &str = include_str!("preview-stream.json");
const WORKSPACE: &str = include_str!("preview-workspace.json");
const UNIFIED: &str = include_str!("preview-unified.json");
const LINKED: &str = include_str!("preview-preferences.json");
pub(super) const CURRENT: &str = include_str!("preview-current.json");
const NPM_WORKSPACE: &str = include_str!("preview-0.1.14.json");
const PREVIOUS_WORKSPACE: &str = include_str!("preview-0.1.13.json");
const TRANSFERS: &str = include_str!("preview-0.1.11.json");
const LINKS: &str = include_str!("preview-0.1.10.json");
const RECONNECT: &str = include_str!("preview-0.1.9.json");
const WORKBENCH: &str = include_str!("preview-0.1.8.json");
const FOCUS: &str = include_str!("preview-0.1.7.json");
const PREVIOUS: &str = include_str!("preview-0.1.6.json");
const RELEASE_PINS: [&str; 15] = [
    CURRENT,
    NPM_WORKSPACE,
    PREVIOUS_WORKSPACE,
    TRANSFERS,
    LINKS,
    RECONNECT,
    WORKBENCH,
    FOCUS,
    PREVIOUS,
    LINKED,
    UNIFIED,
    WORKSPACE,
    STREAM,
    HANDOFF,
    PIN,
];
type Checked<T> = Result<T, &'static str>;

/// Link capabilities are negotiated with the exact current web package.
/// A legacy document must still receive its original closed capability shape.
pub(super) fn supports_links(sha256: &str) -> bool {
    static PINNED: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    PINNED
        .get_or_init(|| {
            let pin: serde_json::Value =
                serde_json::from_str(include_str!("../../../docs/assistant-build-pin.json"))
                    .ok()?;
            let current: MotionPin = serde_json::from_str(CURRENT).ok()?;
            (pin["version"] == "0.1.15" && pin["sha256"] == current.sha256)
                .then_some(current.sha256)
        })
        .as_deref()
        == Some(sha256)
}

#[derive(Deserialize)]
struct MotionPin {
    bytes: u64,
    sha256: String,
    entries: usize,
    css: String,
    assets: BTreeMap<String, String>,
}

#[derive(Default)]
pub(super) struct PreviewAssets {
    pub(super) css: String,
    pub(super) files: HashMap<String, Vec<u8>>,
}

/// The archive and every public file come from the same bounded read.
pub(super) struct PreviewSnapshot {
    pub(super) assets: PreviewAssets,
    pub(super) sha256: String,
    pub(super) zip: Vec<u8>,
}

pub(super) fn mime(path: &str) -> Option<&'static str> {
    match path.rsplit_once('.')?.1 {
        "js" => Some("text/javascript"),
        "css" => Some("text/css"),
        "webp" => Some("image/webp"),
        "png" => Some("image/png"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

fn exposed(path: &str) -> bool {
    path == "host.js"
        || path.strip_prefix("assets/").is_some_and(|name| {
            !name.starts_with('.')
                && !name.contains("..")
                && mime(path).is_some()
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
        })
}

fn read_limited(input: impl Read, limit: u64) -> Checked<Vec<u8>> {
    let mut bytes = Vec::new();
    input
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the preview bundle")?;
    if bytes.len() as u64 > limit {
        return Err("Preview data exceeds its size limit");
    }
    Ok(bytes)
}

impl PreviewAssets {
    #[cfg(test)]
    pub(super) fn open(path: &Path) -> Checked<Self> {
        Ok(Self::open_snapshot(path)?.assets)
    }

    pub(super) fn open_snapshot(path: &Path) -> Checked<PreviewSnapshot> {
        let file = File::open(path).map_err(|_| "Could not open the preview ZIP")?;
        let metadata = file
            .metadata()
            .map_err(|_| "Could not inspect the preview ZIP")?;
        if !metadata.is_file() {
            return Err("Expected a regular preview ZIP");
        }
        Self::verify(file, metadata.len())
    }

    fn verify(source: impl Read, len: u64) -> Checked<PreviewSnapshot> {
        let mut reviewed = None;
        for contents in RELEASE_PINS {
            let pin: MotionPin =
                serde_json::from_str(contents).map_err(|_| "Invalid preview pin")?;
            if pin.bytes == len && pin.bytes <= EXPANDED_LIMIT as u64 {
                reviewed = Some(pin);
                break;
            }
        }
        let expected = match reviewed.as_ref() {
            Some(pin) => pin.sha256.as_str(),
            None if len <= LEGACY_LIMIT => LEGACY_HASH,
            None => return Err("Unrecognized preview ZIP length"),
        };
        let bytes = read_limited(source, len)?;
        let sha256 = format!("{:x}", Sha256::digest(&bytes));
        if bytes.len() as u64 != len || sha256 != expected {
            return Err("The preview ZIP does not match the pinned SHA-256");
        }
        let mut archive =
            zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "Invalid preview ZIP")?;
        let hashed = reviewed.is_some();
        let (css, allowed) = if let Some(pin) = reviewed {
            if archive.len() != pin.entries || pin.entries > 512 || pin.assets.len() > pin.entries {
                return Err("Unexpected preview ZIP contents");
            }
            (pin.css, pin.assets)
        } else {
            (
                LEGACY_CSS.into(),
                LEGACY_FILES
                    .iter()
                    .map(|path| (path.to_string(), String::new()))
                    .collect(),
            )
        };
        if !allowed.contains_key("host.js") || !css.ends_with(".css") || !allowed.contains_key(&css)
        {
            return Err("Missing preview entry point");
        }
        let mut files = HashMap::new();
        let mut used = 0;
        for (path, hash) in allowed {
            if !exposed(&path) {
                return Err("Unrecognized preview asset");
            }
            let file = archive.by_name(&path).map_err(|_| "Missing pinned asset")?;
            let payload = read_limited(file, ASSET_LIMIT)?;
            used += payload.len();
            if used > EXPANDED_LIMIT {
                return Err("Preview assets exceed the expanded limit");
            }
            if hashed && format!("{:x}", Sha256::digest(&payload)) != hash {
                return Err("Mismatched preview asset");
            }
            files.insert(format!("/{path}"), payload);
        }
        Ok(PreviewSnapshot {
            assets: Self { css, files },
            sha256,
            zip: archive.into_inner().into_inner(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_release_pins_are_distinct_and_match_their_public_assets() {
        let mut lengths = std::collections::BTreeSet::new();
        for contents in RELEASE_PINS {
            let pin: MotionPin = serde_json::from_str(contents).unwrap();
            assert!(lengths.insert(pin.bytes));
            assert!(pin.assets.keys().all(|p| exposed(p)));
            assert!(pin.assets.contains_key(&pin.css));
            assert!(pin.assets.contains_key("host.js"));
        }
        let release: MotionPin = serde_json::from_str(CURRENT).unwrap();
        let source: serde_json::Value =
            serde_json::from_str(include_str!("../../../docs/assistant-build-pin.json")).unwrap();
        assert_eq!(source["sha256"], release.sha256);
    }

    #[test]
    fn only_the_current_reviewed_web_package_can_offer_links() {
        for contents in RELEASE_PINS {
            let pin: MotionPin = serde_json::from_str(contents).unwrap();
            assert_eq!(supports_links(&pin.sha256), contents == CURRENT);
        }
        assert!(!supports_links(LEGACY_HASH));
        assert!(!supports_links(&"0".repeat(64)));
    }

    #[test]
    fn only_the_pinned_length_can_cross_the_legacy_limit() {
        let pin: MotionPin = serde_json::from_str(PIN).unwrap();
        assert!(pin.bytes > LEGACY_LIMIT && pin.bytes < EXPANDED_LIMIT as u64);
        for len in [
            0,
            LEGACY_LIMIT,
            LEGACY_LIMIT + 1,
            pin.bytes - 1,
            pin.bytes + 1,
            u64::MAX,
        ] {
            assert!(PreviewAssets::verify(&b"invalid"[..], len).is_err());
        }
        let fake = vec![0u8; pin.bytes as usize];
        assert!(PreviewAssets::verify(&fake[..], pin.bytes).is_err());
    }

    #[test]
    fn assets_have_exact_types_and_exclude_unrelated_zip_entries() {
        let pin: MotionPin = serde_json::from_str(PIN).unwrap();
        assert!(pin.assets.contains_key(&pin.css) && pin.assets.contains_key("host.js"));
        assert_eq!(pin.assets.keys().filter(|p| p.ends_with(".css")).count(), 1);
        assert!(pin.assets.keys().all(|path| exposed(path)));
        assert!(LEGACY_FILES.iter().all(|path| exposed(path)));
        for path in [
            "index.html",
            "legal/license",
            "../host.js",
            "assets/../host.js",
            "assets/a/b.js",
            "assets/a.js.map",
            "assets/x.css?test",
            "assets/abc\".css",
        ] {
            assert!(!exposed(path), "{path}");
        }
        for (extension, expected) in [
            ("png", "image/png"),
            ("webp", "image/webp"),
            ("svg", "image/svg+xml"),
        ] {
            assert_eq!(mime(&format!("/assets/art.{extension}")), Some(expected));
        }
    }
}
