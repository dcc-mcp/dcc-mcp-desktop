# Desktop 0.1.1 release status

This records the verified state of the 0.1.1 candidate. It is updated when the facts change.

## What is ready

- The Personal Agent workspace and CueMesh chat are merged into main (pull request 8).
- The main-line sidecar contract is kept. Desktop bundles `dcc-mcp-server` and `dccmcp`, verifies both against `config/sidecars.json`, and starts both in CI before packaging.
- Local validation on Windows with Rust 1.98.0 passes: 270 frontend tests and 63 Rust tests. Four Rust tests need an isolated environment and are skipped.
- A manual Release workflow run on the integration branch built the installers for Windows, macOS and Linux, signed them with the repository key, and skipped publishing. The key needs no password secret, and the Windows installer signatures verify against the public key embedded in `tauri.conf.json`.

## What is not verified

- A real WorkBuddy account login, microphone capture, and a user-driven Desktop window pass have not been done. Component tests use mocked bridges for these.
- WorkBuddy managed HTTP authorization and the CodeBuddy effort-restore fix exist only in CueMesh candidates, not in the CueMesh main line.

## What a tagged release contains

The tagged installers bundle only `dcc-mcp-server` and `dccmcp`. They do not bundle CueMesh. The Personal Agent chat needs a running CueMesh service, so an installer-only user gets the gateway features but not working chat until CueMesh is provided separately. The Windows portable preview package is the only artifact that includes `cuemesh.exe`, and its CueMesh build is chosen by the person who builds it.

## Publishing

A release is built by the Release workflow when a `v*` tag is pushed. Running the workflow manually on a branch builds, signs and verifies every installer without publishing, which makes it a safe rehearsal.

No public release exists yet. The `v0.1.0` tag was pushed, but its macOS build failed on the app icon and the workflow never published, so 0.1.1 will be the first published release. Publishing a tag creates a public release and the updater manifest. Tag `v0.1.1` after the installed application has been checked in a real window.
