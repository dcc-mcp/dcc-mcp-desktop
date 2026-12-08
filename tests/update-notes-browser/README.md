# Desktop updater: isolated browser check

From the Desktop repo root, with its normal dependencies already installed:

```powershell
$env:PLAYWRIGHT_PACKAGE_DIR = (Resolve-Path ../dcc-assistant/node_modules/playwright).Path  # or your own local Playwright package
$env:PLAYWRIGHT_CHANNEL = 'msedge'  # an already installed Chromium channel
$env:UPDATE_NOTES_EVIDENCE_DIR = 'C:\path\to\update-evidence'  # optional
node tests/update-notes-browser/verify.mjs
```

Omit the first two variables if the repo has Playwright and its bundled Chromium installed. The script does not download or install anything. It compiles the **real** Desktop update banner and settings card, production theme, locale catalogs, Zustand store and updater service in memory. The tiny test wrapper only mounts/unmounts the card and calls the app's production locale setter. The manifest responses are synthetic: four target `0.1.4` and one packages the repository’s three maintained `release-notes/0.1.3` files as target `0.1.3` from simulated installed `0.1.2`. No scenario is evidence of release publication or retroactive metadata changes.

A new sandboxed headless Chromium browser uses disposable contexts at `https://update-notes.invalid`. The reserved origin exists only in the test route: no HTTP listener or dev proxy. Only the built fixture document and chunks can be served. Connections, frames and external note media are denied. Production CSS may request an optional external font; CSP blocks it and the browser renders with local fonts. No normal desktop/browser profile is used. The updater’s documented `__setUpdaterInvokeForTests` hook can return fixture check metadata; it records and rejects **any** other command, including install. No Tauri flags or identity are fabricated.

The test checks automatic/manual selection and persistence, two interval choices, no hidden check when opening settings, explicit Check now in manual mode, concurrent banner/card display, language switching without another check, regular keyboard disclosure and focus, safe Markdown formatting, and English/legacy/empty fallback. The optional evidence directory receives six screenshots (English, Chinese and Japanese for synthetic and maintained notes) and a per-scenario machine-readable JSON report, including hashes and displayed content for the maintained sources. This is **not** a live GitHub metadata/installer, signature, scheduled native timer, OS credential, or Tauri window test.
