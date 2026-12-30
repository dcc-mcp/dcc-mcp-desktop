//! Keep the validated Windows path stable through use, without traversing links.
use super::trust::{canonical_match, local_path};
use std::fs::File;
use std::io::Read;
use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
use std::path::{Component, Path, Prefix};
use windows_sys::Win32::Storage::FileSystem::{
    GetDriveTypeW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ, FILE_READ_ATTRIBUTES, FILE_SHARE_READ,
    FILE_SHARE_WRITE, FILE_TRAVERSE,
};
use windows_sys::Win32::System::WindowsProgramming::DRIVE_FIXED;

pub(crate) struct Pinned {
    pub(super) file: File,
    parents: Vec<File>,
}

fn info(file: &File) -> Option<BY_HANDLE_FILE_INFORMATION> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the open file and output storage outlive the query.
    (unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } != 0).then_some(info)
}

fn open(path: &Path, directory: bool, links: u32) -> Option<File> {
    let (access, share) = if directory {
        (
            FILE_TRAVERSE | FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
        )
    } else {
        (FILE_GENERIC_READ, FILE_SHARE_READ)
    };
    let file = File::options()
        .access_mode(access)
        .share_mode(share)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)
        .ok()?;
    let info = info(&file)?;
    if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
        || (!directory && (info.nNumberOfLinks != links || !file.metadata().ok()?.is_file()))
    {
        return None;
    }
    Some(file)
}

impl Pinned {
    pub(super) fn open(path: &Path) -> Option<Self> {
        Self::with_links(path, 1)
    }

    // npm can link a package's launcher to its native dependency. Require
    // both exact paths, both pins, and no third name for the same file.
    pub(super) fn package_pair(path: &Path, dependency: &Path) -> Option<Self> {
        if path == dependency {
            return None;
        }
        let mut primary = Self::with_links(path, 2)?;
        let peer = Self::with_links(dependency, 2)?;
        let identity = |file: &File| {
            let meta = info(file)?;
            Some((
                meta.dwVolumeSerialNumber,
                meta.nFileIndexHigh,
                meta.nFileIndexLow,
            ))
        };
        if identity(&primary.file)? != identity(&peer.file)? {
            return None;
        }
        primary.parents.extend(peer.parents);
        primary.parents.push(peer.file);
        Some(primary)
    }

    fn with_links(path: &Path, links: u32) -> Option<Self> {
        if !local_path(path) {
            return None;
        }
        let Component::Prefix(prefix) = path.components().next()? else {
            return None;
        };
        let Prefix::Disk(letter) = prefix.kind() else {
            return None;
        };
        let drive = [u16::from(letter), b':' as u16, b'\\' as u16, 0];
        // SAFETY: drive is a NUL-terminated local drive root. Reject mapped drives before opening.
        if unsafe { GetDriveTypeW(drive.as_ptr()) } != DRIVE_FIXED {
            return None;
        }
        let mut parents = Vec::new();
        let ancestors = path.parent()?.ancestors().collect::<Vec<_>>();
        for directory in ancestors.into_iter().rev().skip(1) {
            parents.push(open(directory, true, 0)?);
        }
        let file = open(path, false, links)?;
        if !canonical_match(path, &path.canonicalize().ok()?) {
            return None;
        }
        Some(Self { file, parents })
    }

    // Keep the login directory path stable, but allow the provider to update its
    // catalog and revoke or replace its own login. We never open the login file.
    pub(super) fn keep_directories(&mut self, catalog: Self) {
        self.parents.extend(catalog.parents);
    }

    pub(super) fn contents(&self, limit: u64) -> Option<String> {
        let len = self.file.metadata().ok()?.len();
        if !(1..=limit).contains(&len) {
            return None;
        }
        let mut text = String::with_capacity(len as usize);
        let count = (&self.file)
            .take(limit + 1)
            .read_to_string(&mut text)
            .ok()?;
        (count as u64 == len).then_some(text)
    }
}
