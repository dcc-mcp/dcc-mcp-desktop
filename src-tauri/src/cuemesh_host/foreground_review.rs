//! DCC Buddy owns the embedded service. Ownership alone cannot attest a turn.

use cuemesh_server::AppState;

/// Apply the same restrictions to every embedded configuration, including LAN
/// and development. Neither the engine picker nor the WebView independently
/// proves the active thread, the direct gesture and the exact native launch.
/// Keep the allowlist empty and drop the sole request-binding handle here.
pub(super) fn protect(state: AppState) -> Result<AppState, String> {
    let (protected, _) = state
        .with_desktop_foreground_policy(&[])
        .map_err(|_| "Failed to protect DCC Buddy foreground policy".to_owned())?;
    Ok(protected)
}

#[cfg(test)]
mod tests;
