use std::{env, fs, path::PathBuf};

fn main() {
    let manifest_dir =
        PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("manifest directory"));
    let desktop_root = PathBuf::from(
        env::var_os("DCC_MCP_DESKTOP_ROOT")
            .expect("DCC_MCP_DESKTOP_ROOT must name the dcc-mcp-desktop checkout"),
    );
    let source_path = desktop_root.join("src-tauri/src/cuemesh.rs");
    println!("cargo:rerun-if-env-changed=DCC_MCP_DESKTOP_ROOT");
    println!("cargo:rerun-if-changed={}", source_path.display());
    println!(
        "cargo:rerun-if-changed={}",
        manifest_dir.join("build.rs").display()
    );
    let source = fs::read_to_string(&source_path).expect("read Desktop CueMesh request bridge");

    // The headless fixture exercises the production request mapping. Tauri's
    // command wrapping and the desktop-only consent UI are not part of the HTTP
    // contract and cannot be constructed without an application runtime.
    let ui_tail = source
        .find("#[tauri::command]\npub fn open_workbuddy_consent")
        .or_else(|| source.find("#[tauri::command]\r\npub fn open_workbuddy_consent"))
        .expect("Desktop request bridge UI tail marker");
    let generated = source[..ui_tail]
        .replace("#[tauri::command]\r\n", "")
        .replace("#[tauri::command]\n", "");

    let output = PathBuf::from(env::var_os("OUT_DIR").expect("build output directory"))
        .join("desktop_cuemesh.rs");
    fs::write(output, generated).expect("write generated Desktop request bridge");
}
