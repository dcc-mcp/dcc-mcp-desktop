# `@cuemesh/ui` Multi-Archetype Product Kit

`src/cuemesh-ui` packages the frontend SDK, state store, Always-On primitives, and three turnkey React product shells on top of [dcc-mcp/cuemesh](https://github.com/dcc-mcp/cuemesh) (`/api/v1/*`).

Any team can build a **Chatbot**, an **Always-On Personal Agent**, or a **Multi-Agent Team** application—either for creative DCC pipelines (`dcc-mcp` + `AuroraView`) or general engineering/research/SaaS domains—without rewriting session streaming, deferred permissions, MCP Apps sandboxing, or artifact review gates.

## 0. Architectural Boundary: Keep `CueMesh` Core Minimal

- **`dcc-mcp/cuemesh` (Backend Core):** Stays strictly minimal and headless-first — **HTTP/SSE API + `cuemesh` CLI + Agent Skills (`cuemesh-quickstart`, `cuemesh-teams`, `cuemesh-extensions`) + one lightweight built-in `ChatWeb` for service verification**. Administration and team wiring are driven by agents via Skills + CLI/API rather than a heavy admin portal.
- **`@cuemesh/ui` & Upper-Layer Apps (`dcc-mcp-desktop`, `AuroraView`, third-party apps):** Consume `CueMesh` APIs on demand according to the product form (`Chatbot`, `Personal Agent`, or `Agent Team`).

---

## 1. Three Turnkey Product Shells

### A. Build a Chatbot (`<CueChatbotShell />`)
Multi-session conversational product with Agent-grouped history search, `/run-options` model + effort + fast-tier controls, transcript import/export (`/sessions/import`, `/export`), `@` context binding, and inline opaque-origin MCP Apps (`McpAppSandboxHost`). Supports both full-window and embedded `430 × 640` widget layouts.

```tsx
import { CueChatbotShell } from './cuemesh-ui';

export function App() {
  return <CueChatbotShell />;
}
```

### B. Build an Always-On Personal Agent (`<CuePersonalAgentShell />`)
Implements all five *Always-On Agent* primitives:
1. **Event Inbox vs. Outbox Briefing** (`CueOutboxPanel` — separates noisy machine triggers from human decisions & Quiet Hours).
2. **Timers** (Recurring schedules + one-shot self-scheduled `Follow-up` wakeups).
3. **Scoped Memory** (`Global / Workspace / Context` notes with pinning and pruning to prevent Memory Trap).
4. **Deferred Permissions** (`ActionProposalCard` — pauses risky writes at `0 tok/hr` until approved).
5. **Portable Backups & Channels** (`CueRuntimeSettingsPanel` — Feishu/WeCom/WeChat iLink status + `.cuemesh.sqlite` WAL snapshot backup & restore).

```tsx
import { CuePersonalAgentShell } from './cuemesh-ui';

export function PersonalAssistantApp() {
  return <CuePersonalAgentShell />;
}
```

### C. Build a Multi-Agent Team Platform (`<CueAgentTeamShell />`)
Includes everything in `<CuePersonalAgentShell />` plus `CueTeamsBoardPanel`:
- **5-State Work-Items Kanban** (`triage → ready → in_progress → in_review → done` with `If-Match` optimistic locking and one-click Bot dispatch `POST .../work-items/{id}/runs`).
- **SHA-256 Artifact Version Gate** (`PUT .../artifacts/{a}/versions/{v}/review` blocking `done` transitions until every latest artifact version is `approved`).
- **Cuefile Team Workflows** (`/team-workflows` & `/team-runs` with editable `/input/*` fields, `$ref` JSON Pointer handoffs, `expect` assertions, and atomic target lease serialization).
- **Workspace Access & Signed Webhooks** (`/grants` device/plugin pairing codes + `/triggers` HMAC-SHA256 ingress).

```tsx
import { CueAgentTeamShell } from './cuemesh-ui';
import GatewayCenterPrototype from './windows/main/GatewayCenterPrototype';

export function StudioControlPlane() {
  return <CueAgentTeamShell gatewayExtension={<GatewayCenterPrototype />} />;
}
```

---

## 2. Domain Pluggability (`DCC Studio` vs. `General Team`)

Core components in `src/cuemesh-ui` contain zero hardcoded DCC assumptions:
- **`DCC_STUDIO_SEED`**: Binds `kind: 'dcc'` instances (`Blender`, `Maya`, `Houdini`, `Unreal`, `ZBrush CUA`), enables `640×360` live viewport A/B comparison (`ViewportCompareStage`), `AuroraView` embedded dock mode (`surfaceMode: 'embedded-dock'`), and the `dcc-mcp` Gateway slot.
- **`GENERAL_TEAM_SEED`**: Binds `kind: 'runtime' | 'browser'` targets (repositories, staging sandboxes), demonstrating zero-friction reuse for engineering, ops, or research products.

---

## 3. Standalone SDK Usage (`CueMeshSdkClient`)

```ts
import { CueMeshSdkClient } from './cuemesh-ui';

const client = new CueMeshSdkClient({
  baseUrl: 'http://127.0.0.1:7474',
  bearerToken: process.env.CUEMESH_TOKEN,
});

const runtime = await client.probeRuntime();
const { items: inbox, sync_cursor } = await client.listInbox('unread');
```
