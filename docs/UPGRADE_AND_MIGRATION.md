# Cross-Version Upgrade & Data Migration Contract

DCC Buddy (`dcc-mcp-desktop`) guarantees **direct multi-version upgrades** (for example, jumping straight from `v0.1.0` to `v0.2.0` after skipping multiple intermediate releases) without forcing users to install every intermediate release one by one.

Release evidence, installed-upgrade qualification, and feed rollback rules are
defined in [`RELEASE_QUALIFICATION.md`](RELEASE_QUALIFICATION.md).

## Architecture Overview

Every upgrade traverses four coordinated layers:

| Layer | Owner | Mechanism |
| --- | --- | --- |
| **1. Binary Installer & Manifest** | `src-tauri/src/app_updater.rs`, `scripts/ci/create-updater-manifest.mjs` | Full signed platform installers (`NSIS`, `MSI`, `.app.tar.gz`, `.AppImage`) via `latest.json` (never fragile delta chains), plus optional `min_direct_from` / `bridge_release` gating if a future breaking installer change ever requires a bridge version. |
| **2. Disk Data & Sidecar Migration** | `src-tauri/src/app_migration.rs` | Runs after single-instance election and before Tauri creates WebViews or starts services. Persists `<dcc_buddy_home>/migrations/state-ledger.json`, snapshots data into `<dcc_buddy_home>/backups/pre-upgrade-<from>-to-<to>-<ts>/` (newest 5 retained), and executes pending steps in order. |
| **3. Embedded CueMesh SQLite & Web UI** | `src-tauri/src/cuemesh_host.rs` | Runs ordered SQLite migrations (`SqliteStore::migrate()`) on the backed-up DB and extracts embedded Web UI assets via atomic staging swap (`web-ui.staging-<pid>` -> `web-ui`) so orphaned assets never accumulate across jumps. |
| **4. Frontend Browser / WebView2 Storage** | `src/lib/storageMigration.ts`, `src/main.tsx` | Runs synchronously before React/Zustand hydrates. Persists `dcc_desktop_storage_ledger`, takes a compact pre-upgrade backup (newest 3 retained), executes ordered idempotent steps `1..=N`, clears ephemeral caches on version jumps, and preserves user settings. |

## Core Guarantees

1. **Direct Jump Equivalence**: Jumping directly `0.1.0 -> 0.2.0` executes steps `1 -> 2 -> 3` in exact deterministic order and converges to the same state as installing `0.1.0 -> 0.1.5 -> 0.2.0`.
2. **Works for Both In-App & Manual Installers**: Migration detection compares the persistent ledger's `schemaVersion` & `lastAppVersion` against the running binary version, so manual installer downloads from GitHub Releases run the exact same migration pipeline as in-app auto-updates.
3. **Automatic Pre-Upgrade Backup & Bounded Retention**: Before mutating disk or storage state across a version/schema jump, critical user files (`cuemesh.db`, `manifests/`, config JSONs, ledger) are snapshotted automatically, keeping the newest 5 disk backups and 3 storage backups.
4. **Sidecar Override Reconciliation**: Stale user-bin sidecar overrides (e.g. an old `0.1.0` sidecar in `~/.dcc-mcp/bin`) that are older than the freshly upgraded release's bundled sidecars are safely retired to `backups/retired-sidecars/` so newer bundled sidecars are never shadowed.
5. **Downgrade safety**. Builds with this guard reject a newer data schema or a newer recorded app version before starting desktop writers. A historical executable may ignore both signals.

## Interrupted desktop upgrades

The SQLite backup includes committed WAL data, including when importing a legacy database. The desktop takes exclusive file locks on the desktop and CueMesh homes, even in isolated mode. It flushes snapshot files before publishing a backup and checkpoints the pending app version before changing managed files. POSIX builds also synchronize the containing directories after publication. A retry reuses that snapshot and resumes at the first uncommitted step. A completed launch on the same version leaves the ledger untouched.

The Windows preview launcher uses its data directory as the desktop home and runs the desktop migration gate before preparing manifests or starting the private service. The portable store is `CueMesh/cue.db`. The embedded store is `cuemesh/data/cuemesh.db`. If both are present, the snapshot preserves them separately. The launcher reserves both profile lock files from the gate through service shutdown. The child checks readiness again when it takes ownership.

Windows publishes files and snapshot directories using write-through moves. On retry, the desktop checks the original CueMesh directory and verifies the pending backup's file inventory and contents against the checkpoint. Reconnect the original directory if it has moved. A damaged snapshot requires a separate, complete recovery copy. Do not edit the checkpoint or copy another profile's database into an empty home.

