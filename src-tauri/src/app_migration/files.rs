//! Filesystem publication order for startup checkpoints and recovery data.

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::Path;
use tempfile::NamedTempFile;

pub(super) fn sync_directory(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    File::open(path)?.sync_all()?;
    // Windows does not expose POSIX directory fsync. Flush the files themselves
    // before publishing them on every platform.
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

pub(super) fn ensure_directory(path: &Path) -> io::Result<()> {
    if path.as_os_str().is_empty() || path.is_dir() {
        return Ok(());
    }
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::other("missing directory root"))?;
    ensure_directory(parent)?;
    fs::create_dir_all(path)?;
    sync_directory(if parent.as_os_str().is_empty() {
        Path::new(".")
    } else {
        parent
    })
}

pub(super) fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::other("missing ledger directory"))?;
    ensure_directory(parent)?;
    let mut tmp = NamedTempFile::new_in(parent)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    sync_directory(parent)
}

/// Copy to a fresh file on the destination volume. Never expose a partial file
/// or replace an existing import or retired binary.
pub(super) fn copy_new(source: &Path, target: &Path) -> io::Result<()> {
    let parent = target
        .parent()
        .ok_or_else(|| io::Error::other("missing destination directory"))?;
    let staged = NamedTempFile::new_in(parent)?;
    fs::copy(source, staged.path())?;
    staged.as_file().sync_all()?;
    staged.persist_noclobber(target)?;
    sync_directory(parent)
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
                "retired sidecar differs: {}",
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
