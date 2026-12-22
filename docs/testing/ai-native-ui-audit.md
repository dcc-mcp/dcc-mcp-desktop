# AI-Native Zero-Boilerplate UI/UX Self-Inspection System

Traditional E2E UI tests (hand-written Playwright/Cypress selectors per feature) do not scale for fast-moving AI desktop applications: every new view, modal, or agent state requires manual test authoring, and traditional assertions (`expect(el).toBeVisible()`) are blind to typography, spacing, contrast, overlap, empty reply ghosts, and visual polish.

`dcc-mcp-desktop` uses a **4-Layer AI-Native Self-Auditing Architecture** where **any new component or view is automatically audited without writing per-feature test boilerplate**:

## Architecture

1. **Layer 1 — Runtime Self-Introspection (`src/lib/uiAuditRuntime.ts` -> `window.__DCC_UI_AUDIT__`)**
   - Continuously evaluates universal UI/UX invariants over the live rendered DOM:
     - **Layout & Geometry**: viewport horizontal clipping, overlapping interactive peers (`layout.interactive-overlap`).
     - **Typography & Spacing**: minimum legible font-size floor (`< 9.5px`), hit-target ergonomics (`< 18px`), truncated labels missing `title` tooltips, font-family & size histogram.
     - **Contrast**: effective blended foreground-vs-background WCAG contrast ratio check.
     - **Accessibility**: icon-only buttons missing `aria-label` or `title`.
     - **Conversational Semantics**: flags ghost assistant headers rendered without reply, typing indicator, error, or activity trace (`conversation.empty-assistant-turn`).
     - **Telemetry Health**: reads `window.__DCC_TELEMETRY__` for runtime errors, HTTP 5xx, and slow requests.

2. **Layer 2 — Structured Redacted Telemetry (`src/lib/telemetryLogger.ts` -> `window.__DCC_TELEMETRY__`)**
   - Ring-buffered structured event log (`http`, `ipc`, `sse`, `store`, `live-call`, `thread`, `ui`, `error`) with automatic redaction of tokens, cookies, API keys, and SDP payloads.
   - Hooked directly into `loopbackAwareFetch`, `useLiveCallStore`, and `useWorkbenchStore` scheduling actions so an AI agent can inspect exact request latencies, status codes, and state transitions deterministically.

3. **Layer 3 — Zero-Boilerplate Autonomous Crawler (`scripts/ai-ui-audit.mjs` / `npm run audit:ui`)**
   - Drives Chromium/Edge over CDP without external Playwright dependencies.
   - Crawls views, captures PNG screenshots, runs `window.__DCC_UI_AUDIT__.runFullAudit()`, exports `audit-bundle.json`, and automatically emits **StageCut `annotations.json`** bounding boxes for any detected defect.

4. **Layer 4 — StageCut Visual Proof & Multimodal Aesthetic Rubric**
   - Pipe any generated `.annotations.json` directly into `stagecut annotate` to produce visual evidence PNGs, or record studio-framed walkthroughs with `stagecut render`.
   - Feed `audit-bundle.json` + screenshots to a multimodal agent (Antigravity / Gemini / Codex) scored against `.interface-design/system.md`:
     - Focal point clarity & 4-tier text hierarchy
     - 4px concentric spacing rhythm & alignment
     - Calm-by-default matte dark discipline (zero neon glow / zero card-in-card clutter)
     - Interaction continuity (active calls across view switches, per-thread drafts & queues)

## Quick Usage

```bash
# 1. One-command CI-equivalent audit (builds dist/, serves a local preview + mock CueMesh,
#    runs headless CDP UI self-audit and Bombadil chaos invariants)
vx just test-ai-ui-audit .audit-output

# 2. Or run against an already running dev server
npm run dev
npm run audit:ui -- --url http://127.0.0.1:1420 --out ./.audit-output
node scripts/bombadil-chaos-verify.mjs --url http://127.0.0.1:1420 --out ./.audit-output/bombadil-report.json
```

## 5. Automated Voice Call Testing & StageCut Audio-Visual Recording

Testing and demonstrating voice calls does **not** require a physical microphone or manual narration. `dcc-mcp-desktop` supports a 3-tier deterministic voice verification & demo pipeline:

1. **Tier 1 — Deterministic Store & Transport Contract (`src/stores/callAndScheduling.test.ts`)**
   - Uses `configureLiveCallTransportForTest()` in `src/stores/useLiveCallStore.ts` to inject fake WebRTC `VoiceDeps` + fake `MediaStream` + CueMesh SSE event drivers.
   - Asserts the full lifecycle: `toggleCall` (`connecting` -> `live`) -> user speech transcription -> `live.run.progress` (`thinking`) -> **mid-call environment switching** (`home` -> `files` / `plugins` / Maya context without dropping audio) -> Silent Text Mode (`toggleSpeakerMute`) -> streaming `live.reply.delta` / `live.reply.done` -> clean `hangUp` teardown.
2. **Tier 2 — Zero-Mic Chromium Fake Audio Capture (`scripts/voice-e2e-verify.mjs`)**
   - Synthesizes realistic spoken Chinese/English WAV audio via Windows `System.Speech` (or accepts `--wav <file.wav>`).
   - Launches Chromium/Edge CDP with `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream --use-file-for-fake-audio-capture=<prompt.wav>` so Web Audio `AnalyserNode` (`LiveVoiceWave`) reacts to genuine speech waveforms while verifying live DOM state and `window.__DCC_TELEMETRY__` logs.
   - Complements existing Windows native dictation smoke tests (`just test-native-voice-windows` and `just test-native-voice-component`).
3. **Tier 3 — StageCut Audio-Visual Voice Showcase (`screenplay.json` + `narration.json`)**
   - `scripts/voice-e2e-verify.mjs` emits paired `voice-user-prompt.wav`, `voice-ai-reply.wav`, `narration.json`, and a studio-framed `screenplay.json` (`edit.backdrop`, adaptive captions, restrained spotlights) so `stagecut render --narration narration.json` produces a shareable MP4 where reviewers both **hear** the spoken dialogue and **see** the reactive waveform, transcript drawer, and mid-call environment switch.

```bash
# Run Tier 1 voice + scheduling contract tests
npm run test:unit -- src/stores/callAndScheduling.test.ts

# Run Tier 2 zero-mic CDP fake-audio capture & emit StageCut narration bundle
node scripts/voice-e2e-verify.mjs --url http://127.0.0.1:1420 --out ./.voice-e2e
```