If several desktop profiles use the same CueMesh home, the shared directory records the compatible app and schema versions in `.dcc-buddy-data-version`. Keep that file with the data. An interrupted migration must finish in the profile that started it. Paths that resolve to the same directory share one lock. Runtime Update and sidecar retirement also coordinate access to the user binary directory across profiles.

Snapshots preserve the version requirements without copying the live profile's ownership claim. If the user binary directory is busy or cannot be locked, the desktop records deferred maintenance and opens the workspace. The next launch rechecks the binary and its version stamp before any retirement.

An unreadable ledger, failed backup or failed step stops desktop startup before services can write to the data. Correct the underlying issue, such as insufficient disk space, and reopen the same or a newer build. Keep the ledger and snapshot together. An older binary is also blocked when a newer build has started migrating the same schema. These checks apply to builds that include this guard.

If a retired sidecar already exists with different contents, quit the desktop. Move the conflicting archived binary and its matching version stamp from `backups/retired-sidecars/<version>/` to a separate safe directory. Leave the active copies in place and retry. Identical archived copies are reused.

### Reconcile earlier Windows preview handoffs

Earlier preview launchers kept the handoff database in the desktop home selected by `DCC_BUDDY_HOME`, then `DCC_BUDDY_DATA_DIR`, or the default `~/.dcc-buddy`. The portable home now follows `-DataDirectory`. The old home can contain unrelated installed-edition records, so the launcher leaves it intact.

1. With both editions closed, take independent SQLite backups of each existing `context/handoffs-v1.sqlite3` database, including committed WAL data. Work on copies in an isolated account. Keep each database with its own audit history.
2. Run the following read-only query on each copy and compare records by `handoff_id` and `source_session_id`. Check the matching conversation before deciding which records belong to this preview.

```sql
SELECT handoff_id, source_session_id, status, updated_at
FROM handoff_records
ORDER BY handoff_id;
```

3. If the earlier database belongs exclusively to this preview and the copied preview has no handoff database, place the verified earlier backup at `<copied preview>/context/handoffs-v1.sqlite3` before first launch. Verify the IDs again after opening the matching build. If both databases contain records, keep both, inspect the earlier copy with the matching version, and reconcile missing work by ID. Never overwrite the newer ledger, replay a delivered action or transfer grants between profiles.

## Trying an older version safely

| Path | Protection and limits |
| --- | --- |
| In-app updater | Offers newer versions only. It checks the previewed version again before installing. |
| New Windows packages built with `bundle.windows.allowDowngrades=false` | MSI blocks installing a lower version over a newer installation. NSIS blocks an in-place downgrade in silent, passive or update mode. Interactive NSIS can offer to uninstall the newer version first. |
| Desktop startup with this guard | A future schema blocks startup even at the same app version. An older app also stops on a matching schema because the SQLite schema and configuration can evolve independently. Neither case restores an old snapshot. |
| Previously shipped installers and binaries, portable copies, other OS installers and uninstall/reinstall | No retroactive installer protection. An executable without this guard can write to newer data. Never point such a build at the live profile. |

### Recover a separate copy

1. Quit DCC Buddy and its services. Save a separate, complete copy of the **current** DCC Buddy home, any external CueMesh home (including the database and WAL), and the WebView profile. Record the current version and latest session IDs. Pre-upgrade snapshots omit subsequent changes and are not full profile backups.
2. In a disposable VM or separate OS account with no shared profile or running services, copy in the selected pre-upgrade snapshot. Keep the original offline. Check both the desktop ledger and the shared `cuemesh-data/.dcc-buddy-data-version` file. Use a build that supports the newer of the two app and schema versions. Older snapshots may lack the shared guard. Verify the last writer independently before opening those copies. One desktop ledger alone cannot establish compatibility. Never edit either record to bypass the guard.
3. Select the installation type that produced the snapshot. The following PowerShell example in the isolated account creates a new directory and copies only the selected database and its supporting files. If a portable snapshot lacks `cue.db`, stop and locate the corresponding offline copy. The embedded database cannot substitute for it.

