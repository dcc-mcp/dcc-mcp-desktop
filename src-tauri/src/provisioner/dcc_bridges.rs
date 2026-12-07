use serde::Serialize;
use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Runtime};

const BLENDER_42: &str = "C:/Program Files/Blender Foundation/Blender 4.2/blender.exe";
const MAYA_2025: &str = "C:/Program Files/Autodesk/Maya2025/bin/maya.exe";
const UNREAL_54: &str = "C:/Program Files/Epic Games/UE_5.4/Engine/Binaries/Win64/UnrealEditor.exe";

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

struct DccCandidate {
    id: &'static str,
    app_name: &'static str,
    protocol: &'static str,
    command_names: &'static [&'static str],
    fixed_paths: &'static [&'static str],
    directory_roots: &'static [&'static str],
    directory_prefix: &'static str,
    bridge_skill: Option<&'static str>,
    software_installer: Option<&'static str>,
}

pub fn scan() -> Vec<DetectedDcc> {
    let candidates = [
        DccCandidate {
            id: "blender",
            app_name: "Blender",
            protocol: "python_socket",
            command_names: &["blender"],
            fixed_paths: &[],
            directory_roots: &["Blender Foundation"],
            directory_prefix: "Blender ",
            bridge_skill: Some("blender"),
            software_installer: Some("winget:BlenderFoundation.Blender"),
        },
        DccCandidate {
            id: "maya",
            app_name: "Maya",
            protocol: "command_port",
            command_names: &["maya"],
            fixed_paths: &[],
            directory_roots: &["Autodesk"],
            directory_prefix: "Maya",
            bridge_skill: Some("maya"),
            software_installer: None,
        },
        DccCandidate {
            id: "3dsmax",
            app_name: "3ds Max",
            protocol: "python_socket",
            command_names: &["3dsmax"],
            fixed_paths: &[],
            directory_roots: &["Autodesk"],
            directory_prefix: "3ds Max ",
            bridge_skill: Some("3dsmax"),
            software_installer: None,
        },
        DccCandidate {
            id: "unreal",
            app_name: "Unreal Engine",
            protocol: "editor_ws",
            command_names: &["UnrealEditor"],
            fixed_paths: &[],
            directory_roots: &["Epic Games"],
            directory_prefix: "UE_",
            bridge_skill: Some("unreal"),
            software_installer: None,
        },
        DccCandidate {
            id: "houdini",
            app_name: "Houdini",
            protocol: "python_socket",
            command_names: &["houdinifx"],
            fixed_paths: &[],
            directory_roots: &["Side Effects Software"],
            directory_prefix: "Houdini",
            bridge_skill: Some("houdini"),
            software_installer: None,
        },
        DccCandidate {
            id: "zbrush",
            app_name: "ZBrush",
            protocol: "cua_window",
            command_names: &["ZBrush"],
            fixed_paths: &[
                "C:/Program Files/Maxon ZBrush 2026/ZBrush.exe",
                "C:/Program Files/Maxon/ZBrush 2026/ZBrush.exe",
                "C:/Program Files/Pixologic/ZBrush 2026/ZBrush.exe",
            ],
            directory_roots: &["Maxon", "Maxon ZBrush", "Pixologic"],
            directory_prefix: "ZBrush",
            bridge_skill: Some("zbrush"),
            software_installer: None,
        },
        DccCandidate {
            id: "substance-painter",
            app_name: "Adobe Substance 3D Painter",
            protocol: "cua_window",
            command_names: &["Adobe Substance 3D Painter", "substance-painter"],
            fixed_paths: &[
                "C:/Program Files/Adobe/Adobe Substance 3D Painter/Adobe Substance 3D Painter.exe",
                "C:/Program Files/Adobe/Adobe Substance 3D Painter 2025/Adobe Substance 3D Painter.exe",
            ],
            directory_roots: &["Adobe"],
            directory_prefix: "Adobe Substance 3D Painter",
            bridge_skill: Some("substance"),
            software_installer: None,
        },
        DccCandidate {
            id: "cinema4d",
            app_name: "Cinema 4D",
            protocol: "command_port",
            command_names: &["Cinema 4D", "Cinema4D"],
            fixed_paths: &[],
            directory_roots: &["Maxon"],
            directory_prefix: "Cinema 4D",
            bridge_skill: Some("c4d"),
            software_installer: None,
        },
    ];

    candidates.iter().map(DetectedDcc::from_candidate).collect()
}

