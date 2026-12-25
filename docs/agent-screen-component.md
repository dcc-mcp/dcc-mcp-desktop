# Reusable Agent Screen Component (`@dcc-mcp/agent-screen`)

This document defines the boundary between host display isolation, session scoping, the reusable headless controller, and UI adapters in `dcc-mcp-desktop`.

## Architectural Split

| Layer | Responsibility | Does NOT Own |
| --- | --- | --- |
| **DCC-CUA Runtime** | Creates isolated displays/sessions, verifies window identity, captures frames, enforces control leases, publishes signed display/control envelopes, and executes OS-level handback. | React UI, session lists, replay UI state. |
| **CueMesh Backend** | Owns canonical `(account, workspace, session)` scope identity, run lifecycle, and conversation metadata. | Display frame transport, OS input injection, local window handles. |
| **`@dcc-mcp/agent-screen`** (`packages/agent-screen`) | Framework-agnostic TypeScript controller: protocol validation, replay ring buffer, visibility-aware polling, handoff lock/ack state machine, optional window summary & take-back hooks. | React, Tauri `invoke`, CSS, hardcoded host apps. |
| **Desktop & `@cuemesh/ui` Adapters** | `PrivateDisplayMonitor`, `AgentScreenTimeline`, and `AgentScreenCard` bind the controller to Tauri IPC (`src/api/privateDisplay.ts`) or any custom `ScreenTransport` using `--dcc-*` design tokens. | Low-level capture, protocol signing, authority grants. |

## Package Exports (`@dcc-mcp/agent-screen`)

- `@dcc-mcp/agent-screen`: Barrel export for controller, protocol guards, replay helpers, and types.
- `@dcc-mcp/agent-screen/types`: `ScreenScope`, `ScreenChannelInfo`, `ScreenFrame`, `ScreenCommand`, `ScreenWindowSummary`, `ScreenTransport`, `AgentScreenSnapshot`.
- `@dcc-mcp/agent-screen/protocol`: `DISPLAY_TTL_MS`, `sameScreenScope`, `sameScreenBinding`, `isCurrentScreen`, `advanceScreenFrame`, `availableScreenActions`, `resolveIsolatedScreenScope`, `normalizeScreenStage`, `needsHumanHandoff`.
- `@dcc-mcp/agent-screen/replay`: `DEFAULT_MAX_REPLAY_FRAMES`, `appendReplayFrame`, `clampReplayIndex`, `resolveDisplayedFrame`.
- `@dcc-mcp/agent-screen/machine`: `createAgentScreenController` with injectable `transport`, `scope`, `now`, `isVisible`, `subscribeVisibility`, polling intervals, `maxPollFailures` (defaults to `1` for fail-closed behavior), and replay buffer limit.

## Packaging & Standalone Consumption

Build compiled ESM output and `.d.ts` declarations (`packages/agent-screen/dist`) before packing a tarball for non-Desktop consumers:

```bash
vx node node_modules/typescript/bin/tsc -p packages/agent-screen/tsconfig.build.json
npm --prefix packages/agent-screen pack
```

All `exports` entries resolve to `./dist/*.js` with matching `./dist/*.d.ts` types, while repository dev/test configs (`tsconfig.json`, `vite.config.ts`) continue to alias directly to `./src/*.ts`. Keep `"private": true` until registry publication is approved.

## Control Handoff & Replay Semantics

- **Ack-locked idempotency**: When `sendControl(action)` publishes a request ID, controls stay disabled through `sending`, `pending`, and `unconfirmed` (after `DISPLAY_TTL_MS`) until a newer verified frame returns the matching `ack`, or until publication itself throws (`rejected`).
- **Bounded replay buffer**: Incoming valid JPEG frames are deduplicated by `seq` and stored in a fixed-size ring buffer (`24` frames by default). Scrubbing to an earlier step displays that frame with a `REPLAY` badge without mutating the live frame or breaking ack polling. Scrubbing to the final step or clicking `LIVE` returns to the live edge.
- **Optional window strip & take-back**: Transports that implement `listWindows` and/or `takeBackWindow` expose active windows on the isolated display and allow one-click return of lent windows without coupling core hosts to OS window enumeration.

## UI Components

- `src/components/viewport/AgentScreenTimeline.tsx`: Continuous scrubber bound with `onInput`, `onChange`, and pointer-coordinate stepping (`getBoundingClientRect()`), visible active-track fill, tabular counter, and a live-return button shown only while replaying.
- `src/components/viewport/AgentScreenCard.tsx`: Compact store-free live preview card suitable for conversation inline embeds, sidebars, and `@cuemesh/ui` shells. Accepts either `{ scope, transport }` or an external `{ snapshot, onSendControl }`.
- `src/components/viewport/PrivateDisplayMonitor.tsx`: Full monitor stage backing both the right-pane virtual display tab and the standalone `--virtual-monitor` host window.
