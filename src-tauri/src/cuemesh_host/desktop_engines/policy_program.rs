//! The service selects the launcher. Native dispatch accepts only an independently
//! verified installation and never executes a command shim.
use super::{local::Pinned, signature, trust::Engine};
use std::path::{Path, PathBuf};
use windows::Win32::{
    System::Com::CoTaskMemFree,
    UI::Shell::{FOLDERID_ProgramFiles, SHGetKnownFolderPath, KF_FLAG_DEFAULT},
};

fn system_programs() -> Option<PathBuf> {
    // SAFETY: the shell allocates a terminated string; release it on either conversion result.
    unsafe {
        let folder = SHGetKnownFolderPath(&FOLDERID_ProgramFiles, KF_FLAG_DEFAULT, None).ok()?;
        let path = folder.to_string();
        CoTaskMemFree(Some(folder.0.cast()));
        Some(PathBuf::from(path.ok()?))
    }
}

fn system_packages() -> Option<PathBuf> {
    let root = system_programs()?;
    let selected = root.join("nodejs").canonicalize().ok()?;
    let selected = Path::new(selected.to_str()?.strip_prefix(r"\\?\")?);
    system_node_root(&root, selected).then(|| selected.join("node_modules"))
}

pub(super) fn antigravity(profile: &Path) -> Option<(PathBuf, Pinned)> {
    let program = profile.join("AppData/Local/agy/bin/agy.exe");
    let pin = Pinned::open(&program)?;
    let (publisher, original) = signature::signed_file(&program, &pin.file)?;
    (publisher == "Google LLC" && original.is_none_or(|s| s.eq_ignore_ascii_case("agy.exe")))
        .then_some((program, pin))
}

// Official WorkBuddy Code npm releases. The normal bounded adapter is
// independent of this list. Never trust the npm shim as executable code.
const WORKBUDDY_FILES: &[(&str, &[(&str, &str)])] = &[
    (
        "2.192.0",
        &[
            (
                "package.json",
                "77846A5CE55D01DDB46B4495FA0CD8592ABE70220D56F57E27859E2E4A398A9A",
            ),
            (
                "bin/codebuddy",
                "EA76849C89330EBEECD598D049E1792AE4F7498FFEC1A822814C349CF290CAFF",
            ),
            (
                "bin/branded-env-prefix.cjs",
                "777E864F89E5E6A481C8F8C7BE31CD75ADCADA92BF34FA23BEC2B866F6FAA5DF",
            ),
            (
                "dist/codebuddy-headless.js",
                "A5B1EE4691C50197F34B4D961454209879B62E2AB66F967A931F86F73D65F595",
            ),
            (
                "dist/codebuddy.js",
                "7B429E7C7425CE868DF51C2B3B88696AFD426881EC9D6E74E68FEF9B17F63EF8",
            ),
            (
                "product.json",
                "DC5727E5FFB9424220617C23732658E1BBFACA11D6B22F619286DB34D33A7B39",
            ),
        ],
    ),
    (
        "2.175.0",
        &[
            (
                "package.json",
                "BC9827C62EAEA417D7600541D80C0AE93FB2EE145AA68311D8367DA6ACA09AEF",
            ),
            (
                "bin/codebuddy",
                "FF71BABC403450C8E5E62242CDC4CC565223C86B8FE97A2A11121AC60377BDCD",
            ),
            (
                "dist/codebuddy-headless.js",
                "481E1833EE53D8E2F89E259B8C2175200F6758DEC440DC9D6D214A8DBF916A58",
            ),
            (
                "dist/codebuddy.js",
                "AC76316F401C691E0B013A9341DCF27C703014187505D341C1AF482D225DE203",
            ),
            (
                "product.json",
                "4605CFC65852EACD6CAF31156D5F904CCAD3220AC499647E318F13EDAB28E76D",
            ),
        ],
    ),
];

pub(super) fn workbuddy() -> Option<(PathBuf, PathBuf, Vec<Pinned>)> {
    use sha2::{Digest, Sha256};
    if [
        "NODE_OPTIONS",
        "NODE_PATH",
        "NODE_EXTRA_CA_CERTS",
        "CODEBUDDY_CONFIG_DIR",
        "CODEBUDDY_IS_SANDBOX",
    ]
    .iter()
    .any(|name| std::env::var_os(name).is_some())
    {
        return None;
    }
    let programs = system_programs()?;
    // CueMesh may have skipped a stale npm shim. Match its selected Node
    // installation, not the system default or an arbitrary fallback.
    let launcher = cuemesh_server::desktop_codebuddy_launcher()?;
    if !launcher.is_absolute() || launcher.file_name()? != "codebuddy.cmd" {
        return None;
    }
    let root = launcher.parent()?.canonicalize().ok()?;
    let node_root = Path::new(root.to_str()?.strip_prefix(r"\\?\")?).to_path_buf();
    if !system_node_root(&programs, &node_root) {
        return None;
    }
    let node = node_root.join("node.exe");
    let pin = Pinned::open(&node)?;
    let (publisher, original) = signature::signed_file(&node, &pin.file)?;
    if publisher != "OpenJS Foundation"
        || original.is_some_and(|name| !name.eq_ignore_ascii_case("node.exe"))
    {
        return None;
    }
    let package = node_root.join("node_modules/@tencent-ai/codebuddy-code");
    if package.join("customization.json").try_exists().ok()? {
        return None;
    }
    let mut pins = vec![pin];
    let meta = Pinned::open(&package.join("package.json"))?.contents(256 * 1024)?;
    let metadata: serde_json::Value = serde_json::from_str(&meta).ok()?;
    let (_, files) = WORKBUDDY_FILES
        .iter()
        .find(|(version, _)| metadata["version"] == *version)?;
    for &(name, expected) in *files {
        let pin = Pinned::open(&package.join(name))?;
        if pin.file.metadata().ok()?.len() > 64 * 1024 * 1024 {
            return None;
        }
        let mut digest = Sha256::new();
        std::io::copy(&mut &pin.file, &mut digest).ok()?;
        if format!("{:X}", digest.finalize()) != expected {
            return None;
        }
        pins.push(pin);
    }
    Some((node, package.join("bin/codebuddy"), pins))
}

// nvm-windows places its active Node version behind a directory link.
// Register only the resolved, independently pinned fixed system location.
fn system_node_root(root: &Path, selected: &Path) -> bool {
    if selected == root.join("nodejs") {
        return true;
    }
    if selected.parent() != Some(root.join("nvm").as_path()) {
        return false;
    }
    let Some(version) = selected
        .file_name()
        .and_then(|name| name.to_str())
        .and_then(|v| v.strip_prefix('v'))
    else {
        return false;
    };
    let mut parts = version.split('.');
    (0..3).all(|_| {
        parts
            .next()
            .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
    }) && parts.next().is_none()
}

fn package_pin(engine: Engine, path: &Path) -> Option<Pinned> {
    if let Some(pin) = Pinned::open(path) {
        return Some(pin);
    }
    if engine != Engine::Claude || !path.ends_with("@anthropic-ai/claude-code/bin/claude.exe") {
        return None;
    }
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => return None,
    };
    let peer = path.parent()?.parent()?.join(format!(
        "node_modules/@anthropic-ai/claude-code-win32-{arch}/claude.exe"
    ));
    Pinned::package_pair(path, &peer)
}

fn package_files(engine: Engine, packages: &Path) -> Vec<PathBuf> {
    let (arch, target) = match std::env::consts::ARCH {
        "x86_64" => ("x64", "x86_64-pc-windows-msvc"),
        "aarch64" => ("arm64", "aarch64-pc-windows-msvc"),
        _ => return Vec::new(),
    };
    match engine {
        Engine::Codex => {
            let package = format!("@openai/codex-win32-{arch}/vendor/{target}/bin/codex.exe");
            vec![
                packages.join("@openai/codex/node_modules").join(&package),
                packages.join(package),
            ]
        }
        Engine::Claude => vec![
            packages.join("@anthropic-ai/claude-code/bin/claude.exe"),
            packages.join(format!("@anthropic-ai/claude-code-win32-{arch}/claude.exe")),
        ],
    }
}

pub(super) fn resolve(
    engine: Engine,
    profile: &Path,
    managed: &[(String, PathBuf)],
) -> Option<(PathBuf, Pinned)> {
    if let Some(program) = engine.select_program(profile, managed, |path| {
        let pin = Pinned::open(path)?;
        let (publisher, original) = signature::identity(path, &pin.file)?;
        Some((publisher, original, pin))
    }) {
        return Some(program);
    }
    // Some signed npm distributions omit the OriginalFilename resource.
    // Only consider their exact vendor package layout and verified publisher.
    let roots = [
        Some(profile.join("AppData/Roaming/npm/node_modules")),
        system_packages(),
    ];
    let mut verified = roots
        .into_iter()
        .flatten()
        .flat_map(|root| package_files(engine, &root))
        .filter_map(|path| {
            let pin = package_pin(engine, &path)?;
            let (publisher, original) = signature::signed_file(&path, &pin.file)?;
            let name = original.as_deref().unwrap_or(path.file_name()?.to_str()?);
            engine.signed_by(&publisher, name).then_some((path, pin))
        });
    let program = verified.next()?;
    verified.next().is_none().then_some(program)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_accepts_the_active_node_installation_in_system_programs() {
        let root = Path::new("programs");
        for suffix in ["nodejs", "nvm/v24.11.1"] {
            assert!(system_node_root(root, &root.join(suffix)));
        }
        for suffix in [
            "nvm/active",
            "nvm/v1.2",
            "nvm/v1.2.3/bin",
            "nvm/v.1.2",
            "nvm/v1.2.3.4",
            "other/v1.2.3",
        ] {
            assert!(!system_node_root(root, &root.join(suffix)));
        }
        assert!(!system_node_root(root, Path::new("elsewhere/nvm/v1.2.3")));
    }

    #[test]
    fn a_pinned_package_pair_requires_both_exact_links_and_no_other_name() {
        let dir = tempfile::tempdir().unwrap();
        let executable = dir.path().join("launcher.exe");
        let native = dir.path().join("provider.exe");
        std::fs::write(&executable, b"fixture").unwrap();
        std::fs::hard_link(&executable, &native).unwrap();
        assert!(Pinned::open(&executable).is_none());
        assert!(Pinned::package_pair(&executable, &executable).is_none());
        assert!(Pinned::package_pair(&executable, &native).is_some());
        std::fs::hard_link(&native, dir.path().join("third.exe")).unwrap();
        assert!(Pinned::package_pair(&executable, &native).is_none());
    }

    #[test]
    #[ignore = "requires both signed native programs installed under system Node"]
    fn verify_installed_programs_without_starting_a_provider() {
        let root = system_packages().expect("system Node installation");
        for engine in [Engine::Claude, Engine::Codex] {
            let candidates = package_files(engine, &root);
            let verified = candidates
                .iter()
                .filter(|path| {
                    package_pin(engine, path)
                        .and_then(|pin| signature::signed_file(path, &pin.file))
                        .is_some_and(|(publisher, original)| {
                            engine.signed_by(
                                &publisher,
                                original.as_deref().unwrap_or(engine.program()),
                            )
                        })
                })
                .count();
            assert_eq!(verified, 1, "{}", engine.id());
        }
    }

    #[test]
    #[ignore = "requires signed Google CLI, system Node and a verified WorkBuddy Code package"]
    fn verify_native_acp_programs_without_launching_or_granting_access() {
        let profile = PathBuf::from(std::env::var_os("USERPROFILE").unwrap());
        assert!(antigravity(&profile).is_some(), "Google CLI verification");
        assert!(workbuddy().is_some(), "WorkBuddy Code verification");
    }

    #[test]
    fn only_native_vendor_package_programs_are_candidates() {
        let root = Path::new("fixture/node_modules");
        for engine in [Engine::Claude, Engine::Codex] {
            for path in package_files(engine, root) {
                assert!(path.starts_with(root));
                assert_eq!(path.file_name().unwrap(), engine.program());
                assert!(path
                    .components()
                    .all(|p| p != std::path::Component::ParentDir));
            }
        }
    }
}
