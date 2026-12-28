//! Test-binary only. Run one case per process via scripts/viewport-benchmark.mjs.
//! The default synthetic test never starts Tauri, a listener, or a window capture.
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use windows_sys::Win32::Foundation::{FILETIME, HANDLE};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};

use super::{jpeg, mjpeg_client, DccLiveFramePayload, FrameRead, WgcFrameSlot};

mod live;
mod synthetic;
pub(super) use live::{allow_stream, allowed, buddy_fixture, record};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Case {
    path: String,
    fixture: String,
    #[serde(default)]
    buddy_fixture: bool,
    width: u32,
    fps: u32,
    warmup: usize,
    samples: usize,
}

impl Case {
    fn read() -> Self {
        let case: Self = serde_json::from_str(&std::env::var("DCC_BUDDY_VIEWPORT_CASE").unwrap())
            .expect("invalid viewport benchmark case");
        assert!((1..=60).contains(&case.fps));
        assert!((300..=1440).contains(&case.width));
        assert!((1..=120).contains(&case.warmup) && (1..=1800).contains(&case.samples));
        case
    }

    fn count(&self) -> usize {
        self.warmup + self.samples
    }

    fn quality(&self) -> u8 {
        if self.path == "frame" && self.width <= 680 {
            72
        } else {
            jpeg::stream_quality(self.width as i32)
        }
    }
}

fn ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}

fn cpu_ms(process: HANDLE) -> f64 {
    let (mut created, mut exited, mut kernel, mut user) = (
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
    );
    // SAFETY: the caller owns the process handle or uses the current-process pseudo handle.
    let ok = unsafe { GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user) };
    assert_ne!(ok, 0, "process CPU sample failed");
    let ticks = |t: FILETIME| (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime);
    (ticks(kernel) + ticks(user)) as f64 / 10_000.0
}

pub(super) struct Sample {
    backend: &'static str,
    capture: Instant,
    ready: Instant,
    encoded: Instant,
    jpeg_bytes: usize,
}

impl Sample {
    pub(super) fn new(
        backend: &'static str,
        capture: Instant,
        ready: Instant,
        jpeg_bytes: usize,
    ) -> Self {
        Self {
            backend,
            capture,
            ready,
            encoded: Instant::now(),
            jpeg_bytes,
        }
    }

    fn sending(self, origin: Instant, processes: &[OwnedHandle]) -> Native {
        let cpu_ms = cpu_ms(unsafe { GetCurrentProcess() });
        let webview_cpu_ms = processes
            .iter()
            .map(|p| self::cpu_ms(p.as_raw_handle()))
            .sum();
        let sent = Instant::now();
        Native {
            backend: self.backend,
            capture_ms: ms(self.ready - self.capture),
            encode_ms: ms(self.encoded - self.ready),
            queue_ms: ms(sent - self.encoded),
            sent_ms: ms(sent - origin),
            jpeg_bytes: self.jpeg_bytes,
            cpu_ms,
            webview_cpu_ms,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Native {
    backend: &'static str,
    capture_ms: f64,
    encode_ms: f64,
    queue_ms: f64,
    sent_ms: f64,
    jpeg_bytes: usize,
    cpu_ms: f64,
    webview_cpu_ms: f64,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Decoded {
    received_ms: f64,
    decoded_ms: f64,
    width: u32,
    height: u32,
    jpeg_bytes: usize,
    payload_bytes: usize,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Reader {
    clock_error_ms: f64,
    frames: Vec<Decoded>,
}

fn emit(case: &Case, native: &[Native], reader: &Reader, copy_ms: &[f64]) {
    assert_eq!(reader.frames.len(), case.count());
    assert!(native.len() >= case.count());
    // Do not include the command arguments, frame URLs, window metadata or pixels.
    let report = serde_json::json!({
        "quality": case.quality(), "native": &native[..case.count()], "reader": reader,
        "copyMs": copy_ms,
    });
    println!("VIEWPORT_BENCHMARK {report}");
}

#[test]
#[ignore = "explicit synthetic release benchmark"]
fn pixels() {
    let case = Case::read();
    assert!(!case.buddy_fixture);
    assert!(matches!(case.fixture.as_str(), "grid" | "detail"));
    assert!(matches!(case.path.as_str(), "wgc" | "gdi" | "frame"));
    synthetic::measure(&case);
}

#[test]
#[ignore = "requires a DCC-CUA authorized Windows fixture and StageCut"]
fn window() {
    let case = Case::read();
    assert_eq!(case.fixture, "live");
    assert!(matches!(case.path.as_str(), "mjpeg" | "frame"));
    live::measure(case);
}
