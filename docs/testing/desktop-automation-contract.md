# Desktop Automation & Verification Contract

This guide documents the shared local and CI automation contract for `dcc-mcp-desktop`, reusing the existing `interfaceActionCatalog.ts`, `surfaceBridgeClient.ts`, `scripts/agent-session.ts`, `window.__DCC_CONTRACT__`, and `scripts/tests/desktop-e2e-scenarios.mjs` without introducing a second automation framework.

Coordination boundaries:
- Product action provider extraction stays in `#348`.
- Conversation display receipts and local permission diagnostics (`inspect_conversation`, `set_conversation_display`, `policy.fullAccess`) stay in `#415`.
- CueMesh capability conformance (`GET /api/v1/capabilities` and dual-client runner) stays in `dcc-mcp/cuemesh#350` / `dcc-mcp/cuemesh#354`.
- Approval, voice, and existing `#407` / `#411` fixtures remain independent.

## Offline & CI Commands

```bash
# 1. Verify catalog coverage, drift against MainWorkbench, and refused/excluded invariants
vx node node_modules/vitest/vitest.mjs run src/lib/interfaceActionCatalog.test.ts src/api/surfaceBridgeClient.scope.test.ts

# 2. Run offline agent-session CLI contracts (zero model traffic)
vx just test-agent-session

# 3. Inspect supported agent-session commands without connecting to a daemon
echo '{"operation":"describe"}' | vx just agent-session

# 4. Run shared deterministic Desktop E2E scenarios (includes automation contract scenario 6)
vx just test-ui-scenarios .e2e-scenarios-output
```

## Expected Structured Responses

### Agent session discovery (`{"operation":"describe"}`)

```json
{
  "ok": true,
  "result": {
    "version": 1,
    "connection": ["origin", "instanceId", "token"],
    "session": ["agentId", "sessionId"],
    "commands": {
      "targets": { "scope": "connection" },
      "readiness": { "scope": "connection", "readOnly": true, "mayConsumeQuota": false },
      "inspect": { "scope": "session" },
      "select": { "scope": "session", "kinds": ["model", "effort"] },
      "preflight": { "scope": "session", "mayConsumeQuota": false, "readOnly": true },
      "submit": { "scope": "session", "mayConsumeQuota": true },
      "observe": { "scope": "session", "required": ["runId"] },
      "diagnostics": { "scope": "process", "singleOnly": true }
    }
  }
}
```

### Read-only readiness diagnostic (`{"operation":"readiness", ...}`)

Connects to an authenticated loopback CueMesh instance (`origin`, `instanceId`, `token` passed on stdin, never in argv) and returns sanitized connection, scheduler, runtime, and live catalog coverage diagnostics without mutating state or exposing credentials, local paths, or conversation text.

```json
{
  "ok": true,
  "result": {
    "evidenceTier": "live_connection",
    "readOnly": true,
    "mutatedState": false,
    "connection": {
      "instanceId": "inst_diag",
      "product": "CueMesh",
      "version": "0.12.0-test",
      "status": "running",
      "scheduler": "advancing"
    },
    "runtime": {
      "total": 2,
      "available": 1,
      "checking": 0,
      "unavailable": 1,
      "entries": [
        {
          "agentId": "codex",
          "available": true,
          "checking": false,
          "protocol": "acp",
          "sessionModels": true,
          "sessionIds": ["ses_diag_1"]
        }
      ]
    },
    "capabilities": {
      "catalogVersion": "1.2.0",
      "totalActions": 28,
      "callableCount": 21,
      "excludedCount": 7
    },
    "issues": [
      {
        "code": "runtime_unavailable",
        "scope": "runtime",
        "target": "offline-agent",
        "action": "Check local runtime configuration and availability in Desktop settings."
      }
    ]
  }
}
```

Evidence tier tags keep fixture checks distinct from installed-product acceptance:
- `fixture_loopback` / `headless-fixture`: deterministic local loopback fixture or headless Chromium CI run.
- `live_connection`: live authenticated daemon/runtime readiness check through `agent-session` (no billable turn).
- `installed_product`: real signed packaged Desktop host verification.

### Surface Bridge appearance readback (`get_appearance` / `set_appearance`)

Normal `set_appearance` receipt (sent to `POST /api/v1/client/actions/result`):

