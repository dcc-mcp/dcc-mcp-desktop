//! Filesystem publication order for startup checkpoints and recovery data.

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::Path;
use tempfile::NamedTempFile;

pub(super) fn sync_directory(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    File::open(path)?.sync_all()?;
    // Windows uses write-through moves at the publication points below.
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

pub(super) fn ensure_directory(path: &Path) -> io::Result<()> {
    let Some(parent) = path.parent() else {
        return Ok(());
    };
    if !path.is_dir() {
        ensure_directory(parent)?;
        fs::create_dir_all(path)?;
    }
    // A previous attempt may have created this entry but failed to sync it.
    sync_directory(if parent.as_os_str().is_empty() {
        Path::new(".")
    } else {
        parent
    })
}

#[cfg(windows)]
fn move_write_through(source: &Path, destination: &Path, replace: bool) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };
    let wide = |path: &Path| -> io::Result<Vec<u16>> {
        // On Windows canonicalize resolves the existing parent to the verbatim
        // local or UNC form, even when the final file does not exist yet.
        let parent = path
            .parent()
            .ok_or_else(|| io::Error::other("missing publication directory"))?;
        let name = path
            .file_name()
            .ok_or_else(|| io::Error::other("missing publication name"))?;
        let absolute = parent.canonicalize()?.join(name);
        Ok(absolute.as_os_str().encode_wide().chain([0]).collect())
    };
    let from = wide(source)?;
    let to = wide(destination)?;
    let mut flags = MOVEFILE_WRITE_THROUGH;
    if replace {
        flags |= MOVEFILE_REPLACE_EXISTING;
    }
    // SAFETY: Both paths are NUL-terminated and live through the synchronous move.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), flags) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn publish_file(staged: NamedTempFile, path: &Path, replace: bool) -> io::Result<()> {
    #[cfg(windows)]
    {
        // keep clears FILE_ATTRIBUTE_TEMPORARY before the final flush.
        let (file, temporary) = staged.keep()?;
        let result = file
            .sync_all()
            .and_then(|_| move_write_through(&temporary, path, replace));
        if result.is_err() {
            drop(file);
            let _ = fs::remove_file(temporary);
        }
        result
    }
    #[cfg(not(windows))]
    {
        staged.as_file().sync_all()?;
        if replace {
            staged.persist(path)?;
        } else {
            staged.persist_noclobber(path)?;
        }
        sync_directory(
            path.parent()
                .ok_or_else(|| io::Error::other("missing destination directory"))?,
        )
    }
}

pub(super) fn publish_snapshot(staging: &Path, destination: &Path) -> io::Result<()> {
    #[cfg(windows)]
    move_write_through(staging, destination, false)?;
    #[cfg(not(windows))]
    fs::rename(staging, destination)?;
    sync_directory(
        destination
            .parent()
            .ok_or_else(|| io::Error::other("missing backup directory"))?,
    )
}

pub(super) fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::other("missing ledger directory"))?;
    ensure_directory(parent)?;
    let mut tmp = NamedTempFile::new_in(parent.canonicalize()?)?;
    tmp.write_all(bytes)?;
    publish_file(tmp, path, true)
}

/// Copy to a fresh file on the destination volume. Never expose a partial file
/// or replace an existing import or retired binary.
pub(super) fn copy_new(source: &Path, target: &Path) -> io::Result<()> {
    let parent = target
        .parent()
        .ok_or_else(|| io::Error::other("missing destination directory"))?;
    let staged = NamedTempFile::new_in(parent.canonicalize()?)?;
    fs::copy(source, staged.path())?;
    publish_file(staged, target, false)
}

/// A retry after a partial retirement may only reuse a byte-identical backup.
fn same_contents(src: &Path, dst: &Path) -> io::Result<bool> {
    if !dst.symlink_metadata()?.file_type().is_file() {
        return Ok(false);
    }
    let mut left = File::open(src)?;
    let mut right = File::open(dst)?;
    if left.metadata()?.len() != right.metadata()?.len() {
        return Ok(false);
    }
    let mut a = [0u8; 16384];
    let mut b = [0u8; 16384];
    loop {
        let count = left.read(&mut a)?;
        if count == 0 {
            return Ok(right.read(&mut b)? == 0);
        }
        right.read_exact(&mut b[..count])?;
        if a[..count] != b[..count] {
            return Ok(false);
        }
    }
}

