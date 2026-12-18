//! Opt-in, stdout-only tracing. Only the closed enums below reach the writer.
use super::{Mode, Page};
use std::{
    io::Write,
    sync::Mutex,
    time::{Duration, Instant},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Stage {
    Started,
    LaunchOffered,
    AwaitingRecheck,
    Binding,
    Workspace,
    Bot,
    Locating,
    EnterRequested,
    EnterConfirmed,
    FrameChecking,
    FrameConfirmed,
    FrameGeometryChanged,
    FrameGenerationChanged,
    ForegroundLost,
    AutoStarting,
    AutoStartFailed,
    AutoBound,
    AutoBindingMismatch,
    AutoObserving,
    AutoObservationFailed,
    AutoObserved,
    AutoConfirming,
    AutoConfirmFailed,
    AutoConfirmed,
    AutoPresenting,
    AutoPresentationFailed,
    AutoOpening,
    AutoOpenFailed,
    AutoReleased,
    ClearedForLookup,
    ArrowInvalidated,
    TargetUnavailable,
    Navigation,
    PendingConsent,
    CuePainted,
    CueProven,
    CueWithdrawn,
    Missing,
    WorkbenchUnconfirmed,
    WorkbenchProbe,
    WorkbenchCandidate,
    WorkbenchLookup,
    RailLookup,
    WorkbenchHighlighted,
    WorkbenchDelivered,
    AreaSelection,
    AreaAmbiguous,
    RegionRefused,
    OcrUnavailable,
    AutoWorkbench,
    ShellGeometry,
    RootStructure,
    StartupFailed,
    ProtectionUnavailable,
    ProtocolMismatch,
    TransportFailed,
    ProviderGeometryChanged,
    ProviderFocusLost,
    AutoArea,
    AutoCards,
    AutoAccessibility,
    AutoChild,
    AutoHostHidden,
    AutoOccluded,
    InputActive,
    AutoMissing,
    AutoAmbiguous,
    AutoSensitive,
    AutoTimeout,
    AutoTarget,
    AutoInstallation,
    CueUnavailable,
    AutoExpired,
    AreaCancelled,
    AreaExpired,
    ResumeSelected,
    HintOnly,
    Marked,
    Dispatched,
    OutcomeUnknown,
    WaitingHuman,
    AwaitingVerification,
    Verified,
    Unverified,
    Cancelled,
    Expired,
    Stale,
    Hidden,
    Restored,
    Refused,
    Unavailable,
    CleanupUnconfirmed,
    AuthorizationDenied,
    Timeout,
    TargetChanged,
    ProfileMismatch,
}

impl Stage {
    pub(super) fn failure(reason: &str) -> Self {
        match reason {
            "navigationRefused" | "guideRefused" => Self::Refused,
            "regionRefused" => Self::RegionRefused,
            "autoRefused" => Self::Refused,
            "autoExpired" => Self::AutoExpired,
            "cueUnavailable" => Self::CueUnavailable,
            "autoWorkbench" => Self::AutoWorkbench,
            "autoShellGeometry" => Self::ShellGeometry,
            "autoRootStructure" => Self::RootStructure,
            "protection" => Self::ProtectionUnavailable,
            "protocol" => Self::ProtocolMismatch,
            "transport" => Self::TransportFailed,
            "grantFailed" => Self::StartupFailed,
            "autoGeometryChanged" => Self::ProviderGeometryChanged,
            "autoFocusLost" => Self::ProviderFocusLost,
            "autoArea" => Self::AutoArea,
            "autoCards" => Self::AutoCards,
            "autoAccessibility" => Self::AutoAccessibility,
            "autoChild" => Self::AutoChild,
            "autoHostHidden" => Self::AutoHostHidden,
            "autoOccluded" => Self::AutoOccluded,
            "autoInputActive" => Self::InputActive,
            "autoMissing" => Self::AutoMissing,
            "autoAmbiguous" => Self::AutoAmbiguous,
            "autoSensitive" => Self::AutoSensitive,
            "autoTimeout" => Self::AutoTimeout,
            "autoTarget" => Self::AutoTarget,
            "autoInstallation" => Self::AutoInstallation,

            "ocrUnavailable" => Self::OcrUnavailable,
            "denied" => Self::AuthorizationDenied,
            "grantTimeout" | "navigationTimeout" => Self::Timeout,
            "profileMismatch" => Self::ProfileMismatch,
            "changed" => Self::TargetChanged,
            "targetUnavailable" => Self::TargetUnavailable,
            "focus" => Self::ForegroundLost,
            "interrupted" => Self::Cancelled,
            "expired" => Self::Expired,
            "cleanup" => Self::CleanupUnconfirmed,
            "uncertain" => Self::OutcomeUnknown,
            _ => Self::Unavailable,
        }
    }
}

struct Clock {
    start: Instant,
    last: Option<Stage>,
    step: Option<usize>,
}
static TRACE: Mutex<Option<Clock>> = Mutex::new(None);

fn line(stage: Stage, elapsed: Duration) -> String {
    format!("guide status={stage:?} elapsed_ms={}", elapsed.as_millis())
}

pub(super) fn enabled() -> bool {
    std::env::var("DCC_BUDDY_GUIDE_DIAGNOSTICS").as_deref() == Ok("1")
}

pub(crate) fn start() {
    if !enabled() {
        return;
    }
    if let Ok(mut slot) = TRACE.lock() {
        *slot = Some(Clock {
            start: Instant::now(),
            last: None,
            step: None,
        });
    }
    record(Stage::Started)
}

fn write(clock: &mut Clock, stage: Stage) {
    if matches!(clock.last, Some(Stage::Expired | Stage::Verified)) || clock.last == Some(stage) {
        return;
    }
    clock.last = Some(stage);
    let _ = writeln!(
        std::io::stdout().lock(),
        "{}",
        line(stage, clock.start.elapsed())
    );
}
pub(crate) fn record(stage: Stage) {
    if let Ok(mut slot) = TRACE.lock() {
        if let Some(clock) = slot.as_mut() {
            write(clock, stage)
        }
    }
}
pub(super) fn page(page: &Page) {
    let Ok(mut slot) = TRACE.lock() else { return };
    let Some(clock) = slot.as_mut() else { return };
    if let Some(index) = page.step {
        if clock.step != page.step {
            clock.step = page.step;
            write(
                clock,
                if index == 0 {
                    Stage::Workspace
                } else {
                    Stage::Bot
                },
            );
        }
    }
    let next = match page.mode {
        Mode::Tracking => Stage::Locating,
        Mode::OfferLaunch => Stage::LaunchOffered,
        Mode::Recover => Stage::AwaitingRecheck,
        Mode::Bind | Mode::CanResume => Stage::Binding,
        Mode::ResumeChoice | Mode::AutoStart => Stage::ResumeSelected,
        Mode::AreaChoosing => Stage::AreaSelection,
        Mode::AreaMissing | Mode::AutoMissing => Stage::Missing,
        Mode::AreaAmbiguous => Stage::AreaAmbiguous,
        Mode::AutoAmbiguous => Stage::AutoAmbiguous,
        Mode::AreaExpired => Stage::AreaExpired,
        Mode::AreaCancelled => Stage::AreaCancelled,
        Mode::AreaMatched => Stage::HintOnly,
        Mode::Unconfirmed | Mode::CheckWorkbench => Stage::WorkbenchUnconfirmed,
        Mode::InputActive => Stage::InputActive,
        Mode::Navigating => Stage::Navigation,
        Mode::Delivered | Mode::Sent => Stage::Dispatched,
        Mode::Unknown => Stage::OutcomeUnknown,
        Mode::Matched => Stage::HintOnly,
        Mode::Missing => Stage::Missing,
        Mode::Stale => Stage::ArrowInvalidated,
        Mode::Return => Stage::WaitingHuman,
        _ => return,
    };
    write(clock, next)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn status_records_are_closed_and_never_include_provider_messages() {
        let stage = Stage::failure("untrusted detail 123");
        assert_eq!(
            line(stage, Duration::from_millis(42)),
            "guide status=Unavailable elapsed_ms=42"
        );
        assert_eq!(Stage::failure("navigationRefused"), Stage::Refused);
        assert_eq!(Stage::failure("navigationTimeout"), Stage::Timeout);
        assert_eq!(Stage::failure("regionRefused"), Stage::RegionRefused);
        assert_eq!(Stage::failure("ocrUnavailable"), Stage::OcrUnavailable);
        assert_ne!(Stage::Dispatched, Stage::Verified);
        assert_ne!(Stage::failure("grantFailed"), Stage::failure("denied"));
        assert_ne!(
            Stage::failure("changed"),
            Stage::failure("targetUnavailable")
        );
        assert_ne!(
            Stage::failure("autoGeometryChanged"),
            Stage::failure("autoShellGeometry")
        );
        assert_ne!(Stage::failure("focus"), Stage::failure("autoFocusLost"));
        assert_ne!(
            Stage::failure("autoInputActive"),
            Stage::failure("autoOccluded")
        );
    }
}
