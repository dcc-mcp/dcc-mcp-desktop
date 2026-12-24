# Live voice calls (V1)

A phone-style call with an agent. The realtime model is only a mouth and ears:
it greets, listens, and reads whatever the agent writes. The agent itself keeps
working in the normal text session.

## How it works

```mermaid
sequenceDiagram
  participant R as Renderer (WebView)
  participant T as Tauri core
  participant C as codex app-server
  participant B as ChatGPT Live service

  R->>R: getUserMedia + RTCPeerConnection.createOffer()
  R->>T: voice_start { offerSdp }
  T->>C: app-server (tools disabled, no API key in env)
  T->>C: thread/start { ephemeral, read-only, never-ask }
  T->>C: thread/realtime/start { webrtc, v3, audio }
  C-->>T: thread/realtime/sdp (answer)
  T-->>R: { answerSdp, sessionId }
  R->>R: setRemoteDescription(answer) -> media flows
  C-->>T: thread/realtime/transcript/*
  T-->>R: voice-event
  R->>T: voice_speak { text }
  T->>C: thread/realtime/appendSpeech
```

Two constraints are load bearing:

- **`transport.type` must be `webrtc`.** The `websocket` transport requires API
  key auth; WebRTC is what lets a ChatGPT plan pay for the call.
- **`OPENAI_API_KEY` must not reach the child.** Any key in the environment
  flips Codex to API-key auth and the plan is bypassed, so the client strips it
  and the adapter refuses unless `account/read` reports `type: "chatgpt"`.

## Commands

| Command | Purpose |
| --- | --- |
| `voice_capabilities` | Whether a Codex CLI was found and how many calls are live |
| `voice_start` | Negotiate a call from a renderer SDP offer |
| `voice_speak` | Read a string out loud inside the call |
| `voice_stop` | Hang up and let the child exit |

Events arrive on the `voice-event` channel with `{ sessionId, kind, role, text, reason }`.

## Running it locally

```bash
npm install
npm run build                 # produces dist/, required by the Rust build
cargo build --manifest-path src-tauri/Cargo.toml
./src-tauri/target/debug/dcc-mcp-desktop.exe
```

Then open the tray panel and press the phone button in the header. The first
press asks for microphone permission; deny it and the panel shows the error
instead of pretending to call.

The binary path follows `CARGO_TARGET_DIR` if you set one.

## Tests

```bash
npx vitest run                                              # call state machine + negotiation
cargo test --manifest-path src-tauri/Cargo.toml             # stub app-server integration
cargo test --manifest-path src-tauri/Cargo.toml live_smoke -- --ignored --nocapture
```

The stub (`src-tauri/tests/support/fake_app_server.mjs`) journals its argv,
environment and every request, so the integration tests assert the whole
handshake contract rather than just "it returned something":

- `--disable` is passed for apps, plugins, hooks, multi_agent, multi_agent_v2 and image_generation
- `OPENAI_API_KEY` is absent from the child environment
- the voice thread is ephemeral, read-only, `approvalPolicy: never`, provider `openai`
- the realtime request uses `webrtc`, `v3`, `audio`, `clientManagedHandoffs: true`
- custom `experimental_realtime_*` endpoints and API-key accounts are refused before a thread is created
- hanging up lets the child process exit (no orphan app-server)

The `live_smoke` test is ignored by default because it spends plan quota: it
negotiates a real call with a synthetic SDP offer and asserts a fingerprint
comes back.

## Not done yet

- The agent side is not wired: user transcripts are displayed but not forwarded
  into the agent's session, and agent replies are not pushed back
  automatically. Use the text box to verify playback until V2 lands.
- Barge-in is reactive (the realtime model stops itself). Interrupting a Codex
  turn still needs the `turn/started` -> `turn/interrupt` handling.
- Only the Codex provider exists; Gemini Live and OpenAI Realtime are next.
- Keys live only in the child environment today. Per-agent binding and the OS
  keychain arrive with V4.

### Skip current playback

The control appears only in calls that negotiate direct realtime playback,
successfully start the remote media element and deliver a valid
`output_audio_buffer.started` response identity. The action silences the local
output until a different response begins. A matching stop or clear does not
restore output early. The existing speaker preference still applies.

This is not a provider cancellation or hands-free interruption. It does not
stop the task, hang up, change the microphone or send an audio-buffer command.
Providers without these events do not show the control. The shared media
track does not identify individual packets, so it cannot guarantee a precise
sample boundary between responses on every device.
