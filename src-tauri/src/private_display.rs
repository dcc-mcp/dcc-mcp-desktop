//! Read a signed DCC-CUA virtual display. This module never captures a window
//! or sends native input. The publisher owns the display and consumes requests.

use base64::{engine::general_purpose::STANDARD, Engine};
use hmac::{Hmac, Mac};
use image::{ImageFormat, ImageReader};
use serde::{
    de::{self, DeserializeOwned, IntoDeserializer},
    Deserialize, Deserializer, Serialize,
};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::File;
use std::io::{Cursor, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::ipc::{InvokeBody, Request};
use tauri::{Manager, Url, Webview};
use uuid::Uuid;

const GRANTS_ENV: &str = "DCC_BUDDY_PRIVATE_DISPLAY_GRANTS";
const SCOPE_ENV: &str = "DCC_BUDDY_PRIVATE_DISPLAY_SCOPE";
const MAX_BYTES: u64 = 1024 * 1024;
const MAX_GRANTS: usize = 16;
const GRANT_TTL_MS: u64 = 3_600_000;
const FRAME_TTL_MS: u64 = 3_500;
const CLOCK_SKEW_MS: u64 = 1_000;
const UNAVAILABLE: &str = "unavailable";
type Mac256 = Hmac<Sha256>;

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Scope {
    account: String,
    workspace: String,
    session: String,
}

impl Scope {
    fn valid(&self) -> bool {
        [&self.account, &self.workspace, &self.session]
            .iter()
            .all(|s| !s.trim().is_empty())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GrantFile {
    version: u8,
    #[serde(deserialize_with = "grant_entries")]
    grants: Vec<Grant>,
}

// A structurally invalid entry still counts towards the limit. It must not
// prevent a different, independently authenticated channel from being read.
#[derive(Deserialize)]
#[serde(untagged)]
enum GrantEntry {
    Valid(#[serde(deserialize_with = "map_only")] Box<Grant>),
    Invalid(serde::de::IgnoredAny),
}

// Serde also accepts positional arrays for structs. Only named grant and
// scope fields are part of this protocol.
fn map_only<'de, D: Deserializer<'de>, T: Deserialize<'de>>(input: D) -> Result<T, D::Error> {
    struct Named<T>(std::marker::PhantomData<T>);
    impl<'de, T: Deserialize<'de>> de::Visitor<'de> for Named<T> {
        type Value = T;
        fn expecting(&self, out: &mut std::fmt::Formatter) -> std::fmt::Result {
            out.write_str("an object")
        }
        fn visit_map<A: de::MapAccess<'de>>(self, map: A) -> Result<T, A::Error> {
            T::deserialize(de::value::MapAccessDeserializer::new(map))
        }
    }
    input.deserialize_map(Named(std::marker::PhantomData))
}

fn grant_entries<'de, D: Deserializer<'de>>(input: D) -> Result<Vec<Grant>, D::Error> {
    struct Entries;
    impl<'de> de::Visitor<'de> for Entries {
        type Value = Vec<Grant>;
        fn expecting(&self, out: &mut std::fmt::Formatter) -> std::fmt::Result {
            out.write_str("an array of at most 16 grants")
        }
        fn visit_seq<A: de::SeqAccess<'de>>(self, mut seq: A) -> Result<Vec<Grant>, A::Error> {
            let mut grants = Vec::new();
            for _ in 0..MAX_GRANTS {
                match seq.next_element()? {
                    None => return Ok(grants),
                    Some(GrantEntry::Valid(grant)) => grants.push(*grant),
                    Some(GrantEntry::Invalid(_)) => {}
                }
            }
            if seq.next_element::<de::IgnoredAny>()?.is_some() {
                return Err(de::Error::invalid_length(MAX_GRANTS + 1, &self));
            }
            Ok(grants)
        }
    }
    input.deserialize_seq(Entries)
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Grant {
    #[serde(deserialize_with = "map_only")]
    scope: Scope,
    instance: String,
    secret: String,
    expires_ms: u64,
    application: String,
    runtime: String,
    pid: u32,
    hwnd: u64,
    display: String,
    controls: bool,
}

fn decimal(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

fn valid_display_identity(display: &str) -> bool {
    display.strip_prefix(':').is_some_and(|s| {
        s.split_once('.')
            .map_or_else(|| decimal(s), |(a, b)| decimal(a) && decimal(b))
    }) || display
        .strip_prefix("windows-rdp-session:")
        .is_some_and(decimal)
}

fn lower_hex(s: &str, len: usize) -> bool {
    s.len() == len
        && s.bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

fn decode_hex(s: &str) -> Option<[u8; 32]> {
    if !lower_hex(s, 64) {
        return None;
    }
    let mut bytes = [0; 32];
    for (i, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(bytes)
}

impl Grant {
    fn binding(&self) -> [u8; 32] {
        let mut hash = Sha256::new();
        for value in [
            &self.scope.account,
            &self.scope.workspace,
            &self.scope.session,
            &self.runtime,
            &self.application,
            &self.display,
        ] {
            hash.update(value.len().to_le_bytes());
            hash.update(value);
        }
        hash.chain_update(self.pid.to_le_bytes())
            .chain_update(self.hwnd.to_le_bytes())
            .finalize()
            .into()
    }

    fn live(&self, scope: &Scope, now: u64) -> bool {
        self.scope == *scope
            && self.expires_ms > now
            && self.expires_ms - now <= GRANT_TTL_MS
            && lower_hex(&self.instance, 32)
            && lower_hex(&self.secret, 64)
            && self.pid != 0
            && self.hwnd != 0
            && self
                .application
                .starts_with(|c: char| c.is_ascii_alphanumeric())
            && self
                .application
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b" ._+-".contains(&b))
            && self.runtime.split('.').count() == 3
            && self.runtime.split('.').all(decimal)
            && valid_display_identity(&self.display)
    }

    fn mac(&self, payload: &str) -> Option<Mac256> {
        let mut mac = Mac256::new_from_slice(&decode_hex(&self.secret)?).ok()?;
        mac.update(payload.as_bytes());
        Some(mac)
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    mac: String,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Owner {
    Agent,
    Paused,
    Human,
    Closed,
}

fn owner_string<'de, D: Deserializer<'de>>(input: D) -> Result<Owner, D::Error> {
    Owner::deserialize(String::deserialize(input)?.into_deserializer())
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PublishedFrame {
    version: u8,
    provider: String,
    runtime: String,
    application: String,
    instance: String,
    pid: u32,
    hwnd: u64,
    display: String,
    seq: u64,
    epoch: u64,
    #[serde(deserialize_with = "owner_string")]
    owner: Owner,
    recording: bool,
    sent_ms: u64,
    width: u32,
    height: u32,
    stage: String,
    progress: u8,
    #[serde(deserialize_with = "Option::<String>::deserialize")]
    ack: Option<String>,
    #[serde(skip_serializing)]
    jpeg: String,
}

fn fresh(sent: u64, now: u64) -> bool {
    sent.saturating_sub(now) <= CLOCK_SKEW_MS && now.saturating_sub(sent) <= FRAME_TTL_MS
}

impl PublishedFrame {
    fn valid(&self, grant: &Grant, now: u64) -> bool {
        self.version == 1
            && self.provider == "dcc-cua"
            && self.instance == grant.instance
            && self.application == grant.application
            && self.runtime == grant.runtime
            && self.pid == grant.pid
            && self.hwnd == grant.hwnd
            && self.display == grant.display
            && fresh(self.sent_ms, now)
            && (1..=1600).contains(&self.width)
            && (1..=1200).contains(&self.height)
            && self.progress <= 100
            && self.stage.len() <= 64
            && self.stage.starts_with(|c: char| c.is_ascii_alphabetic())
            && self
                .stage
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
            && self.ack.as_deref().is_none_or(|ack| {
                !ack.contains(['/', '\\'])
                    && !ack.chars().any(char::is_control)
                    && !ack.contains(&grant.secret)
            })
            && !self.stage.contains(&grant.secret)
            && !self.application.contains(&grant.secret)
            && self.jpeg_matches()
    }

    fn jpeg_matches(&self) -> bool {
        let Ok(bytes) = STANDARD.decode(&self.jpeg) else {
            return false;
        };
        bytes.starts_with(&[0xff, 0xd8, 0xff])
            && bytes.ends_with(&[0xff, 0xd9])
            && ImageReader::with_format(Cursor::new(bytes), ImageFormat::Jpeg)
                .into_dimensions()
                .is_ok_and(|size| size == (self.width, self.height))
    }
}

#[derive(Serialize)]
pub(super) struct DisplayInfo {
    #[serde(flatten)]
    frame: PublishedFrame,
    controls: bool,
}

#[derive(Serialize)]
pub(super) struct DisplayFrame {
    #[serde(flatten)]
    info: DisplayInfo,
    jpeg: Option<String>,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Action {
    Pause,
    Take,
    Resume,
    Front,
    Side,
    Perspective,
}

impl Action {
    fn allowed(self, info: &DisplayInfo, epoch: u64) -> bool {
        let frame = &info.frame;
        info.controls
            && frame.recording
            && frame.epoch == epoch
            && match self {
                Self::Pause => frame.owner == Owner::Agent,
                Self::Take => frame.owner == Owner::Paused,
                Self::Resume => matches!(frame.owner, Owner::Paused | Owner::Human),
                Self::Front | Self::Side | Self::Perspective => {
                    frame.owner == Owner::Human && frame.stage == "verified"
                }
            }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Control<'a> {
    version: u8,
    instance: &'a str,
    id: &'a str,
    epoch: u64,
    action: Action,
    sent_ms: u64,
}

impl Control<'_> {
    fn stage(&self, grant: &Grant, folder: &Path) -> Option<tempfile::NamedTempFile> {
        let payload = serde_json::to_string(self).ok()?;
        let mac = format!("{:x}", grant.mac(&payload)?.finalize().into_bytes());
        let mut temp = tempfile::NamedTempFile::new_in(folder).ok()?;
        serde_json::to_writer(&mut temp, &Envelope { payload, mac }).ok()?;
        temp.flush().ok()?;
        temp.as_file().sync_all().ok()?;
        Some(temp)
    }
}

fn now_ms() -> Option<u64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis()
        .try_into()
        .ok()
}

fn object<T: DeserializeOwned>(bytes: &[u8]) -> Option<T> {
    if bytes.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{') {
        return None;
    }
    serde_json::from_slice(bytes).ok()
}

fn read_json<T: DeserializeOwned>(path: &Path) -> Option<T> {
    let file = local::open(path, false)?;
    let len = file.metadata().ok()?.len();
    if !(1..=MAX_BYTES).contains(&len) {
        return None;
    }
    let mut bytes = Vec::with_capacity(len as usize);
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 != len {
        return None;
    }
    object(&bytes)
}

#[cfg(windows)]
mod local {
    use super::*;
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use std::path::Prefix;
    use windows_sys::Win32::Storage::FileSystem::{
        GetDriveTypeW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE,
        FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TRAVERSE,
    };
    use windows_sys::Win32::System::WindowsProgramming::{
        DRIVE_FIXED, DRIVE_RAMDISK, DRIVE_REMOVABLE,
    };

    pub(super) fn local_root(path: &Path) -> bool {
        let Some(Component::Prefix(prefix)) = path.components().next() else {
            return false;
        };
        let Prefix::Disk(letter) = prefix.kind() else {
            return false;
        };
        let root = [u16::from(letter), b':' as u16, b'\\' as u16, 0];
        // SAFETY: root is a live, NUL-terminated drive root. Mapped shares are excluded.
        matches!(
            unsafe { GetDriveTypeW(root.as_ptr()) },
            DRIVE_FIXED | DRIVE_REMOVABLE | DRIVE_RAMDISK
        )
    }

    pub(super) fn open(path: &Path, directory: bool) -> Option<File> {
        // Deny renaming pinned directories. Atomic publication inside the
        // channel needs write sharing on the directory itself on Windows.
        let (access, share) = if directory {
            (
                FILE_TRAVERSE | FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
            )
        } else {
            (FILE_GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE)
        };
        let file = File::options()
            .access_mode(access)
            .share_mode(share)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .ok()?;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: file and info are live for this synchronous call.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
            || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
            || (!directory && (info.nNumberOfLinks != 1 || !file.metadata().ok()?.is_file()))
        {
            return None;
        }
        Some(file)
    }
}

#[cfg(unix)]
mod local {
    use super::*;
    use std::os::unix::fs::MetadataExt;

    pub(super) fn local_root(path: &Path) -> bool {
        !path.as_os_str().as_encoded_bytes().starts_with(b"//")
    }

    pub(super) fn open(path: &Path, directory: bool) -> Option<File> {
        let before = std::fs::symlink_metadata(path).ok()?;
        if before.is_dir() != directory
            || (!directory && (!before.is_file() || before.nlink() != 1))
        {
            return None;
        }
        let file = File::open(path).ok()?;
        let after = file.metadata().ok()?;
        (before.dev() == after.dev() && before.ino() == after.ino()).then_some(file)
    }
}

struct Directory {
    path: PathBuf,
    _pins: Vec<File>,
}

impl Directory {
    fn from_grants(path: &Path) -> Option<Self> {
        let raw = path.to_str()?;
        if !path.is_absolute()
            || path.file_name()?.to_str()? != "grants.json"
            || raw.rsplit(['/', '\\']).next() != Some("grants.json")
            || raw.split(['/', '\\']).any(|s| s == "." || s == "..")
            || !local::local_root(path)
        {
            return None;
        }
        let parent = path.parent()?;
        for part in parent.components() {
            if let Component::Normal(name) = part {
                let name = name.to_str()?;
                if name.contains([':', '\\']) || name.ends_with(['.', ' ']) {
                    return None;
                }
            }
        }
        let mut pins = Vec::new();
        for folder in parent.ancestors().collect::<Vec<_>>().into_iter().rev() {
            pins.push(local::open(folder, true)?);
        }
        Some(Self {
            path: parent.to_owned(),
            _pins: pins,
        })
    }

    fn grants(&self, scope: &Scope) -> Option<Vec<Grant>> {
        if !scope.valid() {
            return None;
        }
        let file: GrantFile = read_json(&self.path.join("grants.json"))?;
        if file.version != 1 {
            return None;
        }
        let now = now_ms()?;
        let entries = file.grants;
        // A single instance must never resolve to multiple scopes or keys.
        let mut counts = HashMap::new();
        for grant in &entries {
            *counts.entry(grant.instance.clone()).or_insert(0) += 1;
        }
        Some(
            entries
                .into_iter()
                .filter(|grant| counts[&grant.instance] == 1 && grant.live(scope, now))
                .collect(),
        )
    }

    fn authorized(&self, scope: &Scope, instance: &str) -> Option<Grant> {
        self.grants(scope)?
            .into_iter()
            .find(|grant| grant.instance == instance)
    }

    fn channel(&self, grant: &Grant) -> Option<(PathBuf, File)> {
        let folder = self.path.join(&grant.instance);
        let pin = local::open(&folder, true)?;
        Some((folder, pin))
    }
}

struct Seen {
    binding: [u8; 32],
    seq: u64,
    epoch: u64,
    sent_ms: u64,
    mac: [u8; 32],
    closed: bool,
    expires_ms: u64,
}

struct Monitor {
    grants_path: Option<PathBuf>,
    seen: HashMap<[u8; 32], Seen>,
}

impl Monitor {
    fn new(grants_path: Option<PathBuf>) -> Self {
        Self {
            grants_path,
            seen: HashMap::new(),
        }
    }

    fn directory(&mut self) -> Option<Directory> {
        let now = now_ms()?;
        self.seen.retain(|_, last| last.expires_ms > now);
        Directory::from_grants(self.grants_path.as_deref()?)
    }

    fn read(&mut self, grant: &Grant, folder: &Path, after: Option<u64>) -> Option<DisplayFrame> {
        let envelope: Envelope = read_json(&folder.join("display.json"))?;
        let mac = decode_hex(&envelope.mac)?;
        grant.mac(&envelope.payload)?.verify_slice(&mac).ok()?;
        let mut frame: PublishedFrame = object(envelope.payload.as_bytes())?;
        let now = now_ms()?;
        if now >= grant.expires_ms || !frame.valid(grant, now) {
            return None;
        }

        // Only a new launch key may reset a stream. Keep no JPEG, scope,
        // filesystem path or signing key in the replay history.
        let stream: [u8; 32] = Sha256::new()
            .chain_update(&grant.instance)
            .chain_update(&grant.secret)
            .finalize()
            .into();
        let binding = grant.binding();
        if self.seen.get(&stream).is_some_and(|last| {
            last.binding != binding
                || last.closed
                || frame.seq < last.seq
                || frame.epoch < last.epoch
                || frame.sent_ms < last.sent_ms
                || (frame.seq == last.seq && mac != last.mac)
        }) {
            return None;
        }
        let closed = frame.owner == Owner::Closed;
        self.seen.insert(
            stream,
            Seen {
                binding,
                seq: frame.seq,
                epoch: frame.epoch,
                sent_ms: frame.sent_ms,
                mac,
                closed,
                expires_ms: grant.expires_ms,
            },
        );
        if closed {
            return None;
        }
        let bytes = std::mem::take(&mut frame.jpeg);
        let jpeg = after
            .is_some_and(|cursor| cursor != frame.seq)
            .then_some(bytes);
        Some(DisplayFrame {
            info: DisplayInfo {
                frame,
                controls: grant.controls,
            },
            jpeg,
        })
    }

    fn list(&mut self, scope: &Scope) -> Option<Vec<DisplayInfo>> {
        let directory = self.directory()?;
        let grants = directory.grants(scope)?;
        let mut visible = Vec::new();
        for grant in grants {
            let Some((folder, _pin)) = directory.channel(&grant) else {
                continue;
            };
            if let Some(frame) = self.read(&grant, &folder, None) {
                visible.push((grant, frame.info));
            }
        }
        // Directory enumeration may span multiple publisher updates. Check
        // revocation and freshness again before returning any metadata.
        let current = directory.grants(scope)?;
        let now = now_ms()?;
        Some(
            visible
                .into_iter()
                .filter_map(|(grant, info)| {
                    (current.contains(&grant) && fresh(info.frame.sent_ms, now)).then_some(info)
                })
                .collect(),
        )
    }

    fn scopes_for(&mut self, expected: &Scope) -> Option<Vec<Scope>> {
        if !expected.valid() {
            return None;
        }
        let directory = self.directory()?;
        let grants = directory.grants(expected)?;
        let mut visible = Vec::new();
        for grant in grants {
            let Some((folder, _pin)) = directory.channel(&grant) else {
                continue;
            };
            if let Some(frame) = self.read(&grant, &folder, None) {
                visible.push((grant, frame.info));
            }
        }
        // Recheck revocation and freshness after reading frames.
        let current = directory.grants(expected)?;
        let now = now_ms()?;
        let live = visible
            .into_iter()
            .any(|(grant, info)| current.contains(&grant) && fresh(info.frame.sent_ms, now));
        Some(if live {
            vec![expected.clone()]
        } else {
            Vec::new()
        })
    }

    fn scopes(&mut self) -> Option<Vec<Scope>> {
        let expected: Scope = serde_json::from_str(&std::env::var(SCOPE_ENV).ok()?).ok()?;
        self.scopes_for(&expected)
    }

    fn frame(&mut self, scope: &Scope, instance: &str, after: u64) -> Option<DisplayFrame> {
        let directory = self.directory()?;
        let grant = directory.authorized(scope, instance)?;
        let (folder, _pin) = directory.channel(&grant)?;
        let frame = self.read(&grant, &folder, Some(after))?;
        (directory.authorized(scope, instance)? == grant
            && fresh(frame.info.frame.sent_ms, now_ms()?))
        .then_some(frame)
    }

    fn control(
        &mut self,
        scope: &Scope,
        instance: &str,
        epoch: u64,
        action: Action,
    ) -> Option<String> {
        let directory = self.directory()?;
        let grant = directory.authorized(scope, instance)?;
        let (folder, _pin) = directory.channel(&grant)?;
        let frame = self.read(&grant, &folder, None)?;
        if !action.allowed(&frame.info, epoch) {
            return None;
        }
        let id = Uuid::new_v4().simple().to_string();
        let request = Control {
            version: 1,
            instance,
            id: &id,
            epoch,
            action,
            sent_ms: now_ms()?,
        };
        let temp = request.stage(&grant, &folder)?;
        self.publish(&directory, &grant, &request, temp)?;
        Some(id)
    }

    fn publish(
        &mut self,
        directory: &Directory,
        grant: &Grant,
        request: &Control<'_>,
        temp: tempfile::NamedTempFile,
    ) -> Option<()> {
        // No check-then-overwrite race. Only the publisher removes control.json.
        // Recheck both authorities after the potentially slow disk flush.
        let folder = directory.path.join(&grant.instance);
        let latest = self.read(grant, &folder, None)?;
        if !request.action.allowed(&latest.info, request.epoch)
            || directory.authorized(&grant.scope, request.instance)? != *grant
            || !fresh(request.sent_ms, now_ms()?)
            || !fresh(latest.info.frame.sent_ms, now_ms()?)
        {
            return None;
        }
        temp.persist_noclobber(folder.join("control.json")).ok()?;
        Some(())
    }
}

fn local_main(label: &str, window: &str, url: &Url, dev: Option<&Url>) -> bool {
    if label != "main" || window != "main" || !url.username().is_empty() || url.password().is_some()
    {
        return false;
    }
    match (url.scheme(), url.host_str(), url.port()) {
        ("tauri", Some("localhost"), None) | ("http" | "https", Some("tauri.localhost"), None) => {
            true
        }
        ("http" | "https", Some("127.0.0.1" | "localhost" | "[::1]"), _) => {
            dev.is_some_and(|configured| configured.origin() == url.origin())
        }
        _ => false,
    }
}

// Tauri ignores surplus named arguments by default. Reject them here so the
// private display cannot become a transport for coordinates, paths or events.
fn exact_arguments(body: &InvokeBody, keys: &[&str]) -> bool {
    let InvokeBody::Json(serde_json::Value::Object(fields)) = body else {
        return false;
    };
    fields.len() == keys.len()
        && keys.iter().all(|key| fields.contains_key(*key))
        && fields
            .get("scope")
            .is_some_and(serde_json::Value::is_object)
        && fields
            .get("action")
            .is_none_or(serde_json::Value::is_string)
}

static MONITOR: LazyLock<Mutex<Monitor>> = LazyLock::new(|| {
    Mutex::new(Monitor::new(
        std::env::var_os(GRANTS_ENV).map(PathBuf::from),
    ))
});

async fn invoke<T: Send + 'static>(
    webview: Webview,
    request: Request<'_>,
    keys: &[&str],
    operation: impl FnOnce(&mut Monitor) -> Option<T> + Send + 'static,
) -> Result<T, &'static str> {
    let dev = if tauri::is_dev() {
        webview.app_handle().config().build.dev_url.as_ref()
    } else {
        None
    };
    if !exact_arguments(request.body(), keys)
        || !local_main(
            webview.label(),
            webview.window().label(),
            &webview.url().map_err(|_| UNAVAILABLE)?,
            dev,
        )
    {
        return Err(UNAVAILABLE);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut monitor = MONITOR.lock().ok()?;
        operation(&mut monitor)
    })
    .await
    .ok()
    .flatten()
    .ok_or(UNAVAILABLE)
}

#[tauri::command]
pub(super) async fn private_display_scopes(
    webview: Webview,
    request: Request<'_>,
) -> Result<Vec<Scope>, &'static str> {
    let dev = if tauri::is_dev() {
        webview.app_handle().config().build.dev_url.as_ref()
    } else {
        None
    };
    let empty = matches!(request.body(), InvokeBody::Json(serde_json::Value::Object(fields)) if fields.is_empty());
    if !empty
        || !local_main(
            webview.label(),
            webview.window().label(),
            &webview.url().map_err(|_| UNAVAILABLE)?,
            dev,
        )
    {
        return Err(UNAVAILABLE);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut monitor = MONITOR.lock().ok()?;
        monitor.scopes()
    })
    .await
    .ok()
    .flatten()
    .ok_or(UNAVAILABLE)
}

fn showcase_enabled(has_grants: bool, has_scope: bool) -> bool {
    has_grants && has_scope
}

#[tauri::command]
pub(super) fn private_display_showcase() -> bool {
    showcase_enabled(
        std::env::var_os(GRANTS_ENV).is_some(),
        std::env::var_os(SCOPE_ENV).is_some(),
    )
}

#[tauri::command]
pub(super) async fn private_display_list(
    webview: Webview,
    request: Request<'_>,
    scope: Scope,
) -> Result<Vec<DisplayInfo>, &'static str> {
    invoke(webview, request, &["scope"], move |monitor| {
        Some(monitor.list(&scope).unwrap_or_default())
    })
    .await
}

#[tauri::command]
pub(super) async fn private_display_frame(
    webview: Webview,
    request: Request<'_>,
    scope: Scope,
    instance: String,
    after: u64,
) -> Result<DisplayFrame, &'static str> {
    invoke(
        webview,
        request,
        &["scope", "instance", "after"],
        move |monitor| monitor.frame(&scope, &instance, after),
    )
    .await
}

#[tauri::command]
pub(super) async fn private_display_control(
    webview: Webview,
    request: Request<'_>,
    scope: Scope,
    instance: String,
    epoch: u64,
    action: Action,
) -> Result<String, &'static str> {
    invoke(
        webview,
        request,
        &["scope", "instance", "epoch", "action"],
        move |monitor| monitor.control(&scope, &instance, epoch, action),
    )
    .await
}

#[cfg(test)]
#[path = "private_display_tests.rs"]
mod tests;
