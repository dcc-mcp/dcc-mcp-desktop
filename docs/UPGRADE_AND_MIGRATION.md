# Cross-Version Upgrade & Data Migration Contract

DCC Buddy (`dcc-mcp-desktop`) guarantees **direct multi-version upgrades** (for example, jumping straight from `v0.1.0` to `v0.2.0` after skipping multiple intermediate releases) without forcing users to install every intermediate release one by one.

## Architecture Overview

Every upgrade traverses four coordinated layers:

| Layer | Owner | Mechanism |
| --- | --- | --- |
| **1. Binary Installer & Manifest** | `src-tauri/src/app_updater.rs`, `scripts/ci/create-updater-manifest.mjs` | Full signed platform installers (`NSIS`, `MSI`, `.app.tar.gz`, `.AppImage`) via `latest.json` (never fragile delta chains), plus optional `min_direct_from` / `bridge_release` gating if a future breaking installer change ever requires a bridge version. |
| **2. Disk Data & Sidecar Migration** | `src-tauri/src/app_migration.rs` | Runs synchronously at Tauri `.setup()` before any subsystem opens SQLite or launches sidecars. Persists `<dcc_buddy_home>/migrations/state-ledger.json`, snapshots user data into `<dcc_buddy_home>/backups/pre-upgrade-<from>-to-<to>-<ts>/` (newest 5 retained), and executes ordered idempotent steps `1..=N` in one pass. |
| **3. Embedded CueMesh SQLite & Web UI** | `src-tauri/src/cuemesh_host.rs` | Runs ordered SQLite migrations (`SqliteStore::migrate()`) on the backed-up DB and extracts embedded Web UI assets via atomic staging swap (`web-ui.staging-<pid>` -> `web-ui`) so orphaned assets never accumulate across jumps. |
| **4. Frontend Browser / WebView2 Storage** | `src/lib/storageMigration.ts`, `src/main.tsx` | Runs synchronously before React/Zustand hydrates. Persists `dcc_desktop_storage_ledger`, takes a compact pre-upgrade backup (newest 3 retained), executes ordered idempotent steps `1..=N`, clears ephemeral caches on version jumps, and preserves user settings. |

## Core Guarantees

1. **Direct Jump Equivalence**: Jumping directly `0.1.0 -> 0.2.0` executes steps `1 -> 2 -> 3` in exact deterministic order and converges to the same state as installing `0.1.0 -> 0.1.5 -> 0.2.0`.
2. **Works for Both In-App & Manual Installers**: Migration detection compares the persistent ledger's `schemaVersion` & `lastAppVersion` against the running binary version, so manual installer downloads from GitHub Releases run the exact same migration pipeline as in-app auto-updates.
3. **Automatic Pre-Upgrade Backup & Bounded Retention**: Before mutating disk or storage state across a version/schema jump, critical user files (`cuemesh.db`, `manifests/`, config JSONs, ledger) are snapshotted automatically, keeping the newest 5 disk backups and 3 storage backups.
4. **Sidecar Override Reconciliation**: Stale user-bin sidecar overrides (e.g. an old `0.1.0` sidecar in `~/.dcc-mcp/bin`) that are older than the freshly upgraded release's bundled sidecars are safely retired to `backups/retired-sidecars/` so newer bundled sidecars are never shadowed.
5. **Downgrade Safety Guard**: Running an older binary against a newer `schema_version` never mutates or overwrites the ledger; it sets `downgradeDetected: true` and preserves on-disk state.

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
