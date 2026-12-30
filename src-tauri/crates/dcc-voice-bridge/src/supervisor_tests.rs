//! No devices, child processes, sockets, model files or persisted state.
use super::*;
use std::collections::VecDeque;
use std::sync::atomic::AtomicUsize;
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::thread;

const WAIT: Duration = Duration::from_secs(5);

struct FakeChild {
    alive: Arc<AtomicBool>,
    retired: Arc<AtomicUsize>,
}

impl BridgeChild for FakeChild {
    fn is_alive(&mut self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }
}

impl Drop for FakeChild {
    fn drop(&mut self) {
        self.alive.store(false, Ordering::SeqCst);
        self.retired.fetch_add(1, Ordering::SeqCst);
    }
}

// Stop a synthetic operation at a deterministic boundary without holding the fake's lock.
struct Gate {
    entered: SyncSender<()>,
    resume: Receiver<()>,
}

fn pause(slot: &Mutex<Option<Gate>>) -> (Receiver<()>, SyncSender<()>) {
    let (entered, started) = mpsc::sync_channel(1);
    let (release, resume) = mpsc::sync_channel(1);
    *slot.lock().unwrap() = Some(Gate { entered, resume });
    (started, release)
}

fn wait_if_paused(slot: &Mutex<Option<Gate>>) {
    let gate = slot.lock().unwrap().take();
    if let Some(gate) = gate {
        gate.entered.send(()).unwrap();
        gate.resume.recv_timeout(WAIT).unwrap();
    }
}

#[derive(Default)]
struct FakeIo {
    launches: Mutex<Vec<(PathBuf, String)>>,
    children: Mutex<Vec<Arc<AtomicBool>>>,
    retired: Arc<AtomicUsize>,
    fail_launch: AtomicBool,
    probes: Mutex<VecDeque<BridgeResult<Option<BridgeHealthResponse>>>>,
    health_gate: Mutex<Option<Gate>>,
    send_gate: Mutex<Option<Gate>>,
    transcription_gate: Mutex<Option<Gate>>,
    destinations: Mutex<Vec<String>>,
}

fn healthy(variant: &str) -> BridgeHealthResponse {
    BridgeHealthResponse {
        ready: true,
        state: "ready".into(),
        variant: variant.into(),
        avx2_fallback_used: false,
        last_error: None,
    }
}

impl BridgeIo for Arc<FakeIo> {
    fn launch(
        &self,
        config: &LaunchConfig,
        current: &dyn Fn() -> bool,
    ) -> BridgeResult<RunningBridge> {
        if !current() {
            return Err(SUPERSEDED);
        }
        if self.fail_launch.load(Ordering::SeqCst) {
            return Err("synthetic launch failure");
        }
        let mut launches = self.launches.lock().unwrap();
        launches.push((config.model_path.clone(), config.variant.clone()));
        let alive = Arc::new(AtomicBool::new(true));
        self.children.lock().unwrap().push(alive.clone());
        Ok(RunningBridge {
            child: Box::new(FakeChild {
                alive,
                retired: self.retired.clone(),
            }),
            endpoint: (launches.len() - 1).to_string(),
        })
    }

    fn health(&self, endpoint: &str) -> BridgeResult<Option<BridgeHealthResponse>> {
        let response = self.probes.lock().unwrap().pop_front();
        wait_if_paused(&self.health_gate);
        response.unwrap_or_else(|| {
            let launches = self.launches.lock().unwrap();
            Ok(Some(healthy(
                &launches[endpoint.parse::<usize>().unwrap()].1,
            )))
        })
    }

    fn transcribe(
        &self,
        endpoint: &str,
        _wav: Vec<u8>,
        _language: Option<&str>,
        current: &dyn Fn() -> bool,
    ) -> BridgeResult<BridgeTranscribeResponse> {
        wait_if_paused(&self.send_gate);
        if !current() {
            return Err(SUPERSEDED);
        }
        self.destinations.lock().unwrap().push(endpoint.into());
        wait_if_paused(&self.transcription_gate);
        let launches = self.launches.lock().unwrap();
        let (model, variant) = &launches[endpoint.parse::<usize>().unwrap()];
        Ok(BridgeTranscribeResponse {
            text: model.to_string_lossy().into_owned(),
            variant: variant.clone(),
            filtered_silence: false,
            elapsed_ms: 0,
        })
    }
}

