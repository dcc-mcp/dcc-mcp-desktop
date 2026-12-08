use serde::Serialize;
use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Runtime};

use crate::provisioner::dcc_catalog::{
    self, DccCatalog, DccCatalogEntry, DccDetectionSpec, PlatformDetectionSpec,
};

#[derive(Debug, Clone, Serialize)]
pub struct DetectedDcc {
    pub id: String,
    pub app_name: String,
    pub version: String,
    pub protocol: String,
    pub installed: bool,
    pub executable_path: Option<String>,
    pub detected_from: Vec<String>,
    pub bridge_installed: bool,
    pub bridge_supported: bool,
    pub software_install_supported: bool,
    pub software_uninstall_supported: bool,
    pub installer: Option<String>,
}

pub fn scan() -> Vec<DetectedDcc> {
    let catalog = dcc_catalog::load_effective_catalog();
    scan_with_catalog(&catalog)
}

pub fn scan_with_catalog(catalog: &DccCatalog) -> Vec<DetectedDcc> {
    catalog
        .scannable_entries()
        .map(DetectedDcc::from_catalog_entry)
        .collect()
}

impl DetectedDcc {
    fn from_catalog_entry(entry: &DccCatalogEntry) -> Self {
        let mut detected_from = Vec::new();
        let detection = entry.detection.as_ref();
        let platform_spec = detection.and_then(current_platform_spec);

        let mut executable = platform_spec.and_then(|spec| {
            spec.fixed_paths
                .iter()
                .map(PathBuf::from)
                .find(|path| path.is_file())
        });
        if executable.is_some() {
            detected_from.push("known path".to_string());
        }

        if executable.is_none() {
            if let Some(commands) = detection.map(|spec| spec.command_names.as_slice()) {
                if let Some(path) = find_command(commands) {
                    executable = Some(path);
                    detected_from.push("PATH".to_string());
                }
            }
        }

        if executable.is_none() {
            if let Some(spec) = platform_spec {
                if let Some(path) = find_platform_install(spec) {
                    executable = Some(path);
                    detected_from.push("install directory".to_string());
                }
            }
        }

        let installed = executable.is_some();
        let prefix = platform_spec
            .map(|spec| spec.directory_prefix.as_str())
            .unwrap_or("");
        let version = executable
            .as_deref()
            .and_then(|path| version_from_path(path, prefix))
            .unwrap_or_else(|| {
                if installed {
                    "installed".to_string()
                } else {
                    "not detected".to_string()
                }
            });

        let installer = entry.current_platform_installer();
        let bridge_skill = entry.bridge_skill.as_deref();

        Self {
            id: entry.id.clone(),
            app_name: entry.display_name().to_string(),
            version,
            protocol: entry.protocol.clone(),
            installed,
            executable_path: executable.map(|path| path.to_string_lossy().into_owned()),
            detected_from,
            bridge_installed: bridge_skill.is_some_and(has_skill),
            bridge_supported: entry.adapter.is_some() || bridge_skill.is_some(),
            software_install_supported: installer.is_some(),
            software_uninstall_supported: installer.is_some(),
            installer,
        }
    }
}

pub async fn install<R: Runtime>(app: &AppHandle<R>, dcc_id: &str) -> Result<(), String> {
    let args = install_args(dcc_id)?;
    let output = crate::sidecar::run_cli(app, &args).await?;
    if output.success {
        Ok(())
    } else {
        Err(format!(
            "dccmcp install for {dcc_id} failed: {}",
            output.stderr.trim()
        ))
    }
}

pub fn install_args(dcc_id: &str) -> Result<Vec<String>, String> {
    let catalog = dcc_catalog::load_effective_catalog();
    install_args_with_catalog(&catalog, dcc_id)
}

