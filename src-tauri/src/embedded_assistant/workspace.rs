//! A workspace is an explicit capability of a single grant and conversation.
//! Only the native picker can supply a path. Portable sessions see the label and opaque ID.
use super::{Failure, Scope};
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions};
use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
use std::path::{Component, Path, PathBuf, Prefix};
use std::sync::Arc;
use uuid::Uuid;
use windows_sys::Win32::Storage::FileSystem::{
    GetDriveTypeW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
};

use windows_sys::Win32::System::WindowsProgramming::{DRIVE_FIXED, DRIVE_RAMDISK, DRIVE_REMOVABLE};

const ENTRY_LIMIT: usize = 48;
const SCAN_LIMIT: usize = 256;
static CHOOSER: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Choose {
    pub session_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Clear {
    pub session_id: String,
    pub workspace_id: Uuid,
}

pub(super) struct Workspace {
    pub(super) id: Uuid,
    label: String,
    root: PathBuf,
    // Keep an identity alive even if the folder is replaced under its old name.
    original: File,
}

fn directory_id(file: &File) -> Result<(u32, u32, u32), Failure> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the borrowed directory handle and the output buffer are live for this call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
        || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY == 0
        || (info.nFileIndexHigh == 0 && info.nFileIndexLow == 0)
    {
        return Err(Failure::ConversationUnavailable);
    }
    Ok((
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
    ))
}

fn is_local_drive(root: &Path) -> bool {
    let Some(Component::Prefix(prefix)) = root.components().next() else {
        return false;
    };
    let (Prefix::Disk(drive) | Prefix::VerbatimDisk(drive)) = prefix.kind() else {
        return false;
    };
    // A DOS drive letter can also point at a mapped network share.
    let drive_root = [u16::from(drive), b':' as u16, b'\\' as u16, 0];
    // SAFETY: drive_root is a live NUL-terminated UTF-16 root path.
    matches!(
        unsafe { GetDriveTypeW(drive_root.as_ptr()) },
        DRIVE_FIXED | DRIVE_REMOVABLE | DRIVE_RAMDISK
    )
}

fn open_root(root: &Path) -> Result<File, Failure> {
    if !root.is_absolute()
        || root.parent().is_none()
        || !is_local_drive(root)
        || root
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
    {
        return Err(Failure::InvalidRequest);
    }
    let mut checked = PathBuf::new();
    for part in root.components() {
        checked.push(part);
        if let Component::Normal(name) = part {
            if name.to_string_lossy().contains(':') {
                return Err(Failure::InvalidRequest);
            }
            let meta =
                fs::symlink_metadata(&checked).map_err(|_| Failure::ConversationUnavailable)?;
            use std::os::windows::fs::MetadataExt;
            if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Err(Failure::InvalidRequest);
            }
        }
    }
    OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(root)
        .map_err(|_| Failure::ConversationUnavailable)
}

fn clean_label(value: &str) -> bool {
    !value.is_empty()
        && value.trim() == value
        && value.encode_utf16().count() <= 96
        && !value.starts_with('.')
        && !value.contains(['/', '\\', ':'])
        && !value.chars().any(char::is_control)
}

