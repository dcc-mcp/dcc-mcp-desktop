//! Standalone thin local voice bridge sidecar binary (`dcc-voice-bridge`, #98).
//!
//! Supervised by DCC Buddy Desktop over a piped stdin handle:
//! - Binds strictly to `127.0.0.1:0` under a per-launch random secret URL path.
//! - Rejects missing secrets and untrusted `Origin` headers.
//! - Warms up the pinned local speech runtime before `/health` reports ready.
//! - Automatically falls back from AVX2 to non-AVX2 on Windows illegal instruction (`0xc000001d`).
//! - Terminates cleanly along with any active inference child when parent stdin closes.

use dcc_voice_bridge::{generate_secret_path, run_standalone_bridge, BridgeServerConfig};
use std::path::PathBuf;

fn resolve_default_dcc_buddy_home() -> PathBuf {
    for key in ["DCC_BUDDY_HOME", "DCC_BUDDY_DATA_DIR"] {
        if let Some(explicit) = std::env::var_os(key).filter(|v| !v.is_empty()) {
            return PathBuf::from(explicit);
        }
    }
    let home = if cfg!(windows) {
        std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))
    } else {
        std::env::var_os("HOME")
    };
    home.map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join(".dcc-buddy")
}

fn parse_args() -> Result<BridgeServerConfig, String> {
    let mut args = std::env::args().skip(1);
    let mut primary_runtime: Option<PathBuf> = None;
    let mut fallback_runtime: Option<PathBuf> = None;
    let mut model_path: Option<PathBuf> = None;
    let mut state_path: Option<PathBuf> = None;
    let mut variant = "avx2".to_owned();

    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--runtime" => {
                primary_runtime = args.next().map(PathBuf::from);
            }
            "--fallback-runtime" => {
                fallback_runtime = args.next().map(PathBuf::from);
            }
            "--model" => {
                model_path = args.next().map(PathBuf::from);
            }
            "--state-file" => {
                state_path = args.next().map(PathBuf::from);
            }
            "--variant" => {
                if let Some(v) = args.next() {
                    variant = v;
                }
            }
            "--version" => {
                println!("dcc-voice-bridge {}", env!("CARGO_PKG_VERSION"));
                std::process::exit(0);
            }
            other => {
                return Err(format!("unknown argument: {other}"));
            }
        }
    }

    Ok(BridgeServerConfig {
        primary_runtime: primary_runtime.ok_or_else(|| "--runtime is required".to_owned())?,
        fallback_runtime,
        model_path: model_path.ok_or_else(|| "--model is required".to_owned())?,
        state_path: state_path.unwrap_or_else(|| {
            resolve_default_dcc_buddy_home()
                .join("voice-runtimes")
                .join("voice-bridge-state.json")
        }),
        secret: generate_secret_path(),
        variant,
    })
}

fn main() {
    let config = match parse_args() {
        Ok(cfg) => cfg,
        Err(err) => {
            eprintln!("dcc-voice-bridge: {err}");
            std::process::exit(2);
        }
    };

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("failed to build tokio runtime for dcc-voice-bridge");

    if let Err(err) = rt.block_on(run_standalone_bridge(config)) {
        eprintln!("dcc-voice-bridge error: {err}");
        std::process::exit(1);
    }
}