fn install_args_with_catalog(catalog: &DccCatalog, dcc_id: &str) -> Result<Vec<String>, String> {
    if dcc_id.trim().is_empty() {
        return Err("DCC id cannot be empty".to_string());
    }
    let (raw_id, selected_host) = dcc_id.split_once('@').unwrap_or((dcc_id, ""));
    let normalized = dcc_catalog::normalize_token(raw_id);
    if normalized == "dcc-cua" {
        return Err(
            "install the independently released dcc-cua runtime for CUA support".to_string(),
        );
    }

    let entry = catalog
        .resolve(&normalized)
        .ok_or_else(|| format!("unsupported DCC id: {raw_id}"))?;
    let adapter = entry
        .adapter
        .as_deref()
        .or(entry.bridge_skill.as_deref())
        .ok_or_else(|| format!("no bridge adapter is configured for DCC id: {}", entry.id))?;

    // Only the explicit Desktop install command requests execution. The CLI
    // applies its normal catalog and install policy and returns its exit code.
    let mut args = ["install", "--dcc-type", adapter, "--execute", "--json"]
        .map(String::from)
        .to_vec();
    let trimmed_host = selected_host.trim();
    if !trimmed_host.is_empty() {
        args.extend(["--dcc-path".to_string(), trimmed_host.to_string()]);
    }
    Ok(args)
}

pub fn install_open_source(dcc_id: &str) -> Result<(), String> {
    let catalog = dcc_catalog::load_effective_catalog();
    let entry = catalog
        .resolve(dcc_id)
        .ok_or_else(|| format!("unsupported DCC id: {dcc_id}"))?;
    let installer = entry.current_platform_installer().ok_or_else(|| {
        format!(
            "one-click software installation is not enabled for {}",
            entry.id
        )
    })?;
    run_package_manager(&installer, &entry.id, true)
}

pub fn uninstall_open_source(dcc_id: &str) -> Result<(), String> {
    let catalog = dcc_catalog::load_effective_catalog();
    let entry = catalog
        .resolve(dcc_id)
        .ok_or_else(|| format!("unsupported DCC id: {dcc_id}"))?;
    let installer = entry.current_platform_installer().ok_or_else(|| {
        format!(
            "one-click software uninstallation is not enabled for {}",
            entry.id
        )
    })?;
    run_package_manager(&installer, &entry.id, false)
}

fn run_package_manager(installer: &str, dcc_id: &str, install: bool) -> Result<(), String> {
    let (provider, package_id) = installer
        .split_once(':')
        .ok_or_else(|| format!("invalid installer contract for {dcc_id}: {installer}"))?;
    let (program, args): (&str, Vec<&str>) = match (provider, install) {
        ("winget", true) => (
            "winget",
            vec![
                "install",
                "--id",
                package_id,
                "--exact",
                "--accept-source-agreements",
                "--accept-package-agreements",
            ],
        ),
        ("winget", false) => (
            "winget",
            vec![
                "uninstall",
                "--id",
                package_id,
                "--exact",
                "--accept-source-agreements",
            ],
        ),
        ("brew-cask", true) => ("brew", vec!["install", "--cask", package_id]),
        ("brew-cask", false) => ("brew", vec!["uninstall", "--cask", package_id]),
        ("flatpak", true) => ("flatpak", vec!["install", "-y", package_id]),
        ("flatpak", false) => ("flatpak", vec!["uninstall", "-y", package_id]),
        _ => {
            return Err(format!(
                "unsupported package manager provider `{provider}` for {dcc_id}"
            ));
        }
    };
    let action = if install {
        "installation"
    } else {
        "uninstallation"
    };
    let mut process = Command::new(program);
    process.args(&args);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        process.creation_flags(0x0800_0000);
    }
    let status = process
        .status()
        .map_err(|error| format!("failed to launch {program}: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("{program} {dcc_id} {action} exited with {status}"))
    }
}

fn current_platform_spec(detection: &DccDetectionSpec) -> Option<&PlatformDetectionSpec> {
    #[cfg(target_os = "windows")]
    {
        detection.windows.as_ref()
    }
    #[cfg(target_os = "macos")]
    {
        detection.macos.as_ref()
    }
    #[cfg(target_os = "linux")]
    {
        detection.linux.as_ref()
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = detection;
        None
    }
}

fn version_sort_key(folder_name: &str, prefix: &str) -> Vec<u32> {
    let suffix = folder_name.strip_prefix(prefix).unwrap_or(folder_name);
    let mut numbers = Vec::new();
    let mut current = String::new();
    for ch in suffix.chars() {
        if ch.is_ascii_digit() {
            current.push(ch);
        } else if !current.is_empty() {
            if let Ok(parsed) = current.parse::<u32>() {
                numbers.push(parsed);
            }
            current.clear();
        }
    }
    if !current.is_empty() {
        if let Ok(parsed) = current.parse::<u32>() {
            numbers.push(parsed);
        }
    }
    numbers
}

