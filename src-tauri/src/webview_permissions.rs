//! Auto-grant Microphone and Geolocation permissions in WebView2 for the
//! application's own trusted origins so voice dictation, live calls, and
//! location-aware features work out of the box without repetitive permission
//! popups. Third-party origins retain WebView2's default prompt behavior.

use tauri::{Runtime, WebviewWindow};

/// Returns true only for the desktop application's own local/tauri origins.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn is_trusted_app_origin(uri: &str) -> bool {
    let lower = uri.trim().to_ascii_lowercase();
    for exact in [
        "http://tauri.localhost",
        "https://tauri.localhost",
        "tauri://localhost",
    ] {
        if lower == exact
            || lower.starts_with(&format!("{exact}/"))
            || lower.starts_with(&format!("{exact}:"))
        {
            return true;
        }
    }
    for prefix in ["http://127.0.0.1:", "http://localhost:"] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            if rest.chars().next().is_some_and(|c| c.is_ascii_digit()) {
                return true;
            }
        }
    }
    false
}

#[cfg(target_os = "windows")]
pub fn install<R: Runtime>(window: &WebviewWindow<R>) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2PermissionRequestedEventArgs, ICoreWebView2Profile4,
        ICoreWebView2_13, COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION,
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    };
    use webview2_com::{PermissionRequestedEventHandler, SetPermissionStateCompletedHandler};
    use windows_core::{Interface, HSTRING, PWSTR};

    let _ = window.with_webview(|webview| unsafe {
        let controller = webview.controller();
        let Ok(core) = controller.CoreWebView2() else {
            return;
        };

        // 1. Proactively override any previously cached "Denied" permission in
        //    the WebView2 profile for our trusted local app origins.
        if let Ok(core13) = core.cast::<ICoreWebView2_13>() {
            if let Ok(profile) = core13.Profile() {
                if let Ok(profile4) = profile.cast::<ICoreWebView2Profile4>() {
                    for origin in [
                        "http://tauri.localhost",
                        "https://tauri.localhost",
                        "http://127.0.0.1:1420",
                        "http://localhost:1420",
                        "http://127.0.0.1:4173",
                        "http://localhost:4173",
                        "http://127.0.0.1:5173",
                        "http://localhost:5173",
                    ] {
                        let origin_h = HSTRING::from(origin);
                        for kind in [
                            COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
                            COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION,
                        ] {
                            let done =
                                SetPermissionStateCompletedHandler::create(Box::new(|_| Ok(())));
                            let _ = profile4.SetPermissionState(
                                kind,
                                &origin_h,
                                COREWEBVIEW2_PERMISSION_STATE_ALLOW,
                                &done,
                            );
                        }
                    }
                }
            }
        }

        // 2. Also auto-allow fresh runtime permission prompts for trusted app origins.
        let mut token = 0i64;
        let handler = PermissionRequestedEventHandler::create(Box::new(
            move |_sender: Option<ICoreWebView2>,
                  args: Option<ICoreWebView2PermissionRequestedEventArgs>| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut kind = Default::default();
                if args.PermissionKind(&mut kind).is_err() {
                    return Ok(());
                }
                if kind != COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                    && kind != COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION
                {
                    return Ok(());
                }
                let mut uri_ptr = PWSTR::null();
                if args.Uri(&mut uri_ptr).is_ok() && !uri_ptr.is_null() {
                    if let Ok(uri) = uri_ptr.to_string() {
                        if is_trusted_app_origin(&uri) {
                            let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW);
                        }
                    }
                }
                Ok(())
            },
        ));
        let _ = core.add_PermissionRequested(&handler, &mut token);
    });
}

#[cfg(not(target_os = "windows"))]
pub fn install<R: Runtime>(_window: &WebviewWindow<R>) {}

#[cfg(test)]
mod tests {
    use super::is_trusted_app_origin;

    #[test]
    fn allows_only_trusted_app_origins() {
        assert!(is_trusted_app_origin("http://tauri.localhost/index.html"));
        assert!(is_trusted_app_origin("https://tauri.localhost/"));
        assert!(is_trusted_app_origin("http://127.0.0.1:1420/"));
        assert!(is_trusted_app_origin("http://localhost:1420/"));
        assert!(is_trusted_app_origin("http://127.0.0.1:4173/"));
        assert!(is_trusted_app_origin("http://localhost:5173/"));
        assert!(!is_trusted_app_origin("https://evil.example.com/"));
        assert!(!is_trusted_app_origin("https://tauri.localhost.evil.com/"));
        assert!(!is_trusted_app_origin(""));
    }
}
