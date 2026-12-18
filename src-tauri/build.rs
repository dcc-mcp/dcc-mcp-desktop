fn embedded_crate_version(crate_name: &str, fallback: &str) -> String {
    let lock_path = std::path::Path::new("Cargo.lock");
    let Ok(contents) = std::fs::read_to_string(lock_path) else {
        return fallback.to_string();
    };
    let needle = format!("name = \"{crate_name}\"");
    let mut lines = contents.lines();
    while let Some(line) = lines.next() {
        if line.trim() == needle {
            for next in lines.by_ref() {
                let trimmed = next.trim();
                if let Some(rest) = trimmed.strip_prefix("version = \"") {
                    if let Some(version) = rest.strip_suffix('"') {
                        return version.to_string();
                    }
                }
                if trimmed.starts_with("[[package]]") {
                    break;
                }
            }
        }
    }
    fallback.to_string()
}

fn main() {
    println!("cargo:rerun-if-changed=Cargo.lock");
    let cuemesh_version = embedded_crate_version("cuemesh-server", "0.12.0");
    println!("cargo:rustc-env=CUEMESH_EMBEDDED_VERSION={cuemesh_version}");
    tauri_build::build();
}