fn select_best_versioned_install(
    folders: &[PathBuf],
    directory_prefix: &str,
    executable_rel_paths: &[String],
) -> Option<PathBuf> {
    folders
        .iter()
        .filter_map(|folder| {
            let name = folder.file_name()?.to_str()?;
            if !directory_prefix.is_empty() && !name.starts_with(directory_prefix) {
                return None;
            }
            let exe = executable_rel_paths
                .iter()
                .map(|rel| folder.join(rel))
                .find(|path| path.is_file())?;
            Some((
                version_sort_key(name, directory_prefix),
                name.to_string(),
                exe,
            ))
        })
        .max_by(|(ver_a, name_a, _), (ver_b, name_b, _)| {
            ver_a.cmp(ver_b).then_with(|| name_a.cmp(name_b))
        })
        .map(|(_, _, exe)| exe)
}

fn find_platform_install(spec: &PlatformDetectionSpec) -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let base_roots: Vec<PathBuf> = [
        env::var("ProgramFiles").ok().map(PathBuf::from),
        env::var("ProgramFiles(x86)").ok().map(PathBuf::from),
        env::var("LOCALAPPDATA").ok().map(PathBuf::from),
    ]
    .into_iter()
    .flatten()
    .collect();

    #[cfg(target_os = "macos")]
    let base_roots: Vec<PathBuf> = {
        let mut roots = vec![PathBuf::from("/Applications")];
        if let Ok(home) = env::var("HOME") {
            roots.push(PathBuf::from(home).join("Applications"));
        }
        roots
    };

    #[cfg(target_os = "linux")]
    let base_roots: Vec<PathBuf> = {
        let mut roots = vec![PathBuf::from("/opt"), PathBuf::from("/usr")];
        if let Ok(home) = env::var("HOME") {
            roots.push(PathBuf::from(home).join(".local"));
        }
        roots
    };

    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    let base_roots: Vec<PathBuf> = Vec::new();

    for bundle in &spec.app_bundles {
        for root in &base_roots {
            let candidate = root.join(bundle);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    let mut folders = Vec::new();
    for relative in &spec.directory_roots {
        let rel_path = Path::new(relative);
        if rel_path.is_absolute() {
            if let Ok(entries) = std::fs::read_dir(rel_path) {
                for entry in entries.flatten() {
                    folders.push(entry.path());
                }
            }
            continue;
        }
        for root in &base_roots {
            let base = if relative.is_empty() {
                root.clone()
            } else {
                root.join(relative)
            };
            let Ok(entries) = std::fs::read_dir(base) else {
                continue;
            };
            for entry in entries.flatten() {
                folders.push(entry.path());
            }
        }
    }

    select_best_versioned_install(&folders, &spec.directory_prefix, &spec.executable_rel_paths)
}

fn find_command(commands: &[String]) -> Option<PathBuf> {
    commands.iter().find_map(|command| {
        let probe = if cfg!(windows) { "where" } else { "which" };
        let mut process = Command::new(probe);
        process.arg(command);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            process.creation_flags(0x08000000);
        }
        let output = process.output().ok()?;
        if !output.status.success() {
            return None;
        }
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .next()
            .map(PathBuf::from)
    })
}

fn version_from_path(path: &Path, directory_prefix: &str) -> Option<String> {
    if directory_prefix.is_empty() {
        return None;
    }
    path.ancestors().skip(1).find_map(|item| {
        let name = item.file_name().and_then(|value| value.to_str())?;
        name.starts_with(directory_prefix).then(|| name.to_string())
    })
}