// Check the unnormalized text too: Path::components can discard interior ".".
fn workbench_path(path: &str) -> bool {
    let bytes = path.as_bytes();
    if bytes.len() < 4
        || !bytes[0].is_ascii_alphabetic()
        || bytes[1] != b':'
        || !matches!(bytes[2], b'\\' | b'/')
        || path.encode_utf16().count() > 4096
        || path.chars().any(char::is_control)
        || path[2..].contains([':', '<', '>', '"', '|', '?', '*'])
    {
        return false;
    }
    path[3..].split(['\\', '/']).all(|component| {
        let stem = component
            .split('.')
            .next()
            .unwrap_or_default()
            .trim_end()
            .to_ascii_uppercase();
        let device = stem
            .strip_prefix("COM")
            .or_else(|| stem.strip_prefix("LPT"));
        !component.is_empty()
            && !component.ends_with(['.', ' '])
            && !matches!(
                stem.as_str(),
                "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
            )
            && !device.is_some_and(|suffix| {
                matches!(
                    suffix,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
    })
}

fn public_entry(name: &str, folder: bool) -> bool {
    if !clean_label(name) {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    if [
        "secret",
        "credential",
        "password",
        "token",
        "private",
        "keyfile",
        "cookie",
    ]
    .iter()
    .any(|part| lower.contains(part))
    {
        return false;
    }
    if folder {
        return matches!(
            lower.as_str(),
            "src"
                | "scripts"
                | "tools"
                | "plugins"
                | "plug-ins"
                | "tests"
                | "test"
                | "config"
                | "docs"
                | "source"
                | "content"
                | "assets"
                | "python"
                | "packages"
                | "crates"
                | "modules"
                | "shaders"
                | "resources"
                | "include"
                | "lib"
        );
    }
    matches!(
        lower.as_str(),
        "package.json"
            | "pyproject.toml"
            | "cargo.toml"
            | "justfile"
            | "makefile"
            | "cmakelists.txt"
            | "readme.md"
            | "requirements.txt"
            | "setup.cfg"
            | "vx.toml"
    ) || matches!(
        lower.rsplit_once('.').map(|(_, ext)| ext),
        Some(
            "py" | "mel"
                | "ms"
                | "mcr"
                | "vfl"
                | "vex"
                | "rs"
                | "cpp"
                | "h"
                | "hpp"
                | "js"
                | "ts"
                | "tsx"
                | "uplugin"
                | "uproject"
        )
    )
}

impl Workspace {
    pub(super) fn open(root: PathBuf) -> Result<Self, Failure> {
        let label = root
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| clean_label(s))
            .ok_or(Failure::InvalidRequest)?
            .to_owned();
        let original = open_root(&root)?;
        directory_id(&original)?;
        Ok(Self {
            id: Uuid::new_v4(),
            root,
            original,
            label,
        })
    }

    pub(super) async fn choose(scope: &Scope) -> Result<Option<Arc<Self>>, Failure> {
        let _guard = CHOOSER.try_lock().map_err(|_| Failure::Conflict)?;
        scope.authorize()?;
        let choice = crate::project_folder::pick_project_folder()
            .await
            .map_err(|_| Failure::Unavailable)?;
        scope.authorize()?;
        let Some(path) = choice else { return Ok(None) };
        let root = tokio::task::spawn_blocking(move || Self::open(PathBuf::from(path)))
            .await
            .map_err(|_| Failure::Unavailable)??;
        Ok(Some(Arc::new(root)))
    }

    /// The workbench gets only the result of this picker invocation. It cannot
    /// extract the path of a previously stored conversation workspace.
    pub(super) async fn choose_for_workbench(scope: &Scope) -> Result<Option<String>, Failure> {
        let Some(choice) = Self::choose(scope).await? else {
            return Ok(None);
        };
        let directory = tokio::task::spawn_blocking(move || {
            let path = choice
                .root
                .to_str()
                .filter(|s| workbench_path(s))
                .ok_or(Failure::InvalidRequest)?;
            choice.verify()?;
            Ok::<_, Failure>(path.to_owned())
        })
        .await
        .map_err(|_| Failure::Unavailable)??;
        scope.authorize()?;
        Ok(Some(directory))
    }

    pub(super) fn public(&self) -> Value {
        json!({"id":self.id,"label":self.label})
    }

    fn verify(&self) -> Result<(), Failure> {
        if directory_id(&self.original)? != directory_id(&open_root(&self.root)?)? {
            return Err(Failure::ConversationUnavailable);
        }
        Ok(())
    }

    fn index(&self) -> Result<Value, Failure> {
        use std::os::windows::fs::MetadataExt;
        self.verify()?;
        let mut entries = Vec::new();
        let mut truncated = false;
        let items = fs::read_dir(&self.root).map_err(|_| Failure::ConversationUnavailable)?;
        // Names of supported entry points only. No recursion, file reads or Git execution.
        for (i, row) in items.enumerate() {
            if i >= SCAN_LIMIT || entries.len() == ENTRY_LIMIT {
                truncated = true;
                break;
            }
            let Ok(item) = row else {
                truncated = true;
                continue;
            };
            let Ok(name) = item.file_name().into_string() else {
                continue;
            };
            let Ok(info) = item.metadata() else {
                truncated = true;
                continue;
            };
            if info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
                || !public_entry(&name, info.is_dir())
            {
                continue;
            }
            if info.is_file() || info.is_dir() {
                entries.push((name, info.is_dir()));
            }
        }
        self.verify()?;
        entries.sort_unstable();
        let entries: Vec<_> = entries
            .into_iter()
            .map(|(name, dir)| json!({"name":name,"kind":if dir{"folder"}else{"file"}}))
            .collect();
        Ok(
            json!({"label":self.label,"scope":"entryNamesOnly","entries":entries,"truncated":truncated}),
        )
    }

    pub(super) async fn context(self: Arc<Self>) -> Result<Value, Failure> {
        tokio::task::spawn_blocking(move || self.index())
            .await
            .map_err(|_| Failure::Unavailable)?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workbench_accepts_only_plain_local_drive_syntax() {
        for path in [r"C:\Test Project", "D:/项目/scripts"] {
            assert!(workbench_path(path));
        }
        for path in [
            r"\\server\share\project",
            r"\\?\C:\project",
            r"\\.\C:\project",
            "file:///C:/project",
            r"C:relative",
            "relative",
            r"\rooted",
            "C:/",
            "C:/folder/..",
            "C:/./folder",
            "C:/one/../two",
            "C:/one//two",
            "D:/name:stream",
            "E:/bad\nname/child",
            "C:/PRN.txt",
            "C:/COM1",
            "C:/LPT²",
            "C:/AUX /child",
            "C:/name./child",
        ] {
            assert!(!workbench_path(path), "{path:?}");
        }
        assert!(!workbench_path(&format!("C:/{}", "x".repeat(4094))));
    }

    #[test]
    fn picker_payload_has_no_path_or_permission_fields() {
        for q in [
            json!({"sessionId":"s","path":"C:/tmp"}),
            json!({"sessionId":"s","write":true}),
        ] {
            assert!(serde_json::from_value::<Choose>(q).is_err());
        }
        assert!(serde_json::from_value::<Clear>(
            json!({"sessionId":"s","workspaceId":"not-an-id"})
        )
        .is_err());
        assert!(!clean_label("../project"));
        assert!(!clean_label("x\nname"));
        assert!(open_root(Path::new("relative")).is_err());
        assert!(open_root(Path::new(r"\\server\share\project")).is_err());
    }

    #[test]
    fn workspace_exposes_bounded_names_and_rejects_a_replaced_directory() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("ExampleProject");
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join("scripts")).unwrap();
        for file in [
            "tool.py",
            "README.md",
            ".env",
            "secret.py",
            "credentials.json",
            "scene.ma",
        ] {
            fs::write(root.join(file), b"do-not-read").unwrap();
        }
        let project = Workspace::open(root.clone()).unwrap();
        let published = project.public().to_string();
        assert!(!published.contains("scripts") && !published.contains("tool.py"));
        let index = project.index().unwrap().to_string();
        assert!(
            index.contains("scripts") && index.contains("tool.py") && index.contains("README.md")
        );
        for forbidden in [
            ".env",
            "secret.py",
            "credentials",
            "scene.ma",
            "do-not-read",
            tmp.path().to_str().unwrap(),
        ] {
            assert!(!index.contains(forbidden));
        }
        for i in 0..75 {
            fs::write(root.join(format!("test{i}.py")), b"x").unwrap();
        }
        let page = project.index().unwrap();
        assert_eq!(page["truncated"], true);
        assert_eq!(page["entries"].as_array().unwrap().len(), ENTRY_LIMIT);
        fs::rename(&root, tmp.path().join("old")).unwrap();
        fs::create_dir(&root).unwrap();
        assert!(project.index().is_err());
    }
}
