# CueMesh provider integration fixture

This opt-in harness builds a standalone CueMesh server from a checkout you
explicitly provide, registers independent managed runtime providers, and drives
the Desktop request bridge over loopback only. It also verifies WorkBuddy Cloud
connection GET/PUT/DELETE behavior, authenticated loopback access, runtime
`can_submit` refresh, environment override, rollback after invalid updates, and
credential-free responses, logs, and SQLite fixture data. It never sends a cloud
prompt or contacts a WorkBuddy account.

From the Desktop repository root on PowerShell:

```powershell
$env:CUEMESH_BACKEND_ROOT = 'G:\path\to\cuemesh'
node --test scripts/tests/cuemesh-provider-integration.test.mjs
```

Set `DCC_MCP_PROVIDER_FIXTURE_TARGET_DIR` to reuse a separate Cargo target
directory. Otherwise the harness uses a dedicated directory under the OS temp
directory. It copies this fixture into an isolated temp project and substitutes
the checkout path into the portable `Cargo.toml` template at build time. Cargo
runs with `--offline --locked`; the test clears inherited CueMesh credentials
and proxy variables before launching the server or Desktop request client.

The test is intentionally outside `tests/*.test.mjs`, so ordinary frontend and
CI validation does not require a CueMesh checkout or any external service.
WorkBuddy Cloud clear overrides are in-memory for the lifetime of this isolated
server process; the test does not claim restart persistence.