fn has_skill(dcc: &str) -> bool {
    let home = env::var("USERPROFILE")
        .or_else(|_| env::var("HOME"))
        .unwrap_or_else(|_| ".".to_string());
    [
        ".codex/skills/dcc-mcp",
        ".claude/plugins/dcc-mcp",
        ".dcc-mcp/skills",
    ]
    .iter()
    .any(|relative| PathBuf::from(&home).join(relative).join(dcc).exists())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn extracts_versioned_install_folder() {
        let path: PathBuf = [
            "Program Files",
            "Blender Foundation",
            "Blender 4.5",
            "blender.exe",
        ]
        .iter()
        .collect();
        assert_eq!(
            version_from_path(&path, "Blender ").as_deref(),
            Some("Blender 4.5")
        );
    }

    #[test]
    fn ignores_unversioned_path_parent() {
        let path: PathBuf = ["Users", "user", "bin", "blender.exe"].iter().collect();
        assert_eq!(version_from_path(&path, "Blender "), None);
    }

    #[test]
    fn bridge_installs_resolve_from_catalog_without_hardcoded_paths() {
        for (id, adapter) in [
            ("maya", "maya"),
            ("maya-2025", "maya"),
            ("blender", "blender"),
            ("blender-4.2", "blender"),
            ("unreal", "unreal"),
            ("unreal-5.4", "unreal"),
            ("3dsmax", "3dsmax"),
            ("houdini", "houdini"),
            ("cinema4d", "c4d"),
            ("c4d", "c4d"),
            ("substance-painter", "substance"),
            ("nuke", "nuke"),
            ("krita", "krita"),
        ] {
            let expected =
                ["install", "--dcc-type", adapter, "--execute", "--json"].map(String::from);
            assert_eq!(install_args(id).unwrap(), expected);
        }

        let detected_path = r"D:\Tools\Blender\blender.exe";
        assert!(install_args(&format!("blender@{detected_path}"))
            .unwrap()
            .ends_with(&["--dcc-path".to_string(), detected_path.to_string()]));
        assert!(install_args("dcc-cua").is_err());
        assert!(install_args("unknown-proprietary-tool").is_err());
    }

    #[test]
    fn selects_highest_installed_version_and_skips_empty_leftover_folders() {
        let root = env::temp_dir().join(format!("dcc-bridges-scan-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);

        let maya_2022 = root.join("Maya2022");
        let maya_2025 = root.join("Maya2025");
        let maya_2026 = root.join("Maya2026");
        for dir in [&maya_2022, &maya_2025, &maya_2026] {
            std::fs::create_dir_all(dir.join("bin")).unwrap();
            std::fs::write(dir.join("bin/maya.exe"), b"stub").unwrap();
        }
        let chosen_maya = select_best_versioned_install(
            &[maya_2022.clone(), maya_2026.clone(), maya_2025.clone()],
            "Maya",
            &["bin/maya.exe".to_string()],
        )
        .unwrap();
        assert_eq!(
            version_from_path(&chosen_maya, "Maya").as_deref(),
            Some("Maya2026")
        );

        let blender_51 = root.join("Blender 5.1");
        let blender_52_empty = root.join("Blender 5.2");
        std::fs::create_dir_all(&blender_51).unwrap();
        std::fs::write(blender_51.join("blender.exe"), b"stub").unwrap();
        std::fs::create_dir_all(&blender_52_empty).unwrap();
        let chosen_blender = select_best_versioned_install(
            &[blender_51.clone(), blender_52_empty],
            "Blender ",
            &["blender.exe".to_string()],
        )
        .unwrap();
        assert_eq!(
            version_from_path(&chosen_blender, "Blender ").as_deref(),
            Some("Blender 5.1")
        );

        let max_2024 = root.join("3ds Max 2024");
        std::fs::create_dir_all(&max_2024).unwrap();
        std::fs::write(max_2024.join("3dsmax.exe"), b"stub").unwrap();
        let chosen_max =
            select_best_versioned_install(&[max_2024], "3ds Max ", &["3dsmax.exe".to_string()])
                .unwrap();
        assert_eq!(
            version_from_path(&chosen_max, "3ds Max ").as_deref(),
            Some("3ds Max 2024")
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn scan_with_catalog_returns_canonical_ids_and_package_managers() {
        let catalog = dcc_catalog::load_embedded_catalog();
        let scanned = scan_with_catalog(catalog);
        assert!(scanned
            .iter()
            .any(|item| item.id == "blender" && item.software_install_supported));
        assert!(scanned.iter().any(|item| item.id == "c4d"));
        assert!(scanned.iter().any(|item| item.id == "maya"));
    }
}
