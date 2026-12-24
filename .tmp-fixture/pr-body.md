Summary

Add ADR 0010 for cross-channel data compatibility between Stable, Beta, and Preview builds, decoupling data schema versions from application SemVer while preserving all existing guards, WAL-consistent snapshots, exclusive locks, and pending resume checkpoints.

- Distinguish the four storage layers and document the exact scope of `snapshot_files()`: SQLite backup API includes committed WAL, but only selected stores, guard, config, and ledger are copied; external CueMesh home, artifact store, WebView profile, and handoff/audit databases are outside the snapshot.
- Define a single schema-vs-SemVer version naming scheme, additive unknown-field preservation, shared guard non-downgrade, pending sidecar reconciliation, and a split between read-only probing and write migration for CueMesh SQLite.
- Specify an isolated N -> N+1 -> N -> N+1 synthetic fixture carrying one delivered artifact with ID, size, and SHA256 plus a pending approval and last committed message; assert byte-level artifact resolution from the disposable copy's own artifacts store, same-ID approval completion without replay, and an independent migration-snapshot-only control that marks missing external outputs unavailable rather than full pass.
- Keep existing hard-block, read-only zero-write, unknown-field, and Beta-newer-than-Stable boundaries; record CueMesh #180 as read-concurrency work that does not establish mobile responsiveness.

Verification

- Ran a disposable synthetic fixture using Python's sqlite3.backup() to mirror the snapshot API: committed WAL restored, artifact ID/size/SHA256 and actual bytes verified from the copy's own artifacts store after isolating only the temporary original fixture root, same-ID approval receipt with no replay, unknown ledger field preserved, and snapshot-only control reported delivered artifact, handoff/audit DB, and WebView profile as unavailable (full_pass=false).
- Confirmed against `main` sources (`app_migration.rs`, `UPGRADE_AND_MIGRATION.md`, `storageMigration.ts`) and the pinned CueMesh SQLite migration source; no user data or production version modified.