```json
{
  "actionId": "act_e2e_2",
  "seq": 2,
  "action": "set_appearance",
  "ok": true,
  "result": {
    "preference": "light",
    "effectiveTheme": "light",
    "source": "user",
    "savedPreference": "light",
    "saved": true
  }
}
```

Invalid theme refusal receipt:

```json
{
  "actionId": "act_e2e_4",
  "seq": 4,
  "action": "set_appearance",
  "ok": false,
  "error": "invalid_theme_preference"
}
```

### Common refusal & absent-capability codes

| Code | Source | Meaning |
| --- | --- | --- |
| `invalid_theme_preference` | `MainWorkbench` `set_appearance` | Theme value is not `light`, `dark`, or `system`. |
| `client_disconnected` | `resolveInterfaceActionCatalog` | CueMesh bridge is offline. |
| `mobile_layout` | `resolveInterfaceActionCatalog` | `desktop_only` action requested on mobile layout. |
| `no_active_session` | `resolveInterfaceActionCatalog` | Scoped action requested without an active session. |
| `profile_unavailable` | `resolveInterfaceActionCatalog` | `manage_sidebar` requested when sidebar profile is unavailable. |
| `targeted_dispatch_unavailable` | `resolveInterfaceActionCatalog` | Scoped action requires targeted dispatch transport. |
| `bridge_action_unavailable` | `resolveInterfaceActionCatalog` | Action is not advertised in `cueMeshSurface.json`. |
| `session_not_found` (HTTP 404) | Fixture `GET /api/v1/sessions/:id/messages` | Unknown or wrong session identifier. |
| `stale` / `invalid_input` | `scripts/agent-session.ts` | Mismatched session binding or malformed command payload. |

### Workspace artifact catalog & Surface Bridge `open_artifact` (scenario 7)

`scripts/tests/desktop-e2e-scenarios.mjs` scenario 7 seeds a deterministic loopback artifact catalog, opens it through the real Library sidebar entry (`资料空间` → `新建 Space`), and asserts:
- Both catalog titles render from `GET /api/v1/artifacts` through `artifactsClient.listMagpieArtifacts` / `refreshSpacesArtifacts`.
- `window.__DCC_CONTRACT__.snapshot()` reports `activeRightTabKind === "artifact"` and `rightPaneCollapsed === false`.
- `open_artifact` produces an `ok: true` Surface Bridge receipt carrying `tabId` and `artifactId` with the right pane visible.

The scenario writes `detail.evidenceTier = "headless-fixture"`, `detail.capability`, and `detail.observableReadback`; `summarizeScenarioReport()` exports those as `summary.capabilityEvidence` per executed scenario. A skipped scenario produces no capability evidence, and the existing qualification/release gates are unchanged.

## What CI Covers vs. What Requires a Native Host or Operator

| Area | Headless / Offline CI | Native Host / Operator Required |
| --- | --- | --- |
| Action catalog inventory, exclusions & drift | Covered (`interfaceActionCatalog.test.ts`, `summarizeInterfaceActionCoverage`) | None |
| Surface Bridge SSE scoping, invalid/refused actions, oversized receipts | Covered (`surfaceBridgeClient.scope.test.ts`, E2E scenario 6) | None |
| Appearance round-trip & DOM/storage readback | Covered (E2E scenario 6) | Visual check on signed native candidate |
| Disposable chat creation, history isolation, wrong-session 404, reopen without rerun | Covered (E2E scenario 6) | Multi-provider live persistence check |
| Workspace artifact catalog readback & `open_artifact` receipt | Covered (E2E scenario 7, headless fixture) | Signed native host with live CueMesh artifacts |
| Agent-session model/effort selection & preflight contracts | Covered (`test-agent-session`) | Live provider auth & billable echo turns (`test-agent-session-echo`) |
| Tool approval & destructive confirmation | Covered by deterministic fixture (E2E scenario 3) | Explicit human decision on live runs |
| Live voice microphone & audio output | Component synthesis fixtures only | Real microphone / speaker / OS permissions |
| Ticketed `cua_settings_navigation` | Verified excluded from remote Surface Bridge | Local Windows native pipe ticket bound to PID/HWND |
| macOS `WKWebView` / Linux `webkit2gtk` native UI | Tier 1 Chromium scenarios + native build smoke | Signed macOS/Linux host with `dcc-cua` or opt-in `tauri-driver` |
