use std::fs;
use std::path::{Component, Path};
use std::thread;

/// Bound cold-start decompression and writes. All workers finish before the
/// caller can promote or discard the staging directory, even on partial failure.
pub(super) fn extract_all(
    keys: &[String],
    staging: &Path,
    write: impl Fn(&str, &Path) -> bool + Sync,
) -> bool {
    if keys.is_empty() {
        return false;
    }
    let workers = thread::available_parallelism().map_or(1, |n| n.get().min(4));
    let extract = |key: &String| {
        let relative = Path::new(key.trim_start_matches('/'));
        if relative.as_os_str().is_empty()
            || !relative
                .components()
                .all(|c| matches!(c, Component::Normal(_)))
        {
            return false;
        }
        let dest = staging.join(relative);
        dest.parent().is_some_and(|p| fs::create_dir_all(p).is_ok()) && write(key, &dest)
    };
    thread::scope(|scope| {
        let tasks: Vec<_> = keys
            .chunks(keys.len().div_ceil(workers))
            .map(|chunk| scope.spawn(move || chunk.iter().all(extract)))
            .collect();
        tasks.into_iter().all(|task| task.join().unwrap_or(false))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stages_every_asset_before_returning() {
        let staging = tempfile::tempdir().unwrap();
        let keys: Vec<_> = (0..17).map(|n| format!("/assets/{n}.js")).collect();
        assert!(extract_all(&keys, staging.path(), |key, dest| {
            fs::write(dest, key).is_ok()
        }));
        for key in keys {
            let path = staging.path().join(key.trim_start_matches('/'));
            assert_eq!(fs::read_to_string(path).unwrap(), key);
        }
    }

    #[test]
    fn rejects_empty_unsafe_and_incomplete_bundles() {
        let staging = tempfile::tempdir().unwrap();
        for keys in [vec![], vec!["/".into()], vec!["../outside".into()]] {
            assert!(!extract_all(&keys, staging.path(), |_, _| unreachable!()));
        }
        let keys = ["index.html".into(), "missing.js".into()];
        assert!(!extract_all(&keys, staging.path(), |key, _| key != "missing.js"));
    }
}
