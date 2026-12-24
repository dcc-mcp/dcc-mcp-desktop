# ADR 0010 · Cross-channel data compatibility and N/N-1 acceptance matrix

Status: Proposed (design only; no production implementation or release change).
Last verified: 2026-12-25 against `dcc-mcp-desktop` `main` and the pinned `dcc-mcp/cuemesh` revision in `src-tauri/Cargo.toml`.

## Context

Users switching between Stable, Beta, and Preview channels, or rolling back one release (`N -> N-1`), currently hit a startup block even when the on-disk data schema has not changed. This ADR separates **data schema compatibility** from **application SemVer**, defines the minimum implementable contract, and specifies the isolated synthetic acceptance matrix. It preserves all existing guards and does not claim retroactive compatibility for already-shipped binaries.

### Verified current behavior

- **Layer 1 — Installer and manifest**: `src-tauri/tauri.conf.json` sets `bundle.windows.allowDowngrades=false`; `src-tauri/src/app_updater.rs` and `scripts/ci/create-updater-manifest.mjs` provide full signed installers and direct-jump `latest.json` with optional `min_direct_from` / `bridge_release`.
- **Layer 2 — Desktop disk and sidecar**: `src-tauri/src/app_migration.rs` (`CURRENT_DISK_SCHEMA_VERSION = 3`) persists `<dcc_buddy_home>/migrations/state-ledger.json` (`StateLedger`) and `<cuemesh_home>/.dcc-buddy-data-version` (`CueMeshGuard`). `migrate()` sets `downgrade_detected = true` when `ledger.schema_version` or `guard.schema_version` exceeds 3, **or** when `previous`, `shared_version`, or `pending` app SemVer exceeds the running version. `pending_sidecars == true` also calls `step_2_reconcile_user_bin_sidecars` on a same-schema boot. Neither `StateLedger` nor `CueMeshGuard` has `#[serde(flatten)]`, so an older writer rewriting them drops unknown fields.
- **Layer 3 — Embedded CueMesh SQLite**: the pinned `dcc-mcp/cuemesh` `crates/cuemesh-persist/src/sqlite_migration.rs` calls `version()` (reading `PRAGMA user_version`, rejecting `< 0` or `> STEPS.len()`) **before** `PRAGMA journal_mode = WAL`; `migrate()` additionally runs `subscription_migration::sqlite` and `memory_fts::migrate_sqlite_fts` (write repairs) on an already-current database. `crates/cuemesh-persist/tests/migrations.rs` and `tests/e2e/migration-roundtrip.py` cover round-trip and future-schema rejection.
- **Layer 4 — Frontend WebView storage**: `src/lib/storageMigration.ts` (`CURRENT_FRONTEND_SCHEMA_VERSION = 3`) uses `CHECKPOINT_SCHEMA = Number.MAX_SAFE_INTEGER` during pending migrations and blocks when `schemaVersion > 3` **or** `compareSimpleSemver(runningVersion, lastAppVersion) < 0` **or** `pendingAppVersion` is newer. Completed ledgers are rewritten as plain JSON objects, so an older schema-aware reader can discard unknown fields.

### Public evidence (bounded claims)

