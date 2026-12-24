//! An optional single-purpose host for the same component used by the sidebar.
//! A session gets a fresh profile and only the three monitor commands.
//! In particular there is no access to the local viewport's input commands.
use crate::private_display;
use std::{path::PathBuf, time::Duration};
use tauri::utils::config::{AppDirectoriesOverride, AppDirectoryOverrides};
use tauri::{Manager, WebviewUrl, Wry};

fn monitor_configuration(instance: &str, grants: PathBuf) -> Result<PathBuf, &'static str> {
    if instance.len() != 32
        || !instance
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        || !grants.is_absolute()
        || grants.file_name().and_then(|name| name.to_str()) != Some("grants.json")
        || !grants.is_file()
    {
        return Err("Missing private monitor launch grant");
    }
    Ok(grants)
}

#[cfg(windows)]
fn reveal_passive(window: &tauri::WebviewWindow<Wry>) -> Result<(), Box<dyn std::error::Error>> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_BOTTOM, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
    };
    let hwnd = window.hwnd()?.0;
    // SAFETY: this is the newly constructed private viewer's own HWND. It
    // starts below existing windows and never requests keyboard focus.
    if unsafe {
        SetWindowPos(
            hwnd,
            HWND_BOTTOM,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
    } == 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

pub(super) fn run(mut context: tauri::Context<Wry>) -> Result<(), Box<dyn std::error::Error>> {
    let instance = std::env::var("DCC_BUDDY_VIRTUAL_MONITOR")?;
    let grants = monitor_configuration(
        &instance,
        PathBuf::from(
            std::env::var_os("DCC_BUDDY_PRIVATE_DISPLAY_GRANTS").ok_or("Missing monitor grant")?,
        ),
    )?;
    let passive = std::env::var("DCC_BUDDY_MONITOR_PASSIVE").as_deref() == Ok("1");
    let profile = tempfile::Builder::new()
        .prefix("dcc-buddy-monitor-")
        .tempdir()?;
    let config = &mut context.config_mut().app;
    config.app_directories_override =
        Some(AppDirectoriesOverride::Directories(AppDirectoryOverrides {
            local_data: Some(profile.path().join("monitor")),
            ..Default::default()
        }));
    config.windows.retain(|window| window.label == "main");
    let window = config.windows.first_mut().ok_or("Main window missing")?;
    window.title = "DCC Buddy · Virtual display".into();
    window.focus = false;
    window.focusable = !passive;
    window.skip_taskbar = passive;
    window.visible = false;
    window.decorations = true;
    window.width = 1024.;
    window.height = 864.;
    window.min_width = Some(340.);
    window.min_height = Some(350.);
    window.url = WebviewUrl::App(format!("index.html?window=monitor&session={instance}").into());
    let app = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            private_display::private_display_list,
            private_display::private_display_frame,
            private_display::private_display_control,
        ])
        .setup(move |app| {
            let view = app
                .get_webview_window("main")
                .ok_or("Monitor unavailable")?;
            if passive {
                #[cfg(windows)]
                {
                    // WebView2 can request focus after an accessibility invocation.
                    // Keep the passive viewer out of the focus and hit-test paths.
                    view.set_focusable(false)?;
                    view.set_ignore_cursor_events(true)?;
                    let owner = app.handle().clone();
                    view.on_window_event(move |event| {
                        if matches!(event, tauri::WindowEvent::Focused(true)) {
                            eprintln!("Passive monitor activated. Ending this viewer.");
                            owner.exit(2);
                        }
                    });
                    reveal_passive(&view)?;
                }
                #[cfg(not(windows))]
                return Err("Passive viewer is unavailable".into());
            } else {
                view.show()?;
            }
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let limit = std::time::Instant::now() + Duration::from_secs(3600);
                while grants.is_file() && std::time::Instant::now() < limit {
                    std::thread::sleep(Duration::from_millis(500));
                }
                handle.exit(0);
            });
            Ok(())
        })
        .build(context)?;
    app.run_return(|_, _| {});
    drop(profile);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn viewer_requires_an_exact_launch_identity_and_explicit_grant() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("grants.json");
        let id = "ba".repeat(16);
        assert!(monitor_configuration(&id, path.clone()).is_err());
        std::fs::write(&path, b"{}").unwrap();
        assert!(monitor_configuration(&id, path.clone()).is_ok());
        for bad in [
            "".to_owned(),
            "../".repeat(11),
            id.to_uppercase(),
            "x".repeat(32),
        ] {
            assert!(monitor_configuration(&bad, path.clone()).is_err());
        }
        assert!(monitor_configuration(&id, "grants.json".into()).is_err());
    }
}
