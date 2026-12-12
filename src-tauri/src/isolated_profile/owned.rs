//! Keep the original root alive. Deletion never looks up an object by name
//! after it has been checked, including files several levels below the root.

use std::ffi::OsStr;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::path::{Component, Path, PathBuf, Prefix};
use std::time::Instant;
use uuid::Uuid;
use windows_sys::Win32::Storage::FileSystem::{
    FileDispositionInfo, GetFileInformationByHandle, SetFileInformationByHandle,
    BY_HANDLE_FILE_INFORMATION, DELETE, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
    FILE_DISPOSITION_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_GENERIC_READ, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_TRAVERSE,
};

const PREFIX: &str = "dcc-buddy-webview2-";
const MARKER: &str = ".dcc-buddy-profile-owner";
const OPEN_FLAGS: u32 = FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT;
const MAX_DEPTH: usize = 64;
const MAX_ENTRIES: usize = 16_384;

pub(super) struct Directory {
    path: PathBuf,
    owner: File,
    name: Uuid,
    nonce: Uuid,
}

fn inspect(file: &File) -> io::Result<BY_HANDLE_FILE_INFORMATION> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file stays live for the call and info has the required layout.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::Error::other(
            "unexpected WebView2 profile reparse point",
        ));
    }
    if info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY == 0 && info.nNumberOfLinks != 1 {
        return Err(io::Error::other("unexpected WebView2 profile hard link"));
    }
    Ok(info)
}

fn directory_id(file: &File) -> io::Result<(u32, u32, u32)> {
    let info = inspect(file)?;
    if info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY == 0
        || (info.nFileIndexHigh == 0 && info.nFileIndexLow == 0)
    {
        return Err(io::Error::other("unverified WebView2 directory"));
    }
    Ok((
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
    ))
}

fn pin(path: &Path, access: u32, share: u32) -> io::Result<File> {
    OpenOptions::new()
        .access_mode(access | FILE_READ_ATTRIBUTES)
        .custom_flags(OPEN_FLAGS)
        .share_mode(share)
        .open(path)
}

// Reject names that Win32 can normalize to another entry or an alternate
// data stream. Use the original OS representation, including non-UTF-8 names.
fn plain_name(name: &OsStr) -> bool {
    let bytes = name.as_encoded_bytes();
    Path::new(name).file_name() == Some(name)
        && !matches!(bytes.last(), Some(b'.' | b' '))
        && !bytes.contains(&b':')
}