fn fixture() -> (Arc<VoiceBridgeSupervisor>, Arc<FakeIo>) {
    let io = Arc::new(FakeIo::default());
    let supervisor = VoiceBridgeSupervisor::with_io(Box::new(io.clone()));
    (Arc::new(supervisor), io)
}

fn start(supervisor: &VoiceBridgeSupervisor, model: &str, variant: &str) -> Result<String, String> {
    supervisor.ensure_started(
        Path::new("primary"),
        Some(Path::new("fallback")),
        Path::new(model),
        Path::new("state"),
        variant,
    )
}

#[test]
fn model_switch_does_not_reuse_a_live_engine() {
    let (supervisor, io) = fixture();
    let a = start(&supervisor, "one/model.bin", "avx2").unwrap();
    assert_eq!(start(&supervisor, "one/model.bin", "avx2").unwrap(), a);
    let b = start(&supervisor, "two/model.bin", "avx2").unwrap();
    assert_ne!(a, b);
    assert_eq!(io.retired.load(Ordering::SeqCst), 1);
    assert_eq!(
        supervisor.transcribe_wav(vec![], None).unwrap().text,
        "two/model.bin"
    );
    assert_eq!(*io.destinations.lock().unwrap(), vec![b]);
}

#[test]
fn requested_variant_is_part_of_the_selection() {
    let (supervisor, io) = fixture();
    let avx = start(&supervisor, "model", "avx2").unwrap();
    let plain = start(&supervisor, "model", "no-avx2").unwrap();
    assert_ne!(avx, plain);
    assert_eq!(supervisor.status().variant.as_deref(), Some("no-avx2"));
    assert_eq!(io.launches.lock().unwrap().len(), 2);
}

#[test]
fn every_launch_input_partitions_reuse_without_opening_any_file() {
    let (supervisor, io) = fixture();
    for (index, (primary, fallback, state)) in [
        ("p1", Some("f1"), "s1"),
        ("p2", Some("f1"), "s1"),
        ("p2", Some("f2"), "s1"),
        ("p2", None, "s1"),
        ("p2", None, "s2"),
    ]
    .into_iter()
    .enumerate()
    {
        for _ in 0..2 {
            let endpoint = supervisor
                .ensure_started(
                    Path::new(primary),
                    fallback.map(Path::new),
                    Path::new("model"),
                    Path::new(state),
                    "default",
                )
                .unwrap();
            assert_eq!(endpoint, index.to_string());
        }
    }
    assert_eq!(io.retired.load(Ordering::SeqCst), 4);
    io.children
        .lock()
        .unwrap()
        .last()
        .unwrap()
        .store(false, Ordering::SeqCst);
    assert!(!supervisor.status().running);
    assert_eq!(
        supervisor
            .ensure_started(
                Path::new("p2"),
                None,
                Path::new("model"),
                Path::new("s2"),
                "default",
            )
            .unwrap(),
        "5"
    );
}

#[test]
fn legitimate_cpu_fallback_does_not_change_the_requested_selection() {
    let (supervisor, io) = fixture();
    let fallback = BridgeHealthResponse {
        avx2_fallback_used: true,
        ..healthy("no-avx2")
    };
    io.probes
        .lock()
        .unwrap()
        .extend([Ok(Some(fallback.clone())), Ok(Some(fallback.clone()))]);
    let first = start(&supervisor, "model", "avx2").unwrap();
    assert!(supervisor.status().avx2_fallback_used);
    assert_eq!(start(&supervisor, "model", "avx2").unwrap(), first);
    assert_ne!(start(&supervisor, "model", "no-avx2").unwrap(), first);
    io.probes.lock().unwrap().push_back(Ok(Some(fallback)));
    assert!(supervisor
        .ensure_started(
            Path::new("primary"),
            None,
            Path::new("model"),
            Path::new("state"),
            "avx2",
        )
        .is_err());
    assert!(!supervisor.status().ready);
}