- [OpenAI Codex](https://github.com/openai/codex) (`codex-rs/state/migrations`, `codex-rs/state/src`, plus `goals_migrations`, `logs_migrations`, `memory_migrations`, `queue_migrations`, `rollout_images_migrations`, `thread_history_migrations` as sibling migration sets): forward-only SQLx migrations in a local SQLite state store; **SQLx checksum drift** (for example CRLF/LF changes) or moving to an older binary after newer migrations ran produces startup validation errors. Public recovery backs up `sessions/` JSONL history and resets/quarantines state SQLite files. This is checksum/downgrade validation, **not** an endorsement of arbitrary downgrade writes.
- [CueMesh #180](https://github.com/dcc-mcp/cuemesh/pull/180) routes read-only inbox and Work persistence queries through a reader pool so reads can proceed while a SQLite writer is held. It is a **read-concurrency improvement**, not proof of mobile approval latency or phone responsiveness. If a real Roam pilot later observes slow approvals, separately distinguish an active writer from full-count scans; do not expand this ADR's scope preemptively.
- `docs/UPGRADE_AND_MIGRATION.md` explicitly states that pre-upgrade snapshots are **not full profile backups**; external CueMesh home, WebView profile, handoff/audit stores, and artifact stores need separate consideration.

## Snapshot scope: what the current backup API does and does not cover

`snapshot_files()` in `src-tauri/src/app_migration.rs` opens each selected SQLite database read-only and calls `rusqlite::Connection::backup()`, so **committed WAL frames are included** in a single self-contained file. It then copies:

1. `<cuemesh_home>/data/cuemesh.db` (and the legacy `.cuemesh/data/cuemesh.db` import source) and `<cuemesh_home>/cue.db` (portable), written under `cuemesh-data/` in the snapshot.
2. `<cuemesh_home>/.dcc-buddy-data-version` with `pendingOwner` and `pendingId` stripped (preserving the compatibility floor without copying the live ownership claim).
3. `<cuemesh_home>/manifests/` (recursive file copy).
4. Root `*.json` config files in `<dcc_buddy_home>` (`config_files()` uses `fs::metadata`, which follows symlinks: it resolves regular file contents into the snapshot and does not copy symlinks themselves; directories and dangling links are ignored).
5. `<dcc_buddy_home>/migrations/state-ledger.json`, written at the snapshot root as `<snapshot>/state-ledger.json` with pending checkpoint fields cleared.

When `CUEMESH_HOME` points outside `<dcc_buddy_home>`, `snapshot_files()` still copies that home's selected database (`data/cuemesh.db` via `database_source()`, plus portable `cue.db`), `.dcc-buddy-data-version` guard, and `manifests/` into the snapshot; only the **remaining contents** of that external directory are excluded. It always excludes `<cuemesh_home>/artifacts/` (CueMesh `ArtifactStore`: `artifacts.sqlite3` plus content-addressed `blobs/`), `<cuemesh_home>/web-ui/`, `<dcc_buddy_home>/context/handoffs-v1.sqlite3` (handoff records and `handoff_audit_events`), other `context/` or `reports/` stores, the WebView2 / browser profile, and arbitrary user output files. `create_pre_upgrade_backup()` atomically publishes the staging directory and retains the newest 5 snapshots; pruning keeps the active snapshot. **No real data loss was observed**; this is a scope boundary of the existing backup mechanism, not a claim of loss or a mandate to expand full backup implementation in this ADR.

### Storage ownership map for acceptance fixtures

| State | Canonical location on `main` / pinned CueMesh | In pre-upgrade snapshot? |
| --- | --- | --- |
| Desktop ledger & shared guard | `migrations/state-ledger.json`, `cuemesh-data/.dcc-buddy-data-version` | Yes (pending claims cleared) |
| CueMesh core DB | `cuemesh/data/cuemesh.db` or portable `cue.db` (SQLite backup API includes committed WAL) | Yes |
| Manifests & root config JSON | `manifests/`, root `*.json` | Yes |
| Delivered artifact & bytes | `<cuemesh_home>/artifacts/artifacts.sqlite3` (`artifacts`, `artifact_versions`, `artifact_kv`, `artifact_comments`) + `blobs/<sha[0..2]>/<sha256>`; default root `CUEMESH_ARTIFACTS_DIR` or `<CUEMESH_HOME>/artifacts` | **No** |
| Pending approval & committed messages | CueMesh core DB `approvals`, `messages`, `runs`, `events` | Yes (DB only) |
| Handoff & audit trail | `<dcc_buddy_home>/context/handoffs-v1.sqlite3` (`handoff_records`, `handoff_audit_events`) | **No** |
| WebView storage & profile | WebView2 / browser profile (`dcc_desktop_storage_ledger`, preferences) | **No** |
| External CueMesh home (`CUEMESH_HOME` outside `<dcc_buddy_home>`) | Selected database (`data/cuemesh.db` / `cue.db`), `.dcc-buddy-data-version` guard, and `manifests/` | **Yes** (those selected items only; other contents such as `artifacts/` and `web-ui/` are **No**) |

CueMesh's `sqlite_migration.rs` baseline creates `sessions`, `messages`, `tasks`, `usage_records`, `runs`, `events`, `approvals`, `prompt_requests`, `session_imports`, `agent_plugin_overrides`, `channel_inbox`, and `channel_sessions` — **no `attachments` table**. Delivered files in this contract are artifacts in the separate `ArtifactStore` above (`artifact_versions.files_json` carries `sha256` and `size_bytes`, with bytes in `blobs/`); do not invent an `attachments` table in fixtures.

## Decision

Decouple schema compatibility from app SemVer for the `N / N-1` window. Keep existing WAL snapshots, exclusive locks, `pending*` resume checkpoints, `CHECKPOINT_SCHEMA`, `pending_sidecars` reconciliation, and `allowDowngrades: false`. Do not promise unbounded historical downgrade writes and do not expand the full-backup implementation here.

### 1. Single version-domain naming

Use **schema integer domains** for schema compatibility and **SemVer domains** only for app/runtime capability floors. Never compare a schema integer to `binary_version`:

| Field | Domain | Meaning |
| --- | --- | --- |
| `schemaVersion` (desktop ledger / frontend), `schema_version` (shared guard), `PRAGMA user_version` (CueMesh DB) | Integer schema step | Version of the on-disk storage layout |
| `minReaderSchemaVersion`, `minWriterSchemaVersion` | Integer schema floor | Lowest binary schema support required to read / write this state |
| `minCompatibleAppVersion` (optional, only when a non-schema runtime break occurs) | SemVer string | Lowest app version able to handle the state; absent when schema alone decides |
| `lastAppVersion`, `appVersion` | SemVer string | Audit / cache-invalidation / upgrade telemetry; **not** a standalone hard block once schema and capability floors are compatible |
| `requiredFeatures: string[]` | Capability flags | Features an older binary cannot safely ignore during writes |

All new fields are **optional and additive**; absent fields preserve current strict behavior. `pendingAppVersion`, `pendingCuemeshHome`, `pendingBackupDigest`, `migrationId`, `pendingOwner`, `pendingId`, and `CHECKPOINT_SCHEMA` remain **hard resume guards** and are never bypassed. `pendingSidecars` is **not** a hard resume guard: on a same-schema boot it triggers a non-blocking deferred maintenance retry of `step_2_reconcile_user_bin_sidecars`, whose failure is recorded in `report.warnings` without blocking startup or claiming a full downgrade pass (see `migrate()` in `src-tauri/src/app_migration.rs`).

### 2. Read-only probe vs write migration (CueMesh SQLite)

1. **Read-only probe**: before WAL mode, `PRAGMA user_version` plus an optional additive `schema_meta` row/table (`schema_version`, `min_reader_schema_version`, `min_writer_schema_version`, `required_features`) are inspected on a read-only connection. `user_version > STEPS.len()` still rejects unless an explicit compatible floor is declared by the same data. No writes, no WAL switch, no `subscription_migration::sqlite`, no `memory_fts::migrate_sqlite_fts`, no `PRAGMA journal_mode = WAL` on a blocked or read-only path.
2. **Write migration / repair**: only after mode selection grants write access does `configure()` set `PRAGMA journal_mode = WAL` and `migrate()` run ordered steps and repairs under the write reservation. `read_only` and hard-block branches produce **zero byte writes** to DB, WAL, SHM, ledger, guard, and storage.

### 3. Unknown-field preservation and shared guard

- Add `#[serde(flatten)] extra: serde_json::Map<String, serde_json::Value>` to `StateLedger` and `CueMeshGuard` so rewriting a ledger or shared guard preserves unknown keys, and propagate the same rule to `FrontendStorageLedger` (preserve unknown top-level ledger keys on rewrite).
- `N-1` must never lower `lastAppVersion`, `appVersion`, or `schemaVersion` on a shared `CueMeshGuard`, and must never adjust the version floor of a CueMesh home shared with another profile. In compatible read/write mode, `N-1` may perform allowed writes only; when a same-schema startup has `pending_sidecars == true`, `step_2_reconcile_user_bin_sidecars` still runs as today and its result is recorded in `report.warnings` without claiming a full downgrade pass.
- `get_migration_status` / `inspect_profile_compatibility` continue to report `downgradeDetected` and the `requiredVersion` **only** when ledger, guard, or native error explicitly states a floor; an unknown floor stays empty and is never guessed. Status distinguishes `compatible`, `read_only`, and `blocked`; UI presentation belongs to the separate guidance task and is not duplicated here.

### 4. Mode selection matrix (`N-1` opening data written by `N`)

| Condition | Mode | Allowed actions | Required behavior |
| --- | --- | --- | --- |
| Same `schemaVersion`, no hard `pending*` / `CHECKPOINT_SCHEMA`, no unknown `requiredFeatures`, shared guard compatible, `minCompatibleAppVersion` absent or `<= N-1` | **Compatible read/write** | Open workspace, read all existing IDs, allowed writes | Preserve unknown JSON keys and unknown DB columns; do not downgrade `lastAppVersion` or shared guard floor; `pending_sidecars` deferred reconciliation still allowed |
| Newer `schemaVersion` with `minReaderSchemaVersion <= N-1` and `minWriterSchemaVersion <= N-1`, no unknown `requiredFeatures`, `minCompatibleAppVersion` absent or `<= N-1` | **Compatible read/write (bumped schema)** | Open workspace, read all existing IDs, allowed writes | Same preservation and shared-guard non-downgrade rules as the same-schema row; bumping `schemaVersion` alone is not a blocker when both schema floors admit `N-1` |
| `minCompatibleAppVersion > N-1` (non-schema runtime break, regardless of compatible schema floors) | **Hard block** | None | Zero writes; surface recovery guidance with the declared `minCompatibleAppVersion` floor (never guessed); do not open even read-only |
| Newer `schemaVersion` with `minReaderSchemaVersion <= N-1` but `minWriterSchemaVersion > N-1` (or unknown write feature) | **Read-only fallback** | Inspect and export sessions, approvals, messages | Reject all mutations before touching SQLite, ledger, guard, or storage; zero-write assertion; `minCompatibleAppVersion <= N-1` still required |
| Newer `schemaVersion` with `minReaderSchemaVersion > N-1`, or unknown future schema with no compatible floor | **Hard block** | None | Zero writes; surface recovery guidance with explicit floor or `unavailable` |
| Any in-flight migration (`pendingAppVersion`, `pendingOwner`, `CHECKPOINT_SCHEMA`, damaged backup) | **Hard block** | None | Require completion by owning profile or newer build; never bypass guard |
| Corrupt ledger, invalid guard, or `PRAGMA user_version < 0` / `> STEPS.len()` without compatible metadata | **Hard block** | None | Preserve files byte-for-byte; surface recovery instructions |

### 5. Additive-first migrations and expand-contract

- **Additive default**: nullable columns, new tables, optional JSON properties with safe defaults; unknown-field preservation on ledger/settings rewrite.
- **Breaking change (expand-contract)**: release `N` writes both old and new representations while keeping `minWriterSchemaVersion <= N-1`; release `N+1` switches reads to the new representation and retires the old one only after `N` is widely adopted. Bump `minReaderSchemaVersion` / `minWriterSchemaVersion` in the release that actually breaks `N-1`.
- **Old-write reconciliation before switching reads**: `N-1` is permitted to write only the old representation during the dual-write phase, so `N+1` **must not** switch reads to the new representation until it has synchronized/reconciled every divergent `N-1` write into the new representation (or blocks `N-1` writers from producing divergent updates before the cutover). The cutover gate is an explicit reconciliation pass over old-representation writes with the shared guard/reservation held; reading the new representation alone without that pass is a contract violation and can surface stale data.
- **Preview isolation**: breaking Preview work uses a separate profile (`DCC_BUDDY_HOME` / `CUEMESH_HOME` / WebView profile). Never auto-restore an older pre-upgrade snapshot over newer state and never let an older binary strip or ignore guards.
- **Beta newer than Stable**: a Beta build with a higher SemVer but the same compatible schema must not treat `lastAppVersion` alone as an open blocker; when it carries a breaking schema it declares the floor and blocks or opens read-only by the matrix above. Already-shipped binaries without this contract still block and cannot be retroactively fixed.

## Isolated synthetic fixture acceptance matrix (N -> N+1 -> N -> N+1)

Run only in disposable temporary directories. **Never** isolate, chmod, rename, move, or make inaccessible a real user home, `~/.dcc-buddy`, real `CUEMESH_HOME`, real WebView profile, or real artifact directory. The fixture uses explicit `MigrationRuntimePaths` plus isolated `CUEMESH_HOME` / `CUEMESH_ARTIFACTS_DIR` / `DCC_BUDDY_HOME` equivalents; the "original storage root unavailable" step applies **only to the temporary fixture's own original root**.

### Shared seed (created in `N` before the first hop)

- One delivered file with **artifact ID**, **size**, and **SHA256**: create a deterministic byte payload (for example 4096 bytes of repeating pattern), record `artifact_id`, `size_bytes`, and `sha256`, write it into `<fixture_cuemesh_home>/artifacts/blobs/<sha[0..2]>/<sha256>` and index it in `<fixture_cuemesh_home>/artifacts/artifacts.sqlite3` (`artifacts`, `artifact_versions.files_json`, `artifact_kv`).
- One **pending approval** in CueMesh core DB `approvals` (`id`, `session_id`, `run_id`, `status='pending'`, `summary`, `created_at`), plus the matching `runs` / `events` row.
- The **most recent committed message** in `messages` (`id`, `session_id`, `role`, `content`, `seq`, `created_at`) with a known ID and body.
- One new session/task/attachment reference and one settings key with an additive field unknown to `N`, to exercise unknown-field preservation.

### Hop-by-hop assertions

| Hop / case | Pass criteria (all required) | Fail / `unavailable` rule |
| --- | --- | --- |
| `N -> N+1` (upgrade) | Sequential steps run deterministically; backup created with committed WAL included; artifact ID/size/SHA256, pending approval ID, and last committed message ID preserved; unknown fields kept | Any ID or byte mismatch fails |
| Original fixture storage root isolated/unavailable at `N+1` | Only the **temporary fixture's** original storage root is renamed / made inaccessible; the disposable copy still resolves the artifact **from its own** `<fixture_cuemesh_home>/artifacts/` index + `blobs/` using the recorded ID, size, and SHA256 and verifies **actual bytes** (not a card label or cached UI) | Any fallback read from the isolated original root fails the case |
| `N+1 -> N` (compatible read/write rollback) | Same schema and no hard pending checkpoint: `N` reads the same artifact ID/size/SHA256 and actual bytes, pending approval ID and last committed message ID; allowed `N` writes succeed; `N` does not lower shared guard floor or `lastAppVersion`; unknown JSON keys survive | Blocking on `lastAppVersion` alone in a fixed build is a regression |
| `N+1 -> N` (bumped schema, compatible read/write) | `schemaVersion` advanced by `N+1` while `minReaderSchemaVersion <= N` and `minWriterSchemaVersion <= N`, no unknown `requiredFeatures`, `minCompatibleAppVersion` absent or `<= N`: `N` opens read/write, preserves artifact ID/size/SHA256 and actual bytes, pending approval ID and last committed message ID, keeps unknown columns/JSON keys, and does not lower the shared guard floor | Blocking solely because `schemaVersion` increased is a regression; any floor violation fails |
| `N+1 -> N` approval lifecycle | Pending approval and its completion receipt use the **same approval ID**; deciding once produces exactly one receipt and no replay on restart | Duplicate receipt, changed ID, or replay fails |
| `N -> N+1` (reopen final) | Reopening `N+1` preserves unknown fields added by `N`, allowed `N` writes, and the artifact bytes/SHA256; no replay of the decided approval | Missing additive field or replay fails |
| **Independent `migration-snapshot-only` control** | Recover **only** the `pre-upgrade-*` snapshot from the disposable fixture into a separate disposable home; explicitly report which data it restores: core CueMesh DB (including committed WAL), shared guard (claims cleared), manifests, root config JSON, desktop ledger (pending cleared). Verify restored sessions, approvals, and last message by ID. Then check artifact bytes/SHA256 **from that copy's own artifact store**: because `artifacts/` is absent from `snapshot_files()`, report `unavailable` / failed byte verification for the delivered file, handoff/audit store, WebView profile, and external output | **Never** report full pass because a card or ID is visible; missing external output is explicitly `unavailable`, not success |
| `minCompatibleAppVersion > N` | `N` refuses startup (hard block) with **zero writes** to DB/WAL/SHM, ledger, guard, and storage, and reports the declared floor | Opening read-only or writing any byte fails |
| Incompatible future schema | `minReaderSchemaVersion > N` or unknown `PRAGMA user_version > STEPS.len()` with no floor: `N` refuses startup with **zero writes** to DB/WAL/SHM, ledger, guard, and storage | Any byte change fails |
| Read-only fallback | `minReaderSchemaVersion <= N < minWriterSchemaVersion`: `N` opens for inspection/export; mutation attempts rejected before any write; zero-write assertion | Any mutation or write fails |
| Interrupted upgrade / power-loss | `pendingAppVersion`, `pendingOwner`, `CHECKPOINT_SCHEMA`, and damaged/missing backup continue to block `N-1` and resume in `N+1` using the verified WAL-consistent snapshot | Guard bypass or snapshot substitution fails |
| Direct jump (`0.1.0 -> N+1`) | Sequential deterministic steps converge to the same state as step-by-step upgrades | Divergence fails |
| Beta newer than Stable | Same compatible schema: higher Beta SemVer in `lastAppVersion` does not block `N-1`; breaking Beta schema declares floor and follows `blocked` / `read_only` | SemVer-only blanket block in fixed builds fails |

All zero-write assertions compare byte-for-byte snapshots of the entire temporary fixture (including `-wal` / `-shm`, ledger, guard, and storage JSON) before and after the attempted open. Recovery guidance and UI presentation follow the separate startup-recovery task; this matrix only defines data-layer verdicts.

## Cross-repository ownership and rollout

| Order | Repo | PR boundary | Release gate |
| --- | --- | --- | --- |
| 1 | `dcc-mcp/cuemesh` | Optional `schema_meta` fields; split read-only probe from WAL/migration writes; keep future `user_version` rejection; extend `crates/cuemesh-persist/tests/migrations.rs` and `tests/e2e/migration-roundtrip.py` | Unit + round-trip + zero-write future-schema rejection pass in isolated temp dirs |
| 2 | `dcc-mcp/dcc-mcp-desktop` | `serde(flatten)` on `StateLedger` / `CueMeshGuard`; decouple `lastAppVersion` from hard block in `app_migration.rs` and `storageMigration.ts`; shared guard non-downgrade; `pending_sidecars` and `get_migration_status` reason + explicit floor (unknown left empty) | Rust unit tests, Vitest migration tests, and `vx just validate` pass |
| 3 | `dcc-mcp/dcc-mcp-desktop` (verification only) | Execute this ADR's isolated synthetic fixture matrix including artifact byte/SHA256 check and independent snapshot-only control; no implementation change implied by this ADR | All pass criteria green; external-output gaps recorded as `unavailable` |
| 4 | Release / Preview ops | Preview with breaking schema defaults to an isolated profile; rollback target checks `minReaderSchemaVersion` / `minWriterSchemaVersion` | Release checklist confirms compatible rollback target or explicit fail-forward |

## Rollback policy

- **Same compatible schema (both builds adopt this contract)**: binary rollback keeps sessions, IDs, settings, and artifact bytes intact without restoring snapshots.
- **Breaking schema or unpatched historical `N-1`**: automatic in-place downgrade remains disabled (`allowDowngrades: false`). Stay on `N` (fail forward) or inspect a pre-upgrade snapshot in a **separate isolated recovery copy**. Snapshot-only recovery cannot restore artifacts, handoff/audit DB, WebView profile, or external outputs; obtain a complete copy first. Never overwrite live current data.
- **Emergency stop**: halt Beta/Preview rollout by pulling the manifest update and leave upgraded homes guarded.

## Non-goals

- Retroactively fixing already-shipped `N-1` binaries that block on `lastAppVersion` or `PRAGMA user_version > STEPS.len()`.
- Expanding `snapshot_files()` into a full profile backup or modifying real user data or production version pointers.
- Treating CueMesh #180 reader pool as evidence of phone/mobile approval responsiveness, or preemptively expanding into Roam pilot writer/count-scan optimization.
- Unbounded historical downgrade writes (`N-2`, `N-3`, ...), weakening existing guards, or duplicating the user-facing recovery UI work.