pub(super) fn retire_sidecar(binary: &Path, stamp: &Path, directory: &Path) -> io::Result<()> {
    ensure_directory(directory)?;
    for src in [binary, stamp] {
        let name = src
            .file_name()
            .ok_or_else(|| io::Error::other("missing sidecar name"))?;
        let dst = directory.join(name);
        if !dst.try_exists()? {
            copy_new(src, &dst)?;
        }
        if !same_contents(src, &dst)? {
            return Err(io::Error::other(format!(
                "A different retired sidecar exists at {}. Move that backup to a separate safe location and retry. Both copies have been preserved.",
                dst.display()
            )));
        }
    }
    sync_directory(directory)?;
    fs::remove_file(binary)?;
    fs::remove_file(stamp)?;
    sync_directory(binary.parent().expect("sidecar path has a file name"))
}

pub(super) fn copy_snapshot_file(src: &Path, dst: &Path) -> io::Result<()> {
    let mut file = File::create_new(dst)?;
    io::copy(&mut File::open(src)?, &mut file)?;
    file.sync_all()
}

/// Bind the pending checkpoint to a complete snapshot. Recheck only on a
/// resumed migration, before any step may read from the recovery directory.
pub(super) fn snapshot_digest(root: &Path) -> io::Result<String> {
    use sha2::{Digest, Sha256};
    fn visit(dir: &Path, hash: &mut Sha256) -> io::Result<()> {
        let mut entries = fs::read_dir(dir)?.collect::<io::Result<Vec<_>>>()?;
        entries.sort_by_key(|entry| entry.file_name());
        hash.update((entries.len() as u64).to_le_bytes());
        for entry in entries {
            let name = entry.file_name();
            let bytes = name.as_encoded_bytes();
            hash.update((bytes.len() as u64).to_le_bytes());
            hash.update(bytes);
            let kind = entry.file_type()?;
            if kind.is_dir() {
                hash.update(b"d");
                visit(&entry.path(), hash)?;
            } else if kind.is_file() {
                hash.update(b"f");
                let mut file = File::open(entry.path())?;
                hash.update(file.metadata()?.len().to_le_bytes());
                io::copy(&mut file, hash)?;
            } else {
                return Err(io::Error::other("unexpected entry in migration backup"));
            }
        }
        Ok(())
    }
    let mut hash = Sha256::new();
    visit(root, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retirement_resumes_without_clobbering_a_different_backup() {
        let root = tempfile::tempdir().unwrap();
        let src = root.path().join("tool");
        let stamp = root.path().join("tool.version");
        let retired = root.path().join("retired");
        fs::write(&src, b"binary").unwrap();
        fs::write(&stamp, b"1.0.0").unwrap();
        fs::create_dir(&retired).unwrap();
        let dst = retired.join("tool");
        fs::write(&dst, b"custom").unwrap();
        assert!(retire_sidecar(&src, &stamp, &retired).is_err());
        assert_eq!(fs::read(&dst).unwrap(), b"custom");
        assert!(src.is_file() && stamp.is_file());
        fs::write(&dst, b"binary").unwrap();
        retire_sidecar(&src, &stamp, &retired).unwrap();
        assert!(!src.exists() && !stamp.exists());
        assert_eq!(fs::read(retired.join("tool.version")).unwrap(), b"1.0.0");
    }

    #[test]
    #[cfg(windows)]
    fn publishes_long_windows_paths_without_requiring_process_opt_in() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("a".repeat(120)).join("b".repeat(120));
        let path = dir.join("state-ledger.json");
        assert!(path.as_os_str().len() > 260);
        write_atomic(&path, b"checkpoint").unwrap();
        write_atomic(&path, b"ready").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"ready");
        let staging = tempfile::tempdir_in(dir.canonicalize().unwrap()).unwrap();
        let snapshot = dir.join("backup");
        publish_snapshot(staging.path(), &snapshot).unwrap();
        copy_new(&path, &snapshot.join("copy")).unwrap();
        assert_eq!(fs::read(snapshot.join("copy")).unwrap(), b"ready");
    }

    #[test]
    fn publishing_an_import_never_replaces_live_data() {
        let root = tempfile::tempdir().unwrap();
        let snapshot = root.path().join("snapshot.db");
        let live = root.path().join("live.db");
        fs::write(&snapshot, b"old").unwrap();
        fs::write(&live, b"new").unwrap();
        assert!(copy_new(&snapshot, &live).is_err());
        assert_eq!(fs::read(&live).unwrap(), b"new");
    }
}
