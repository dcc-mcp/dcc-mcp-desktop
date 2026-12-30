//! Validate the original spelling before Windows can normalize it. Open metadata
//! handles only after matching a picker root or the bound editor's scene.
use super::Failure;
use std::fs::{File, OpenOptions};
use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
use std::path::Path;
use windows_sys::Win32::{
    Storage::FileSystem::{
        GetDriveTypeW, GetFileInformationByHandle, GetFinalPathNameByHandleW,
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
        FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    },
    System::WindowsProgramming::{DRIVE_FIXED, DRIVE_RAMDISK, DRIVE_REMOVABLE},
};

#[derive(Clone, Debug)]
pub(super) struct LocalPath(String);

fn valid_component(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let device = stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"));
    !name.is_empty()
        && name.trim() == name
        && !name.ends_with('.')
        && !matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$" | "CLOCK$"
        )
        && !device.is_some_and(|v| {
            matches!(
                v,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
}

impl LocalPath {
    pub(super) fn parse(raw: &str) -> Result<Self, Failure> {
        let bytes = raw.as_bytes();
        if !(4..=1024).contains(&bytes.len())
            || !bytes[0].is_ascii_alphabetic()
            || bytes[1] != b':'
            || !matches!(bytes[2], b'/' | b'\\')
            || (raw.contains('/') && raw.contains('\\'))
            || raw[2..].contains([':', '<', '>', '"', '\'', '|', '?', '*'])
            || raw
                .chars()
                .any(|c| c.is_control() || c.escape_debug().next() != Some(c))
            || !raw[3..].split(['/', '\\']).all(valid_component)
        {
            return Err(Failure::InvalidRequest);
        }
        Ok(Self(raw.replace('/', "\\")))
    }

    pub(super) fn scene(raw: &str) -> Result<Self, Failure> {
        let path = Self::parse(raw)?;
        if !path.is_scene() {
            return Err(Failure::InvalidRequest);
        }
        Ok(path)
    }

    pub(super) fn is_scene(&self) -> bool {
        self.0
            .rsplit('\\')
            .next()
            .and_then(|s| s.rsplit_once('.'))
            .is_some_and(|(name, ext)| {
                !name.is_empty()
                    && (ext.eq_ignore_ascii_case("ma") || ext.eq_ignore_ascii_case("mb"))
            })
    }

    pub(super) fn text(&self) -> &str {
        &self.0
    }

    pub(super) fn matches(&self, other: &Self) -> bool {
        same_name(&self.0, &other.0)
    }

    pub(super) fn below(&self, root: &Self) -> bool {
        Path::new(&self.0)
            .ancestors()
            .skip(1)
            .any(|parent| parent.to_str().is_some_and(|dir| same_name(dir, &root.0)))
    }
}

// Compare only names, never resolve a supplied path just to decide its scope.
fn same_name(left: &str, right: &str) -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn CompareStringOrdinal(
            a: *const u16,
            n: i32,
            b: *const u16,
            m: i32,
            ignore_case: i32,
        ) -> i32;
    }
    let a: Vec<u16> = left.encode_utf16().collect();
    let b: Vec<u16> = right.encode_utf16().collect();
    // SAFETY: lengths count live UTF-16 units in bounded path strings. CSTR_EQUAL is 2.
    unsafe { CompareStringOrdinal(a.as_ptr(), a.len() as i32, b.as_ptr(), b.len() as i32, 1) == 2 }
}

#[derive(PartialEq, Eq)]
struct Identity(u32, u32, u32);

fn inspect(file: &File, directory: bool) -> Result<Identity, Failure> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the handle is borrowed from file and the output buffer lives through the call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
        || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
        || (info.nFileIndexHigh == 0 && info.nFileIndexLow == 0)
        || (!directory
            && (info.nNumberOfLinks != 1 || !file.metadata().is_ok_and(|meta| meta.is_file())))
    {
        return Err(Failure::InvalidRequest);
    }
    Ok(Identity(
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
    ))
}