#[test]
fn switch_failures_do_not_restore_the_previous_model_or_leak_its_data() {
    let (supervisor, io) = fixture();
    start(&supervisor, "old-private", "avx2").unwrap();
    io.fail_launch.store(true, Ordering::SeqCst);
    assert!(start(&supervisor, "new-private", "avx2").is_err());
    assert_eq!(io.retired.load(Ordering::SeqCst), 1);
    let failed = supervisor.status();
    assert!(!failed.ready && !failed.running && failed.endpoint.is_none());
    assert_eq!(failed.state, "error");
    assert!(!serde_json::to_string(&failed).unwrap().contains("private"));
    assert!(supervisor.transcribe_wav(vec![], None).is_err());
    io.fail_launch.store(false, Ordering::SeqCst);
    io.probes.lock().unwrap().push_back(Err(WARMUP_FAILED));
    assert!(start(&supervisor, "new-private", "avx2").is_err());
    assert_eq!(io.retired.load(Ordering::SeqCst), 2);
    assert!(supervisor.transcribe_wav(vec![], None).is_err());
    assert!(io.destinations.lock().unwrap().is_empty());
    assert_eq!(start(&supervisor, "new-private", "avx2").unwrap(), "2");
    assert!(supervisor.status().last_error.is_none());
}

#[test]
fn concurrent_same_selection_shares_bootstrap_and_publishes_only_after_ready() {
    let (supervisor, io) = fixture();
    start(&supervisor, "old", "avx2").unwrap();
    io.probes.lock().unwrap().push_back(Ok(None));
    let (entered, release) = pause(&io.health_gate);
    let s = supervisor.clone();
    let leader = thread::spawn(move || start(&s, "new", "avx2"));
    entered.recv_timeout(WAIT).unwrap();
    let pending = supervisor.status();
    assert!(!pending.ready && pending.endpoint.is_none());
    assert!(supervisor.transcribe_wav(vec![], None).is_err());
    assert_eq!(io.retired.load(Ordering::SeqCst), 1);
    let s = supervisor.clone();
    let follower = thread::spawn(move || start(&s, "new", "avx2"));
    release.send(()).unwrap();
    assert_eq!(leader.join().unwrap().unwrap(), "1");
    assert_eq!(follower.join().unwrap().unwrap(), "1");
    assert_eq!(io.launches.lock().unwrap().len(), 2);
    assert!(supervisor.status().ready);
    assert!(io.destinations.lock().unwrap().is_empty());
}

#[test]
fn stop_during_warmup_cannot_publish_or_resurrect_the_candidate() {
    let (supervisor, io) = fixture();
    let (entered, release) = pause(&io.health_gate);
    let s = supervisor.clone();
    let worker = thread::spawn(move || start(&s, "model", "avx2"));
    entered.recv_timeout(WAIT).unwrap();
    supervisor.stop();
    assert_eq!(supervisor.status().state, "idle");
    release.send(()).unwrap();
    assert_eq!(worker.join().unwrap().unwrap_err(), SUPERSEDED);
    assert_eq!(io.retired.load(Ordering::SeqCst), 1);
    assert!(supervisor.transcribe_wav(vec![], None).is_err());
    assert_eq!(start(&supervisor, "model", "avx2").unwrap(), "1");
    supervisor.stop();
    supervisor.stop();
    assert_eq!(io.retired.load(Ordering::SeqCst), 2);
}

#[test]
fn only_the_latest_request_can_finish_a_switch_during_warmup() {
    for outcome in [Ok(Some(healthy("avx2"))), Err(WARMUP_FAILED)] {
        let (supervisor, io) = fixture();
        io.probes.lock().unwrap().push_back(outcome);
        let (entered, release) = pause(&io.health_gate);
        let s = supervisor.clone();
        let a = thread::spawn(move || start(&s, "A", "avx2"));
        entered.recv_timeout(WAIT).unwrap();
        let s = supervisor.clone();
        let b = thread::spawn(move || start(&s, "B", "avx2"));
        let deadline = Instant::now() + WAIT;
        while !supervisor
            .state()
            .selected
            .as_ref()
            .is_some_and(|key| key.model_path == Path::new("B"))
        {
            assert!(Instant::now() < deadline, "new selection blocked on warmup");
            thread::yield_now();
        }
        assert!(supervisor.transcribe_wav(vec![], None).is_err());
        release.send(()).unwrap();
        assert_eq!(a.join().unwrap().unwrap_err(), SUPERSEDED);
        let current = b.join().unwrap().unwrap();
        assert_eq!(supervisor.status().endpoint, Some(current));
        assert_eq!(io.retired.load(Ordering::SeqCst), 1);
        assert_eq!(supervisor.transcribe_wav(vec![], None).unwrap().text, "B");
    }
}

