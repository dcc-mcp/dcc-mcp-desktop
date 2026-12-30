//! DCC Buddy owns the embedded service. Ownership alone cannot attest a turn.

use cuemesh_server::AppState;

#[cfg(windows)]
pub(crate) mod host;
#[cfg(windows)]
pub(crate) use host::{attach, Host};

/// Non-production, remote and unverifiable hosts install a deny-only guard.
pub(super) fn protect(state: AppState) -> Result<AppState, String> {
    let (protected, _) = state
        .with_desktop_foreground_policy(&[])
        .map_err(|_| "Failed to protect DCC Buddy foreground policy".to_owned())?;
    Ok(protected)
}

#[cfg(test)]
mod tests;