fn final_name(file: &File) -> Result<LocalPath, Failure> {
    let mut buf = [0u16; 1030];
    // SAFETY: the file is open and buf holds the advertised number of UTF-16 units.
    let n = unsafe {
        GetFinalPathNameByHandleW(file.as_raw_handle(), buf.as_mut_ptr(), buf.len() as u32, 0)
    } as usize;
    let name = String::from_utf16(buf.get(..n).ok_or(Failure::InvalidRequest)?)
        .map_err(|_| Failure::InvalidRequest)?;
    LocalPath::parse(name.strip_prefix(r"\\?\").ok_or(Failure::InvalidRequest)?)
}

/// During an action every ancestor stays open without delete sharing. Never
/// traverse a junction, even one that points back into the permitted folder.
fn walk(
    path: &LocalPath,
    directory: bool,
    project: Option<&Project>,
) -> Result<Vec<File>, Failure> {
    let drive = [
        u16::from(path.0.as_bytes()[0]),
        b':' as u16,
        b'\\' as u16,
        0,
    ];
    // SAFETY: drive is a NUL-terminated drive root.
    if !matches!(
        unsafe { GetDriveTypeW(drive.as_ptr()) },
        DRIVE_FIXED | DRIVE_REMOVABLE | DRIVE_RAMDISK
    ) {
        return Err(Failure::InvalidRequest);
    }
    let target = Path::new(&path.0);
    let mut handles = Vec::new();
    let mut pending = project;
    for part in target.ancestors().collect::<Vec<_>>().into_iter().rev() {
        let leaf = part == target;
        let mut share = FILE_SHARE_READ | FILE_SHARE_WRITE;
        if leaf && directory {
            // A remembered picker choice must not prevent the user moving their project.
            share |= FILE_SHARE_DELETE;
        }
        let file = OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .share_mode(share)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(part)
            .map_err(|_| Failure::Unavailable)?;
        let id = inspect(&file, !leaf || directory)?;
        if let Some(root) = pending {
            if part
                .to_str()
                .is_some_and(|s| same_name(s, root.root.text()))
            {
                if id != inspect(&root.original, true)? {
                    return Err(Failure::Conflict);
                }
                pending = None;
            }
        }
        if leaf && !final_name(&file)?.matches(path) {
            return Err(Failure::InvalidRequest);
        }
        handles.push(file);
    }
    if pending.is_some() {
        return Err(Failure::Unauthorized);
    }
    Ok(handles)
}

pub(super) struct Project {
    root: LocalPath,
    original: File,
}

impl Project {
    pub(super) fn picked(root: LocalPath) -> Result<Self, Failure> {
        let original = walk(&root, true, None)?.pop().ok_or(Failure::Unavailable)?;
        Ok(Self { root, original })
    }

    pub(super) fn contains(&self, path: &LocalPath) -> bool {
        path.below(&self.root)
    }
}

pub(super) struct BoundFile {
    pub(super) path: LocalPath,
    handles: Vec<File>,
}

impl BoundFile {
    pub(super) fn in_project(path: LocalPath, project: &Project) -> Result<Self, Failure> {
        if !project.contains(&path) {
            return Err(Failure::Unauthorized);
        }
        let handles = walk(&path, false, Some(project))?;
        Ok(Self { path, handles })
    }

    pub(super) fn scene(requested: &LocalPath, actual: LocalPath) -> Result<Self, Failure> {
        if !requested.matches(&actual) {
            return Err(Failure::Conflict);
        }
        let handles = walk(&actual, false, None)?;
        let file = Self {
            path: actual,
            handles,
        };
        file.confirm(requested)?;
        Ok(file)
    }

    pub(super) fn confirm(&self, path: &LocalPath) -> Result<(), Failure> {
        if !self.path.matches(path) {
            return Err(Failure::Conflict);
        }
        let current = walk(path, false, None)?;
        let original = self.handles.last().ok_or(Failure::Conflict)?;
        if inspect(original, false)? != inspect(current.last().ok_or(Failure::Conflict)?, false)? {
            return Err(Failure::Conflict);
        }
        Ok(())
    }

    pub(super) async fn recheck(self, path: LocalPath) -> Result<Self, Failure> {
        tokio::task::spawn_blocking(move || {
            self.confirm(&path)?;
            Ok(self)
        })
        .await
        .map_err(|_| Failure::Unavailable)?
    }
}
