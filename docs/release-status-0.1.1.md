# Desktop 0.1.1 release status

This records the verified state of the 0.1.1 candidate. It is updated when the facts change.

## What is ready

- The Personal Agent workspace and CueMesh chat are merged into main (pull request 8).
- The main-line sidecar contract is kept. Desktop bundles `dcc-mcp-server` and `dccmcp`, verifies both against `config/sidecars.json`, and starts both in CI before packaging.
- Local validation on Windows with Rust 1.98.0 passes: 270 frontend tests and 63 Rust tests. Four Rust tests need an isolated environment and are skipped.
- Manual Release workflow runs build the installers for Windows, macOS and Linux, sign the updater artifacts with the repository key, generate `latest.json` and skip publishing. The key needs no password secret. The signatures of the Windows `-setup.exe` and `.msi`, the Linux `.AppImage` and the macOS `.app.tar.gz` verify against the public key embedded in `tauri.conf.json`.
- The first rehearsal showed that publishing a tag would have failed. macOS built only a DMG, which has no updater signature, and the manifest linked assets by names with spaces while GitHub stores them with periods. macOS now also builds the zipped app bundle the updater downloads, and the manifest uses the stored names. A tag run creates the release as a draft and publishes it only after the manifest matches the uploaded assets.

## What is not verified

- A real WorkBuddy account login, microphone capture, and a user-driven Desktop window pass have not been done. Component tests use mocked bridges for these.
- The draft, manifest check and publish steps of the Release workflow run only for a tag, so they have not been exercised yet.
- WorkBuddy managed HTTP authorization exists only in a CueMesh candidate, not in the CueMesh main line. The CodeBuddy effort-restore fix is in the CueMesh main line (pull request 18) and not in earlier CueMesh builds.

## What a tagged release contains

The tagged installers bundle only `dcc-mcp-server` and `dccmcp`. They do not bundle CueMesh. The Personal Agent chat needs a running CueMesh service, so an installer-only user gets the gateway features but not working chat until CueMesh is provided separately. The Windows portable preview package is the only artifact that includes `cuemesh.exe`, and its CueMesh build is chosen by the person who builds it.

## Publishing

A release is built by the Release workflow when a `v*` tag is pushed. Running the workflow manually on a branch builds, signs and verifies every installer without publishing, which makes it a safe rehearsal.

No public release exists yet. The `v0.1.0` tag was pushed, but its macOS build failed on the app icon and the workflow never published, so 0.1.1 will be the first published release. Publishing a tag creates a public release and the updater manifest. Tag `v0.1.1` after the installed application has been checked in a real window.
