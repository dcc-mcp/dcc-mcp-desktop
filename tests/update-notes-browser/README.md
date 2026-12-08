# Desktop updater: isolated browser integration test

From the Desktop repository root, with its normal dependencies already installed:

```powershell
$env:PLAYWRIGHT_PACKAGE_DIR = (Resolve-Path ../dcc-assistant/node_modules/playwright).Path  # or another local Playwright package
$env:PLAYWRIGHT_CHANNEL = 'msedge'  # already installed Chromium channel
$env:UPDATE_NOTES_EVIDENCE_DIR = 'C:\path\to\update-evidence'  # optional
node tests/update-notes-browser/verify.mjs
```

Omit the first two variables if Playwright and its bundled Chromium are installed for this repo. The runner does not install anything. It needs Node, Git, and a writable local scratch location (the evidence directory, or the OS temp directory when evidence is not requested).

## What goes through the release pipeline

The runner copies two sets of Markdown into separate **disposable fixture repositories**: the three actual `release-notes/0.1.3` sources and the handwritten EN/ZH/JA GFM stress notes from `author-fixture/release-notes/0.1.4`. It creates a local fixture commit in each; it never commits to, stages, tags or uploads the project checkout. For each version it executes the real publication CLIs:

1. `prepared-release-notes.mjs prepare stable …` — captures the committed copy’s identity and text.
2. `create-updater-manifest.mjs … --prepared … --allow-partial` — emits a normal JSON manifest; the one required platform entry is a non-executable text placeholder with an explicitly non-cryptographic test signature.
3. `prepared-release-notes.mjs verify stable …` — checks the generated artifact. The test also independently compares all three `notes_i18n` strings and the legacy `notes` field against the original author files.

At the **test-only native invoke boundary**, the browser hashes the exact emitted UTF-8 manifest text again, parses it and maps `notes_i18n` to the native DTO’s `notesI18n`. It supplies this read-only result to the real Zustand service. Thus the bytes through to the two React surfaces are tested, not a duplicate translation map or a hand-coded mock renderer. This is **not** a native HTTP transport, signed install, public release or retroactive publication test. The fixture repository SHA identifies its isolated inputs, not a release tag in the production repository.

## What the browser verifies

- The real settings card, banner, theme, locale catalogs and updater service, including automatic/manual checks, persistence, forced-manual `Check now`, keyboard disclosure, English-only fallback, legacy text and localized empty state.
- Real maintained notes plus richer handwritten GFM at **390×844 and 1100×1000**. On both banner and settings, in English, Chinese, and Japanese: complete table header/data values, localized headings and text, scoped scroll containers, and no horizontal page overflow. The richer case also verifies ordered/nested unordered lists, blockquote text, fenced code, strikethrough, read-only task markers and inert image/link labels. No extra check on language changes.
- `verification.json` records manifest and source SHA-256, measured browser table geometry, assertions and invocation count. When evidence is requested, the two raw generated manifests and prepared envelopes are kept, along with localized screenshots. Temporary fixture repositories/assets are cleaned up.

The browser has a disposable profile. No HTTP server or dev proxy runs: only the in-memory fixture document, built chunks and styles can be served at `https://update-notes.invalid`. Effective CSP blocks outgoing requests, frames, and external note media; optional external fonts fall back locally. No Tauri identity is fabricated. The documented `__setUpdaterInvokeForTests` hook accepts only `check_desktop_app_update`; install/restart commands are recorded and rejected, never forwarded. Native timers, real credentials, public download URLs, signatures and installer behavior must be validated separately.
