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

fn open(path: &Path, directory: bool) -> Option<File> {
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
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: both the file and the writable information buffer outlive this call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
        || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
        || (!directory && (info.nNumberOfLinks != 1 || !file.metadata().ok()?.is_file()))
    {
        return None;
    }
    Some(file)
}

impl Pinned {
    pub(super) fn open(path: &Path) -> Option<Self> {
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
            parents.push(open(directory, true)?);
        }
        let file = open(path, false)?;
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
