# DCC Buddy Windows viewport benchmark

[Issue #90](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/90) asks how much of a frame interval JPEG delivery costs. The runner exercises the existing codec and formats. Instrumentation, the live reader and its IPC commands are compiled only into the Windows Rust test executable. Retail builds keep the existing stream, fallback, targeting, quality and sizing rules.

## Finding from the Windows pixel baseline

**Keep both JPEG paths and the current defaults. Prioritize a live comparison that can remove JPEG encoding.** At 1080×608 and 60 FPS, encoding alone took a median 18.39–19.21 ms on the detailed fixture, above the 16.67 ms interval. Changing just the envelope or the base64 representation would leave that cost in place. Content matters. Median encode time on the grid was 11.91–12.41 ms.

Measured on 2026-12-27 UTC, Windows x64 build 26100, AMD Ryzen 9 9950X, 32 logical processors, Rust 1.98 release profile, `image` 0.25.10, base revision `509ee679` with the benchmark changes. This was a shared development machine. The following results are observations on two synthetic inputs, with no target window, HTTP server, Tauri IPC or WebView2 running in the measured cases.

Each row pools 540 samples from three runs of 180 measured frames after 12 warm-ups each. Durations are milliseconds. The first column identifies the pixel preparation and envelope. The JPEG path is the per-frame sum of encoding, transfer and decoding. The last column counts frames whose JPEG path exceeded 16.67 ms.

| Input and path | Prep p95 | Encode p50 / p95 | Pipe transfer p95 | Rust decode p95 | JPEG path p95 | Decoded FPS | CPU, one core | Over budget |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Grid, WGC-style stream | 2.46 | 12.41 / 13.42 | 0.22 | 3.88 | 17.40 | 55.0 | 96.8% | 126/540 |
| Grid, GDI-style stream | 1.09 | 11.91 / 13.25 | 0.21 | 3.81 | 17.10 | 58.0 | 92.5% | 65/540 |
| Grid, frame API | 2.02 | 11.99 / 13.19 | 0.73 | 3.91 | 17.69 | 55.5 | 95.6% | 187/540 |
| Detail, WGC-style stream | 2.45 | 19.21 / 20.68 | 0.43 | 5.69 | 26.49 | 38.7 | 99.5% | 540/540 |
| Detail, GDI-style stream | 1.03 | 18.39 / 19.97 | 0.33 | 5.36 | 25.51 | 41.7 | 98.9% | 540/540 |
| Detail, frame API | 2.23 | 18.70 / 20.56 | 1.56 | 5.85 | 27.45 | 37.9 | 99.3% | 540/540 |

The detailed WGC-style stream's JPEG path p95 was 26.11, 26.81 and 24.21 ms across the three passes. At the target rate its multipart payload would be 21.13 MiB/s and its data URL counterpart 28.17 MiB/s. Uncompressed 32-bit pixels would require 150.29 MiB/s. A single warm memory copy took a median 0.118–0.122 ms across the six cases. That result makes a bounded-buffer experiment worth testing. It gives no estimate for the full cost of presenting the pixels.

The full sweep added 3,600 frames across 60 cases. The table shows the range of JPEG path p95 over the two scenes and three paths, and the number of per-frame sums over the target interval. At 1080 wide and 30 FPS the worst p95 already used 88.5% of the interval before real capture or display. The smaller tile results describe one tile at a time.

| Requested width | Target FPS | JPEG path p95 range (ms) | Over budget |
| ---: | ---: | ---: | ---: |
| 1080 | 24 | 16.70–29.62 | 0/360 |
| 1080 | 30 | 16.74–29.50 | 0/360 |
| 1080 | 60 | 16.53–27.29 | 208/360 |
| 960 | 24 | 13.55–22.18 | 0/360 |
| 960 | 30 | 13.19–23.04 | 0/360 |
| 680 | 20 | 6.92–10.31 | 0/360 |
| 480 | 12 | 3.49–5.61 | 0/360 |
| 360 | 8 | 2.18–3.04 | 0/360 |
| 300 | 6 | 1.77–2.59 | 0/360 |
| 1440 | 60 | 27.95–49.47 | 360/360 |

Both measurements used input SHA-256 `e6e27065e30c2082d3f60b428b76d67de67f86ae6670e39c7fa87f783e74a103`. After adding the test-only opt-in for an isolated DCC Buddy window, a further 360 synthetic frames at 1080 wide and 60 FPS matched the previous geometry, backend, JPEG length and payload length frame by frame. Median encode times on the detailed input were 19.61–20.39 ms on that pass (input SHA-256 `fae59e52a098d9842cb5ec6b2cba4fb56a6da59475416b3e5ed1d3314b192a74`).

The synthetic baseline excludes live capture, loopback delivery and WebView2. The separate live measurements below cover those stages. Visible alignment, pause/resume, snip, quick capture and input remain separate interaction checks.

## Live Blender and WebView2 comparison

A separate run used one isolated Blender 5.2.3 LTS window on Windows x64 at 200% scale. A dedicated gateway advanced a 600-frame scene through the registered animation tool. Four corner markers, a changing frame counter and a rotating mesh stayed within the target. StageCut recorded only that window. The reader decoded a detached image in an isolated WebView2 environment. Its throughput measures completed decodes, not visible presentation FPS. The source received 4,119 confirmed frame changes over 100 seconds during the repeated comparison. The machine was shared, and recording adds overhead.

At a requested width of 1080 and 60 FPS, three alternating passes of 60 measured frames per path after six warm-ups produced these ranges.

| Path | Decoded FPS | Median capture ms | Median encode ms | Median WebView decode ms | JPEG path p95 ms | Native / WebView CPU, one core |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WGC MJPEG | 20.6–25.6 | 8.25–11.77 | 14.79–16.10 | 8.30–12.30 | 28.10–38.39 | 46.9–66.4% / 41.5–51.5% |
| Frame API | 7.9–10.9 | 64.62–84.18 | 14.54–16.52 | 5.80–11.20 | 31.34–46.02 | 44.8–46.6% / 20.7–23.8% |

All 360 measured JPEG paths exceeded 16.67 ms. The clock uncertainty was 1.07–1.37 ms. Of 180 MJPEG transfers, 109 were too short to separate from that uncertainty. At this resolution direct BGRA would move about 206 MiB/s at the requested rate. A shared-buffer prototype could remove JPEG encode and decode, but it must also account for resize, transfer and display. Optimizing only base64 cannot recover the frame API's capture time. Keep the current quality, dimensions and fallback order until an end-to-end alternative is measured.

The following independent sweep used every configured profile, 24 measured frames and three warm-ups per path. Durations are p95 milliseconds. CPU percentages are relative to one core. The final column is the count of transfers within clock uncertainty. The 300-pixel profile hits the existing 320-pixel minimum. The capture backends include different window borders, so decoded heights differ slightly.

| Width @ FPS | Path | Decoded size | FPS | Capture | Encode | Queue | Transfer | Decode | Native / WebView CPU % | Unresolved / 24 |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1080 @ 24 | mjpeg | 1080x835 | 15.8 | 31.9 | 20.0 | 40.1 | 1.1 | 11.7 | 32.8 / 38.9 | 24 |
| 1080 @ 24 | frame | 1080x831 | 10.7 | 70.0 | 17.2 | 0.1 | 7.0 | 7.3 | 49.6 / 30.7 | 0 |
| 1080 @ 30 | mjpeg | 1080x835 | 15.8 | 10.2 | 15.4 | 32.4 | 1.1 | 9.9 | 27.8 / 33.0 | 23 |
| 1080 @ 30 | frame | 1080x831 | 10.1 | 89.7 | 18.5 | 0.1 | 9.2 | 8.6 | 42.0 / 28.9 | 0 |
| 1080 @ 60 | mjpeg | 1080x835 | 30.7 | 13.3 | 15.3 | 16.2 | 1.6 | 10.3 | 55.9 / 41.9 | 14 |
| 1080 @ 60 | frame | 1080x831 | 11.7 | 67.4 | 15.2 | 0.1 | 6.8 | 6.9 | 54.4 / 24.5 | 0 |
| 960 @ 24 | mjpeg | 960x742 | 16.3 | 14.6 | 12.0 | 41.7 | 1.7 | 7.2 | 25.5 / 36.1 | 12 |
| 960 @ 24 | frame | 960x739 | 11.5 | 76.0 | 12.5 | 0.1 | 6.6 | 4.2 | 39.5 / 38.8 | 0 |
| 960 @ 30 | mjpeg | 960x742 | 16.6 | 5.1 | 12.3 | 32.3 | 1.2 | 6.5 | 27.0 / 34.5 | 20 |
| 960 @ 30 | frame | 960x739 | 12.8 | 86.8 | 12.5 | 0.1 | 6.2 | 4.0 | 40.8 / 31.6 | 0 |
| 680 @ 20 | mjpeg | 680x526 | 15.7 | 39.9 | 6.2 | 49.3 | 1.6 | 6.0 | 16.3 / 36.8 | 19 |
| 680 @ 20 | frame | 680x523 | 14.8 | 73.2 | 6.3 | 0.2 | 7.5 | 3.9 | 44.4 / 28.0 | 0 |
| 480 @ 12 | mjpeg | 480x371 | 10.6 | 6.0 | 3.2 | 81.7 | 1.1 | 4.2 | 4.2 / 18.0 | 21 |
| 480 @ 12 | frame | 480x369 | 11.6 | 64.0 | 3.3 | 0.1 | 7.6 | 1.7 | 19.6 / 24.2 | 0 |
| 360 @ 8 | mjpeg | 360x278 | 7.1 | 5.5 | 2.0 | 121.7 | 1.0 | 3.6 | 0.9 / 21.2 | 23 |
| 360 @ 8 | frame | 360x277 | 7.3 | 60.0 | 1.9 | 0.1 | 4.6 | 1.2 | 9.9 / 14.6 | 0 |
| 300 @ 6 | mjpeg | 320x247 | 5.3 | 5.1 | 1.6 | 154.2 | 0.9 | 3.2 | 0.7 / 9.4 | 23 |
| 300 @ 6 | frame | 320x246 | 5.9 | 57.0 | 1.5 | 0.1 | 3.5 | 1.2 | 9.6 / 13.9 | 0 |
| 1440 @ 60 | mjpeg | 1440x1113 | 29.5 | 6.6 | 24.3 | 16.8 | 1.7 | 11.2 | 61.3 / 30.6 | 21 |
| 1440 @ 60 | frame | 1440x1108 | 10.6 | 70.1 | 27.0 | 0.1 | 7.1 | 7.8 | 53.8 / 35.2 | 0 |

## Repeat the synthetic baseline

From the repository root on Windows with the project MSVC toolchain and WebView2 development dependencies installed, run the following commands.

```powershell
vx node --test tests/viewport-benchmark.test.mjs
vx node scripts/viewport-benchmark.mjs --width 1080 --fps 60 --samples 180 --warmup 12 --repeats 3
vx node scripts/viewport-benchmark.mjs
```

The first benchmark command focuses on the active single view. The second runs the full matrix. Cargo builds the locked release test executable once, using at most three jobs. No frontend build, bundled executable, user project, running host, display, socket or screenshot is needed for synthetic runs. The test binary runs only the named benchmark case in a fresh process. Use a dedicated `CARGO_TARGET_DIR` for a concurrent checkout.

The default output is a timestamped JSON file under `.audit-output/`. Use `--out` for a new file. Report data contains platform and CPU model, revision, configuration, summary statistics and one row per measured frame. The runner checks `inputSha256` over the measured sources and Cargo lockfile before the build and after the final sample. A change invalidates the run. No image data, stream URLs, window titles, PIDs or HWNDs are written to the report.

| Option | Default | Meaning |
| --- | --- | --- |
| `--width N --fps N` | Matrix below | One pair of requested width and target frames per second |
| `--fixture grid` or `--fixture detail` | Both | Deterministic 1920×1080 grid and shaded planes, with or without fixed-seed fine grain. Two alternating phases are generated outside timing. |
| `--path wgc`, `--path gdi` or `--path frame` | All three | RGBA resize and latest-frame slot, padded BGR and reusable stream buffers, or fresh BGR frame API buffers |
| `--warmup N` | 8 | Discarded frames per case, from 1 to 120 |
| `--samples N` | 60 | Measured frames per case, from 1 to 1800 |
| `--repeats N` | 1 | Independent repetitions, from 1 to 10, reversing path order on alternating passes |

| Use | Requested width | FPS | MJPEG quality | Frame API quality |
| --- | ---: | ---: | ---: | ---: |
| Single view | 1080 | 24, 30, 60 | 78 | 78 |
| Two tiles | 960 | 24, 30 | 78 | 78 |
| Four tiles | 680 | 20 | 70 | 72 |
| Eight tiles | 480 | 12 | 70 | 72 |
| Sixteen tiles | 360 | 8 | 70 | 72 |
| Twenty-four tiles | 300 → 320 | 6 | 70 | 72 |
| Native upper limit | 1440 | 60 | 78 | 78 |

The idle single view caps at 30 FPS. The wall uses the frame API. Each tile case measures one producer, with the MJPEG variant included for comparison. This does not simulate a wall of concurrent hosts. Native width is clamped to 320–1440 and capped at the source width. The report distinguishes requested width, the clamped limit and the decoded dimensions. A 1080-wide 16:9 source yields 1080×608.

## What a sample means

| Field | Synthetic | Authorized window |
| --- | --- | --- |
| `captureMs` | Pixel preparation only. WGC-style nearest-neighbour RGBA resize or padded BGR conversion from a pre-scaled top-down DIB. | From WGC callback entry through GPU buffer access, resize and RGB conversion, or from GDI capture entry through PrintWindow/BitBlt, stretching, readback and RGB conversion. Excludes target lookup and time before the callback. |
| `encodeMs` | Production RGB JPEG encoder | Same encoder at the same quality |
| `queueMs` | Latest-frame handoff where used, plus CPU sampling | Time from encode completion until sender timestamp, including WGC slot residence and instrumentation. Only the most recent pending JPEG and its own timing are sent. |
| `transferMs` | Actual multipart writes or base64, JSON serialization and parsing across an anonymous pipe to a second thread | From native send start to a complete part in the WebView2 fetch reader, or from before base64 conversion to the resolved Tauri frame command. Includes delivery, parsing, scheduling and any reader backlog. |
| `decodeMs` | Rust image decoder, including base64 decoding for the frame API | From receipt through detached `Image.decode()`, including Blob URL setup for MJPEG and data URL processing for fallback |
| `payloadBytes` | Multipart header + JPEG + trailer, or the complete ASCII data URL | Same counting rule. Excludes outer HTTP, JSON and IPC envelopes. |
| `cpuMs`, `webviewCpuMs` | Process kernel + user time across both threads, sampled at consecutive send starts | Native test process and processes enumerated in the isolated WebView2 environment at startup, sampled separately. Host DCC, recorder, any later-created browser processes and GPU execution are excluded. |

The synthetic consumer acknowledges each decode before the next frame. The schedule waits only the remaining frame budget. The synthetic transfer and decode columns are proxies for comparing payload costs. They cannot establish HTTP, Tauri, WebView2 or desktop rendering performance.

The live reader consumes the actual multipart endpoint and native frame command. It uses a fresh hidden WebView2 profile with background timer throttling disabled so decode completion can be timed for each part. The production `<img>` MJPEG loader does not expose a per-part decode callback. Fetch demultiplexing and separate Blob URLs add reader work and serial decoding can cause backlog. The fallback probe waits for both its usual polling delay and decode before polling again. These are decode-completion measurements. Presentation, input latency, repeated 4-second health polls and compositor work need separate observations.

- `jpegPathMs` sums encode, transfer and decode for each frame. `totalMs` adds capture and queue. Percentiles use nearest rank on these per-frame values. Compare against `1000 / fps`. Do not add independently computed percentiles. WGC may overlap stages on different frames.
- `decodedFps` uses actual decoder completion intervals. `nativeCpuPercent` and `webviewCpuPercent` divide accumulated CPU by actual sender elapsed time, including pacing. 100% equals one fully utilized logical processor. Windows CPU counters are coarse. Use aggregate CPU across long samples, never an individual tick as a stage CPU cost.
- The live reader estimates the clock offset from the shortest of 16 round trips before and after each case. `clockErrorMs` allows for half the larger of those two round trips, midpoint drift and timer precision. `observedTransferMs` retains signed deltas. Negative values within uncertainty are floored at zero for summaries. `unresolvedTransfers` counts samples too small to distinguish from that uncertainty. The runner rejects uncertainty above 2 ms, impossible ordering, incomplete runs, mismatched lengths and changing measured dimensions.
- `rawBgraMiBPerSecondAtTarget` is width × height × 4 × target FPS in MiB/s. After the timed synthetic run, `reference.warmCopyMs` times one same-process copy between two reused buffers of this pixel size. The copy loop has its own warm-up. It excludes acquisition, resize, synchronization, GPU uploads, rendering and any process boundary. It is a reference for data movement only.

## Authorized Windows follow-up

1. Use an isolated, test-owned animated scene with a visible frame counter and distinct markers in all four corners. Keep the window at a fixed size, preferably at least 1440 physical pixels wide. Record OS, GPU, WebView2 version, display scale, power mode, source dimensions and scene settings with the run. Avoid other builds, recordings outside the agreed scope or concurrent captures. A quiet WGC source may not produce enough new frames.
2. Obtain the project DCC-CUA and DCC-MCP `ui-control` authorization for the exact fixture and the DCC Buddy window used for interaction tests. Report `provider=dcc-cua runtime=<version> pid=<pid> hwnd=<hwnd>` before the first observation or action for each target. Start continuous StageCut recording scoped to the authorized window before triggering visible behavior. The benchmark does not obtain authorization or operate the UI.
3. Set `$targetPid` and `$targetHwnd` to the authorized fixture's positive decimal IDs. Run the live comparison with an active, moving target. Omitting both width and FPS selects all profiles. Use `--path mjpeg` or `--path frame` to isolate one path.

```powershell
vx node scripts/viewport-benchmark.mjs --live --pid $targetPid --hwnd $targetHwnd --width 1080 --fps 60 --warmup 12 --samples 180 --repeats 3
```

4. The reader is a hidden, unfocused, non-focusable WebView2 window with a separate profile and no taskbar entry. It registers only clock, setup, completion and frame capture commands. It sends no input, activation, wake, resize or navigation commands to the fixture. The stream selects WGC when available and GDI otherwise. Check `backends` and split mixed results by the per-frame backend. A missing target, unsupported process counter, decode failure or timeout invalidates the run. Inspect the fixture before retrying. Do not retarget automatically.
5. In a normal DCC Buddy build, verify corner alignment and the frame counter, pause and resume, target switching between authorized fixtures, snip selection, quick snapshot and authorized pointer mapping. Check stream failure and recovery with the same target. Keep playable continuous StageCut evidence from trigger through result, including overlays. A missing overlay or recording is an open validation item. Stop the scoped tasks and close only owned fixtures.

### Read-only run against an isolated DCC Buddy fixture

Normal viewport matching excludes DCC Buddy. To reuse a test-owned, already authorized DCC Buddy window as the **source**, add `--buddy-fixture` to `--live`. Use its actual top-level PID and HWND, recorded with the DCC-CUA runtime version before any observation. Keep StageCut scoped to that same authorized source. The test checks both identifiers and requires a visible, non-minimized window at least 220×140 with “DCC Buddy” in its title. Do not pass the PID of the reader or a WebView2 subprocess. No reader binding, debugging port or live workbench viewport is needed.

```powershell
vx node scripts/viewport-benchmark.mjs --live --buddy-fixture --pid $targetPid --hwnd $targetHwnd --path frame --width 1080 --fps 30 --warmup 3 --samples 30
```

Use the frame-only run for a stationary fixture. Browser caching may reduce decode cost for identical data URLs. If the source already has continuous motion, replace `--path frame` with `--path mjpeg`, or omit `--path` for both. Quiet WGC windows may time out because the slot never replays an unchanged frame. Do not synthesize input to keep them moving. Results are marked `buddyFixture: true` and describe the isolated app's pixels. They cannot replace DCC-host and visible workbench acceptance.

Use at least three comparable runs to decide whether the JPEG stages regularly consume a meaningful fraction of the frame interval or push the path over budget. Consider CPU, decoded throughput, queueing, content sensitivity and uncertainty together. Keep both JPEG paths until a directly measured replacement demonstrates better behavior and passes the same authorization, targeting, lifecycle and interaction checks.

## Candidate transport experiment

The locked `dcc-mcp-shm` 0.22.6 crate exchanges descriptors for named native mappings. A WebView2 page would still need a handoff from the native process. The pinned `webview2-com` 0.39.1 bindings expose `ICoreWebView2Environment12::CreateSharedBuffer` and `ICoreWebView2_17::PostSharedBufferToScript`. These interfaces are candidates for a separate experiment if the live results warrant one. Their presence in the bindings does not establish runtime availability.

- Compare two read-only-to-script pixel buffers with the measured stream at the same target, dimensions and FPS. Include resize, row stride, channel conversion, synchronization and GPU upload in the timing. Require a released slot before reuse. Drop superseded frames and reject acknowledgements from a previous target or session.
- Preserve the current image rectangle and coordinate mapping. Release outstanding buffers on pause, target change or navigation. Keep the JPEG frame API for explicit snapshots, snipping and quick capture. Fall back to MJPEG and then the existing frame command on unsupported interfaces, allocation failure, a stalled reader or a lost device.
- A separate native child surface would also require testing overlay occlusion, snip compositing and pointer routing across DPI changes. Defer that option until measurements justify the additional work.