```powershell
$ErrorActionPreference = 'Stop'
$snapshot = (Resolve-Path -LiteralPath (Read-Host 'Snapshot directory')).Path
$kind = Read-Host 'Enter installed or portable'
if ($kind -notin 'installed', 'portable') { throw 'Unknown installation type' }
$dbName = if ($kind -eq 'portable') { 'cue.db' } else { 'cuemesh.db' }
$source = Join-Path $snapshot "cuemesh-data/$dbName"
if (!(Test-Path -LiteralPath $source -PathType Leaf)) { throw "Missing $dbName" }
$copy = Join-Path $HOME ("dcc-buddy-recovery-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $copy | Out-Null
$env:DCC_BUDDY_HOME = $copy
$env:CUEMESH_HOME = Join-Path $copy 'CueMesh'
$data = if ($kind -eq 'portable') { $env:CUEMESH_HOME } else { Join-Path $env:CUEMESH_HOME 'data' }
New-Item -ItemType Directory -Path $data | Out-Null
$database = Join-Path $data $dbName
Copy-Item -LiteralPath $source -Destination $database
$wal = "$source-wal"
if (Test-Path -LiteralPath $wal) { Copy-Item -LiteralPath $wal -Destination $data }
$guard = Join-Path $snapshot 'cuemesh-data/.dcc-buddy-data-version'
if (Test-Path -LiteralPath $guard -PathType Leaf) {
    Copy-Item -LiteralPath $guard -Destination $env:CUEMESH_HOME
    Get-Content -Raw -LiteralPath $guard | ConvertFrom-Json | Format-List appVersion, schemaVersion
} else {
    Write-Warning 'Verify the last CueMesh writer before opening this copy. The shared version guard is missing.'
}
$manifests = Join-Path $snapshot 'manifests'
if (Test-Path -LiteralPath $manifests) {
    Copy-Item -LiteralPath $manifests -Destination $env:CUEMESH_HOME -Recurse
}
$ledger = Join-Path $snapshot 'state-ledger.json'
if (Test-Path -LiteralPath $ledger) {
    $migrations = New-Item -ItemType Directory -Path (Join-Path $copy 'migrations')
    Copy-Item -LiteralPath $ledger -Destination $migrations.FullName
    Get-Content -Raw -LiteralPath $ledger | ConvertFrom-Json | Format-List lastAppVersion, schemaVersion
}
Write-Output $database
```

4. Check the printed database path with SQLite `PRAGMA quick_check` and confirm the expected sessions. Review individual configuration files before copying them into the isolated home. Check for paths pointing back to live files. For the installed edition, start the matching executable from that shell. For the portable edition, use `.\start-preview.ps1 -DataDirectory $copy` from the matching extracted bundle in that shell. The default launcher would select another directory. Verify the expected session IDs in the running copy, then quit and confirm any test change is in the printed database. Environment overrides alone cannot isolate a historical WebView or a build that ignores them.
5. Return to the original account with the current or newer build and the **original current data**. Verify the recorded session IDs and recent settings. Export any needed older items separately and reconcile conflicts explicitly. Never replace the current database, manifests, ledger or WebView profile with the old snapshot.

## Adding a Future Migration

1. **Disk migration (`src-tauri/src/app_migration.rs`)**:
   - Increment `CURRENT_DISK_SCHEMA_VERSION`.
   - Append a new `MigrationStep { id, name, introduced_in, apply }` to `MIGRATION_STEPS`.
   - Keep every `apply` function **idempotent** (safe to re-run after an interrupted boot).
   - Add a Rust unit test proving a direct jump from `0.1.0` (`schema_version = 0`) to the new version succeeds.
2. **Frontend storage migration (`src/lib/storageMigration.ts`)**:
   - Increment `CURRENT_FRONTEND_SCHEMA_VERSION`.
   - Append a new step to `FRONTEND_MIGRATIONS`.
   - Add a Vitest case in `src/lib/storageMigration.test.ts` verifying direct jump from legacy unversioned `localStorage`.
3. **Optional Bridge Release Floor (Emergency Only)**:
   - Only when an installer/runtime breaking change makes a direct binary jump impossible for very old clients, pass `--min-direct-from <semver> --bridge-version <semver> --bridge-url <https://...>` to `scripts/ci/create-updater-manifest.mjs`.
   - Older manifests without these fields remain 100% compatible and default to direct one-shot upgrades.

## Frontend recovery

The main entry point checks storage before starting the workspace. Each migration checkpoints its schema step and keeps the original backup until the pending version completes. A restart at the same version leaves the ledger unchanged. If the ledger cannot be read, a backup or checkpoint fails, or the stored version is newer, startup stops before store hydration. Keep the original WebView profile and retry with the same or a newer build after resolving any storage quota or access problem.

While migration is pending, `schemaVersion` carries a reserved value above supported schemas and `completedSchemaVersion` records the last completed step. This prevents older schema-aware readers from discarding the pending version and backup reference. It cannot stop historical binaries from opening the workspace. Use a separate OS profile or VM for older builds. The normal schema number returns after backup rotation. Only the rebuildable bootstrap cache is cleared among active workbench keys. Completed run details stay in the original profile.