#[test]
fn revoked_before_send_never_submits_to_either_engine() {
    let (supervisor, io) = fixture();
    start(&supervisor, "A", "avx2").unwrap();
    let (entered, release) = pause(&io.send_gate);
    let s = supervisor.clone();
    let worker = thread::spawn(move || s.transcribe_wav(vec![], None));
    entered.recv_timeout(WAIT).unwrap();
    supervisor.stop();
    start(&supervisor, "B", "avx2").unwrap();
    release.send(()).unwrap();
    assert_eq!(worker.join().unwrap().unwrap_err(), SUPERSEDED);
    assert!(io.destinations.lock().unwrap().is_empty());
}

#[test]
fn loss_of_readiness_prevents_reuse_until_a_fresh_launch() {
    let (supervisor, io) = fixture();
    let original = start(&supervisor, "A", "avx2").unwrap();
    io.probes.lock().unwrap().push_back(Ok(None));
    let status = supervisor.status();
    assert!(!status.ready && status.endpoint.is_none());
    assert!(supervisor.transcribe_wav(vec![], None).is_err());
    assert_ne!(original, start(&supervisor, "A", "avx2").unwrap());
    assert_eq!(io.retired.load(Ordering::SeqCst), 1);
}

#[test]
fn late_transcription_is_discarded_after_stop_or_a_b_a_without_replay() {
    for stop in [true, false] {
        let (supervisor, io) = fixture();
        start(&supervisor, "sensitive-A", "avx2").unwrap();
        let (entered, release) = pause(&io.transcription_gate);
        let s = supervisor.clone();
        let worker = thread::spawn(move || s.transcribe_wav(vec![], None));
        entered.recv_timeout(WAIT).unwrap();
        if stop {
            supervisor.stop();
        } else {
            start(&supervisor, "B", "avx2").unwrap();
            start(&supervisor, "sensitive-A", "avx2").unwrap();
        }
        release.send(()).unwrap();
        assert_eq!(worker.join().unwrap().unwrap_err(), SUPERSEDED);
        assert_eq!(*io.destinations.lock().unwrap(), ["0"]);
        if !stop {
            assert_eq!(
                supervisor.transcribe_wav(vec![], None).unwrap().text,
                "sensitive-A"
            );
            assert_eq!(*io.destinations.lock().unwrap(), ["0", "2"]);
        }
    }
}

#[test]
fn late_health_cannot_return_the_old_endpoint_or_revoke_its_replacement() {
    for response in [Ok(Some(healthy("avx2"))), Err(WARMUP_FAILED)] {
        let (supervisor, io) = fixture();
        start(&supervisor, "A", "avx2").unwrap();
        io.probes.lock().unwrap().push_back(response);
        let (entered, release) = pause(&io.health_gate);
        let s = supervisor.clone();
        let worker = thread::spawn(move || s.status());
        entered.recv_timeout(WAIT).unwrap();
        let new = start(&supervisor, "B", "other").unwrap();
        release.send(()).unwrap();
        let stale = worker.join().unwrap();
        assert!(!stale.ready && stale.endpoint.is_none() && stale.last_error.is_none());
        assert_eq!(supervisor.status().endpoint, Some(new));
    }
}

#[test]
fn failed_or_wrong_variant_health_never_authorizes_transcription() {
    let (supervisor, io) = fixture();
    let warming = BridgeHealthResponse {
        ready: false,
        state: "warming_up".into(),
        ..healthy("avx2")
    };
    assert!(checked_health(503, warming.clone()).unwrap().is_none());
    assert!(checked_health(200, warming).is_err());
    assert!(checked_health(503, healthy("avx2")).is_err());
    assert!(checked_health(200, healthy("avx2")).unwrap().is_some());
    let bad = BridgeHealthResponse {
        last_error: Some("private".into()),
        ..healthy("avx2")
    };
    assert!(!checked_health(200, bad).unwrap_err().contains("private"));
    io.probes
        .lock()
        .unwrap()
        .push_back(Ok(Some(healthy("other"))));
    assert!(start(&supervisor, "A", "avx2").is_err());
    assert_eq!(io.retired.load(Ordering::SeqCst), 1);
    assert!(supervisor.transcribe_wav(vec![], None).is_err());
    start(&supervisor, "B", "avx2").unwrap();
    io.probes
        .lock()
        .unwrap()
        .push_back(Ok(Some(healthy("other"))));
    assert!(!supervisor.status().ready);
    assert!(supervisor.transcribe_wav(vec![], None).is_err());
    assert!(io.destinations.lock().unwrap().is_empty());
}