impl DetectedDcc {
    fn from_candidate(candidate: &DccCandidate) -> Self {
        let mut detected_from = Vec::new();
        let mut executable = candidate
            .fixed_paths
            .iter()
            .map(PathBuf::from)
            .find(|path| path.exists());
        if executable.is_some() {
            detected_from.push("known path".to_string());
        }

        if executable.is_none() {
            if let Some(path) = find_command(candidate.command_names) {
                executable = Some(path);
                detected_from.push("PATH".to_string());
            }
        }

        if executable.is_none() {
            if let Some(path) = find_versioned_install(candidate) {
                executable = Some(path);
                detected_from.push("install directory".to_string());
            }
        }

        let installed = executable.is_some();
        let version = executable
            .as_deref()
            .and_then(|path| version_from_path(path, candidate.directory_prefix))
            .unwrap_or_else(|| "not detected".to_string());

        Self {
            id: candidate.id.to_string(),
            app_name: candidate.app_name.to_string(),
            version,
            protocol: candidate.protocol.to_string(),
            installed,
            executable_path: executable.map(|path| path.to_string_lossy().into_owned()),
            detected_from,
            bridge_installed: candidate.bridge_skill.is_some_and(has_skill),
            bridge_supported: candidate.bridge_skill.is_some(),
            software_install_supported: candidate.software_installer.is_some(),
            software_uninstall_supported: candidate.software_installer.is_some(),
            installer: candidate.software_installer.map(ToOwned::to_owned),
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

fn install_args(dcc_id: &str) -> Result<Vec<String>, String> {
    if dcc_id.trim().is_empty() {
        return Err("DCC id cannot be empty".to_string());
    }
    let (id, selected_host) = dcc_id.split_once('@').unwrap_or((dcc_id, ""));
    let (adapter, known_path) = match id.to_ascii_lowercase().as_str() {
        "blender" => ("blender", None),
        "maya" => ("maya", None),
        "3dsmax" => ("3dsmax", None),
        "houdini" => ("houdini", None),
        "unreal" => ("unreal", None),
        "blender-4.2" => ("blender", Some(BLENDER_42)),
        "maya-2025" => ("maya", Some(MAYA_2025)),
        "unreal-5.4" => ("unreal", Some(UNREAL_54)),
        "dcc-cua" => {
            return Err(
                "install the independently released dcc-cua runtime for CUA support".to_string(),
            );
        }
        _ => return Err(format!("unsupported DCC id: {id}")),
    };
    // Only the explicit Desktop install command requests execution. The CLI
    // applies its normal catalog and install policy and returns its exit code.
    let mut args = ["install", "--dcc-type", adapter, "--execute", "--json"]
        .map(String::from)
        .to_vec();
    let selected_path = if selected_host.is_empty() {
        known_path
    } else {
        Some(selected_host)
    };
    if let Some(path) = selected_path {
        args.extend(["--dcc-path".to_string(), path.to_string()]);
    }
    Ok(args)
}

pub fn install_open_source(dcc_id: &str) -> Result<(), String> {
    if !dcc_id.eq_ignore_ascii_case("blender") {
        return Err(format!(
            "one-click software installation is not enabled for {dcc_id}"
        ));
    }
    let status = Command::new("winget")
        .args([
            "install",
            "--id",
            "BlenderFoundation.Blender",
            "--exact",
            "--accept-source-agreements",
            "--accept-package-agreements",
        ])
        .status()
        .map_err(|error| format!("failed to launch winget: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("winget Blender installation exited with {status}"))
    }
}

pub fn uninstall_open_source(dcc_id: &str) -> Result<(), String> {
    if !dcc_id.eq_ignore_ascii_case("blender") {
        return Err(format!(
            "one-click software uninstallation is not enabled for {dcc_id}"
        ));
    }
    let status = Command::new("winget")
        .args(["uninstall", "--id", "BlenderFoundation.Blender", "--exact"])
        .status()
        .map_err(|error| format!("failed to launch winget: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!(
            "winget Blender uninstallation exited with {status}"
        ))
    }
}

const VERSIONED_EXECUTABLES: &[&str] = &[
    "blender.exe",
    "bin/maya.exe",
    "3dsmax.exe",
    "Engine/Binaries/Win64/UnrealEditor.exe",
    "bin/houdinifx.exe",
    "ZBrush.exe",
    "Adobe Substance 3D Painter.exe",
    "Cinema 4D.exe",
];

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

fn select_best_versioned_install(folders: &[PathBuf], directory_prefix: &str) -> Option<PathBuf> {
    folders
        .iter()
        .filter_map(|folder| {
            let name = folder.file_name()?.to_str()?;
            if !name.starts_with(directory_prefix) {
                return None;
            }
            let exe = VERSIONED_EXECUTABLES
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

fn find_versioned_install(candidate: &DccCandidate) -> Option<PathBuf> {
    let roots = [
        env::var("ProgramFiles").ok().map(PathBuf::from),
        env::var("ProgramFiles(x86)").ok().map(PathBuf::from),
        env::var("LOCALAPPDATA").ok().map(PathBuf::from),
    ];
    let mut folders = Vec::new();
    for root in roots.into_iter().flatten() {
        for relative in candidate.directory_roots {
            let base = root.join(relative);
            let Ok(entries) = std::fs::read_dir(base) else {
                continue;
            };
            for entry in entries.flatten() {
                folders.push(entry.path());
            }
        }
    }
    select_best_versioned_install(&folders, candidate.directory_prefix)
}

fn find_command(commands: &[&str]) -> Option<PathBuf> {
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
    fn bridge_installs_use_the_execution_contract_and_selected_host() {
        for (id, adapter, path) in [
            ("maya-2025", "maya", MAYA_2025),
            ("blender-4.2", "blender", BLENDER_42),
            ("unreal-5.4", "unreal", UNREAL_54),
        ] {
            let with_path = [
                "install",
                "--dcc-type",
                adapter,
                "--execute",
                "--json",
                "--dcc-path",
                path,
            ]
            .map(String::from);
            assert_eq!(install_args(id).unwrap(), with_path);
            let without_path =
                ["install", "--dcc-type", adapter, "--execute", "--json"].map(String::from);
            assert_eq!(install_args(adapter).unwrap(), without_path);
        }
        let detected_path = r"D:\Tools\Blender\blender.exe";
        assert!(install_args(&format!("blender@{detected_path}"))
            .unwrap()
            .ends_with(&["--dcc-path".to_string(), detected_path.to_string()]));
        assert_eq!(
            install_args("3dsmax").unwrap(),
            ["install", "--dcc-type", "3dsmax", "--execute", "--json"].map(String::from)
        );
        assert!(install_args("dcc-cua").is_err());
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
        let chosen_blender =
            select_best_versioned_install(&[blender_51.clone(), blender_52_empty], "Blender ")
                .unwrap();
        assert_eq!(
            version_from_path(&chosen_blender, "Blender ").as_deref(),
            Some("Blender 5.1")
        );

        let max_2024 = root.join("3ds Max 2024");
        std::fs::create_dir_all(&max_2024).unwrap();
        std::fs::write(max_2024.join("3dsmax.exe"), b"stub").unwrap();
        let chosen_max = select_best_versioned_install(&[max_2024], "3ds Max ").unwrap();
        assert_eq!(
            version_from_path(&chosen_max, "3ds Max ").as_deref(),
            Some("3ds Max 2024")
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