// Keep the directory chain stable while descending. Checking only the last
// component with OPEN_REPARSE_POINT would still follow a parent junction.
fn pin_parent(parent: &Path) -> io::Result<Vec<File>> {
    let mut components = parent.components();
    if !matches!(components.next(), Some(Component::Prefix(p))
        if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        || components.next() != Some(Component::RootDir)
        || !components.all(|part| matches!(part, Component::Normal(name) if plain_name(name)))
    {
        return Err(io::Error::other(
            "expected an absolute local temporary directory",
        ));
    }
    let mut guards = Vec::new();
    let ancestors: Vec<_> = parent.ancestors().collect();
    for path in ancestors.into_iter().rev() {
        // An attributes-only open does not participate in Windows sharing checks.
        let guard = pin(path, FILE_TRAVERSE, FILE_SHARE_READ)?;
        directory_id(&guard)?;
        guards.push(guard);
    }
    Ok(guards)
}

impl Directory {
    pub(super) fn create_in(parent: PathBuf) -> io::Result<Self> {
        let _parents = pin_parent(&parent)?;
        let name = Uuid::new_v4();
        let path = parent.join(format!("{PREFIX}{name}"));
        // Exclusive creation only. No path-based TempDir destructor may run
        // if a subsequent check fails or the directory has been substituted.
        fs::create_dir(&path)?;
        let owner = OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .custom_flags(OPEN_FLAGS)
            .open(&path)?;
        let guard = pin(&path, FILE_TRAVERSE, FILE_SHARE_READ)?;
        if directory_id(&guard)? != directory_id(&owner)? || fs::read_dir(&path)?.next().is_some() {
            return Err(io::Error::other("unverified new WebView2 profile"));
        }
        let nonce = Uuid::new_v4();
        OpenOptions::new()
            .create_new(true)
            .write(true)
            .share_mode(0)
            .open(path.join(MARKER))?
            .write_all(nonce.as_bytes())?;
        Ok(Self {
            path,
            owner,
            name,
            nonce,
        })
    }

    pub(super) fn path(&self) -> &Path {
        &self.path
    }

    pub(super) fn transfer(&self) -> io::Result<(File, String)> {
        Ok((
            self.owner.try_clone()?,
            format!("{}:{}", self.name, self.nonce),
        ))
    }

    pub(super) fn receive(parent: PathBuf, owner: File, proof: &str) -> io::Result<Self> {
        // A path, PID, name prefix or marker by itself never authorizes cleanup.
        directory_id(&owner)?;
        let parse = |s: &str| {
            Uuid::parse_str(s)
                .ok()
                .filter(|id| !id.is_nil() && id.to_string() == s)
                .ok_or_else(|| io::Error::other("invalid WebView2 cleanup proof"))
        };
        let (name, nonce) = proof
            .split_once(':')
            .ok_or_else(|| io::Error::other("missing WebView2 cleanup proof"))?;
        let name = parse(name)?;
        let path = parent.join(format!("{PREFIX}{name}"));
        Ok(Self {
            path,
            owner,
            name,
            nonce: parse(nonce)?,
        })
    }

    pub(super) fn remove_once(&self, deadline: Instant) -> io::Result<()> {
        let parent = self
            .path
            .parent()
            .ok_or_else(|| io::Error::other("missing profile parent"))?;
        let _parents = pin_parent(parent)?;
        let root = match pin(&self.path, DELETE, FILE_SHARE_READ) {
            Ok(root) => root,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error),
        };
        if directory_id(&root)? != directory_id(&self.owner)? {
            return Err(io::Error::other(
                "WebView2 profile directory identity changed",
            ));
        }
        let mut marker = pin(&self.path.join(MARKER), FILE_GENERIC_READ | DELETE, 0)?;
        let info = inspect(&marker)?;
        let mut bytes = [0; 16];
        if info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0
            || info.nFileSizeHigh != 0
            || info.nFileSizeLow != bytes.len() as u32
        {
            return Err(io::Error::other("WebView2 profile ownership mismatch"));
        }
        marker.read_exact(&mut bytes)?;
        if bytes != *self.nonce.as_bytes() {
            return Err(io::Error::other("WebView2 profile ownership mismatch"));
        }

        // Validate the entire tree before modifying it. A sharing violation
        // releases every guard and the next attempt starts from the same root.
        let mut entries = Vec::new();
        collect(&self.path, 0, &mut entries, deadline)?;
        for file in entries {
            check_budget(deadline)?;
            delete(file)?;
        }
        delete(marker)?;
        delete(root)
    }
}

fn check_budget(deadline: Instant) -> io::Result<()> {
    if Instant::now() >= deadline {
        return Err(io::ErrorKind::TimedOut.into());
    }
    Ok(())
}

fn collect(
    path: &Path,
    depth: usize,
    entries: &mut Vec<File>,
    deadline: Instant,
) -> io::Result<()> {
    if depth > MAX_DEPTH {
        return Err(io::Error::other("WebView2 profile nesting limit exceeded"));
    }
    for entry in fs::read_dir(path)? {
        check_budget(deadline)?;
        if entries.len() + depth >= MAX_ENTRIES {
            return Err(io::Error::other("WebView2 profile entry limit exceeded"));
        }
        let entry = entry?;
        let name = entry.file_name();
        if depth == 0 && name == MARKER {
            continue;
        }
        if !plain_name(&name) {
            return Err(io::Error::other("invalid WebView2 profile entry"));
        }
        let child = entry.path();
        // Exclusive file opens catch even readers that allow delete sharing.
        // Otherwise a delete-pending child can keep its parent nonempty.
        let share = if entry.file_type()?.is_dir() {
            FILE_SHARE_READ
        } else {
            0
        };
        let file = pin(&child, DELETE, share)?;
        if inspect(&file)?.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0 {
            collect(&child, depth + 1, entries, deadline)?;
        }
        entries.push(file);
    }
    Ok(())
}

fn delete(file: File) -> io::Result<()> {
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    // SAFETY: the verified handle is open for DELETE, and the input lives
    // until the call returns. Drop closes each child before its parent.
    let ok = unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileDispositionInfo,
            (&raw const disposition).cast(),
            std::mem::size_of_val(&disposition) as u32,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
