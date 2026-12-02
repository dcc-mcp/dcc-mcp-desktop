# Desktop 0.1.1 release status

This records the verified state of the 0.1.1 candidate. It is updated when the facts change.

## What is ready

- The integration branch merges the Personal Agent workspace and CueMesh chat onto the latest main line.
- The main-line sidecar contract is kept. Desktop bundles `dcc-mcp-server` and `dccmcp`, verifies both against `config/sidecars.json`, and starts both in CI before packaging.
- Local validation on Windows with Rust 1.98.0 passes: 270 frontend tests and 63 Rust tests. Four Rust tests need an isolated environment and are skipped.

## What is not verified

- A real WorkBuddy account login, microphone capture, and a user-driven Desktop window pass have not been done. Component tests use mocked bridges for these.
- WorkBuddy managed HTTP authorization and the CodeBuddy effort-restore fix exist only in CueMesh candidates. The bundled CueMesh in a release must be chosen and re-tested before publishing.

## Publishing

A release is built by the Release workflow when a `v*` tag is pushed. The `TAURI_SIGNING_PRIVATE_KEY` repository secret exists. No `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` secret exists, and whether the key is password protected has not been verified. A protected key needs that secret before the first tagged build can sign.

Do not tag until the integration pull request is merged, its CI is green on all three platforms, and the chosen CueMesh build has passed the isolated option, streaming and approval checks.
