# Desktop release qualification

This document defines the minimum evidence for a DCC Buddy desktop release and
for a feed rollback. It complements the automated gates in
[`release.yml`](../.github/workflows/release.yml) and the migration contract in
[`UPGRADE_AND_MIGRATION.md`](UPGRADE_AND_MIGRATION.md).

For the opt-in migration, see [DCC Buddy release candidates](release-candidates.md)
for private Preview restrictions, frozen Beta assets and the required installed
qualification handoff before Stable promotion.

## Evidence levels

Each check proves a different claim. Do not use a lower level as a substitute
for a higher one.

| Level | Evidence | What it proves | What it does not prove |
| --- | --- | --- | --- |
| 1 | Focused unit, contract, and manifest tests | Pure logic, validation, manifest consistency, and stale-response handling | Browser rendering, packaging, installation, or upgrade behavior |
| 2 | Deterministic workbench E2E with the fixture backend | User-visible UI flows against a synthetic service, and that the fixture path produced no unexpected runtime errors | Real WebView2 behavior, real sidecars, or an installed build |
| 3 | Real-window desktop smoke and packaged checks | The built executable starts its window, loads the bundled UI, and can reach its service boundary in a clean process | A real signed install, an in-place upgrade, data migration, or rollback |
| 4 | Installed upgrade qualification | The signed installer updates an existing installation, the new binary starts, migrations and backups settle, user data is retained, and owned processes exit cleanly | Rollback of an already-upgraded machine; recovery requires a separate procedure |
| 5 | Feed qualification | The public manifest and all five anonymously downloaded updater packages match the retained SHA-256 values and updater signatures | Whether a particular user installed the version or whether the application started on each platform |

## Automated installed upgrade

On non-documentation changes, the Windows CI job installs the previous public
package and upgrades it to the current Stable package. It skips older tags with
no assets and fails on incomplete packages. The separate checkout smoke test
still exercises the changes in the pull request.

For Stable and Beta, the Release workflow starts with the current public Stable
installer. Its target is the signed NSIS installer from that exact Release run.
The runner checks the feed, signatures and checksums before installation, runs
the installed application on both sides of the update and checks the version,
frontend startup, migration ledger and a disposable preference. The candidate
must also install its bundled sidecars and Assistant archive byte for byte.
Publication requires the tested installer digest to match the final updater
manifest target. A rebuilt installer needs a new installed test.

The Windows job uses the updater's passive NSIS installation arguments on a
fresh hosted runner. The retained `installed-upgrade.json` covers installer
replacement and startup. For public installers through 0.1.19 the fixture
models an interactive installation with a saved installer language. Those
installers can prompt on passive upgrades from silent installations. Every new
candidate is tested **without** a saved language. Bundled English and Simplified
Chinese follow the system locale so an upgrade never needs a language dialog.

The in-app button, restart handoff, full conversation
history, DCC hosts, MSI installation and native macOS and Linux upgrades still
need their own qualification. Keep the independent Beta promotion requirements.

The automated UI lanes now fail on unexpected `pageerror` events and console
errors. The visual E2E scenario runner also attributes new runtime issues to
the scenario that produced them. A deliberate `--allow-runtime-issues` run is
diagnostic evidence only and must not be recorded as a qualified UI pass.

## Before a stable release

1. Run the repository validation for the change and keep the command output
   with the release record.
2. Build every target from the release commit, with signing and notarization
   enabled for production packages. Keep the generated artifacts, checksums,
   updater signatures, and release notes snapshot together.
3. Require the public feed job to download each updater target anonymously,
   verify its signature and compare its bytes with the retained release hashes.
   Keep `public-feed-receipt.json` with the release record. Verify separate
   manual-only formats such as DMG and DEB before claiming coverage for them.
4. When the change affects the updater, installer, sidecars, migrations, or
   persisted data formats, complete the installed upgrade matrix below on every
   affected OS and architecture.

## Installed upgrade qualification

Use a disposable VM or a dedicated OS account with no shared profile and no
running user services. Keep the original installation and data offline. Use the
same test data for the starting and target versions.

Record these fields for every run:

- candidate version, starting version, source commit, platform, and architecture;
- artifact file names, sizes, SHA-256 values, and signing result;
- starting and target installed paths, desktop home, CueMesh home, and update
  cache paths;
- whether startup used a real stable release, a nightly preview, or a local
  update source;
- pass, fail, or not-run result for each step below, with log or screenshot
  paths and any manual observation that a log cannot show.

Required steps:

1. Install the starting version from its original package. Create representative
   data: at least one conversation, a user preference, and any state touched by
   the change.
2. Record the starting process, installed version, and the owned sidecar PIDs
   and start times. Keep a separate copy of the starting data for comparison.
3. Update to the candidate through both supported routes that are in scope:
   in-app update and manual installer over an existing installation. Use the
   real signed package for the target platform.
4. Confirm the old process exits, the new process starts from the installed
   path, and the reported version is the candidate. A successful installer
   invocation or a version label in a fixture is not sufficient.
5. Confirm owned sidecars exit or restart cleanly and no unrelated process is
   terminated. Check the desktop data ledger, migration backups, CueMesh
   database, and WebView-backed settings as applicable.
6. Confirm the representative data is retained after restart. If the change
   touches migration, repeat with a direct jump from an older supported version,
   not only from the immediately previous release.
7. Keep the qualification record with the release evidence. List every scenario
   that was not run rather than omitting it.

## Feed rollback

A rollback changes which package eligible clients are offered next. It does not
downgrade a machine that already installed a newer version, and it does not
restore migrated data. In-app downgrade remains disabled.

- Prefer publishing a higher-version fix for an affected release. Use feed
  rollback to limit further exposure while that fix is prepared.
- Work from retained release artifacts. Do not rebuild the previous version
  during a rollback.
- Before changing a feed, verify the retained artifact hashes, current manifest
  version, target version, and that no operation is already changing the same
  feed. Preview the exact manifest change and record the operator, reason, time,
  and before/after version.
- After changing the feed, read it back anonymously and compare it with the
  intended bytes. Do not retry an ambiguous write without first checking the
  remote state.
- Rolling nightly releases are preview artifacts and may be replaced by later
  nightly builds. Do not treat a deleted or overwritten nightly asset as a
  rollback source. Stable release assets are expected to remain immutable.

## Record template

```yaml
release:
  version: 0.0.0
  sourceCommit: ""
  channel: stable
  buildRunUrl: ""
  artifacts:
    - target: windows-x86_64
      file: ""
      sha256: ""
      signatureVerified: false
      notarized: not-applicable
  manifest:
    name: latest.json
    sha256: ""
    publicReadbackVerified: false
  automatedChecks:
    commands: []
    result: not-run
  installedUpgrade:
    - fromVersion: ""
      toVersion: ""
      route: in-app
      platform: ""
      architecture: ""
      isolatedAccountOrVm: ""
      oldProcessExited: not-run
      newProcessVersion: not-run
      sidecarsClean: not-run
      dataRetained: not-run
      result: not-run
      evidence: []
  rollbackRehearsal:
    performed: false
    fromFeedVersion: ""
    toFeedVersion: ""
    readbackVerified: not-run
    evidence: []
  notVerified: []
```

An empty `notVerified` list is a claim that every required matrix entry was
executed. Leave the list non-empty when an item was skipped, failed, or could
not be observed.