#[test]
fn expired_warmup_never_accepts_a_late_success() {
    let (supervisor, io) = fixture();
    let selection = Arc::new(LaunchConfig {
        primary_runtime: "primary".into(),
        fallback_runtime: None,
        model_path: "model".into(),
        state_path: "state".into(),
        variant: "default".into(),
    });
    supervisor.state().selected = Some(selection.clone());
    assert!(matches!(
        supervisor.launch_ready(&selection, Duration::ZERO),
        Err("voice bridge warmup timed out")
    ));
    assert_eq!(io.retired.load(Ordering::SeqCst), 1);
    assert!(supervisor.transcribe_wav(vec![], None).is_err());
    assert!(io.destinations.lock().unwrap().is_empty());
}

#[test]
fn child_exit_during_a_successful_probe_does_not_publish_its_endpoint() {
    let (supervisor, io) = fixture();
    let (entered, release) = pause(&io.health_gate);
    let s = supervisor.clone();
    let worker = thread::spawn(move || start(&s, "model", "avx2"));
    entered.recv_timeout(WAIT).unwrap();
    io.children.lock().unwrap()[0].store(false, Ordering::SeqCst);
    release.send(()).unwrap();
    assert!(worker.join().unwrap().is_err());
    assert_eq!(io.retired.load(Ordering::SeqCst), 1);
    let status = supervisor.status();
    assert!(!status.ready && !status.running && status.endpoint.is_none());
    assert_eq!(start(&supervisor, "model", "avx2").unwrap(), "1");
}

#[test]
fn misleading_ready_payloads_do_not_leak_or_authorize_any_input() {
    let (supervisor, io) = fixture();
    for invalid in [
        BridgeHealthResponse {
            ready: false,
            ..healthy("avx2")
        },
        BridgeHealthResponse {
            state: "warming_up".into(),
            ..healthy("avx2")
        },
        BridgeHealthResponse {
            last_error: Some("private".into()),
            ..healthy("avx2")
        },
        BridgeHealthResponse {
            avx2_fallback_used: true,
            ..healthy("avx2")
        },
        healthy("no-avx2"),
    ] {
        io.probes.lock().unwrap().push_back(Ok(Some(invalid)));
        assert_eq!(
            start(&supervisor, "private", "avx2").unwrap_err(),
            WARMUP_FAILED
        );
        let status = supervisor.status();
        assert_eq!(status.last_error.as_deref(), Some(WARMUP_FAILED));
        assert!(!status.ready && status.endpoint.is_none());
        assert!(supervisor.transcribe_wav(vec![], None).is_err());
    }
    assert!(io.destinations.lock().unwrap().is_empty());
    assert_eq!(io.retired.load(Ordering::SeqCst), 5);
}

#[test]
fn bootstrap_accepts_only_the_owned_process_and_one_loopback_path_segment() {
    let sample = "b".repeat(64);
    let make_line = |pid: u32, port: u16, secret: &str| {
        format!("{}\n", json!({"port":port,"pid":pid,"secret":secret}))
    };
    let good = make_line(42, 4100, &sample);
    assert_eq!(
        bootstrap_endpoint(good.as_bytes(), 42).unwrap(),
        format!("http://127.0.0.1:4100/{sample}")
    );
    for rejected in [
        make_line(1, 4100, &sample),
        make_line(42, 0, &sample),
        make_line(42, 4100, &"/".repeat(64)),
        make_line(42, 4100, "short"),
        good.trim().to_string(),
        "x".repeat(4097),
        String::new(),
    ] {
        assert_eq!(
            bootstrap_endpoint(rejected.as_bytes(), 42).unwrap_err(),
            "invalid voice bridge bootstrap"
        );
    }
}
