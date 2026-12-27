# Upgrade history fixtures

These files are reviewed, public-safe snapshots of persisted data from released
versions. They are immutable history: fix or extend the migration code instead
of editing an old fixture to make a new assertion pass. A new storage format or
migration expectation adds a new fixture beside the existing ones.

`frontend/` holds WebView-owned localStorage snapshots. Tests clone each snapshot
into an in-memory storage implementation before running the current migration.
Backups created by a test must include the original values needed to recover a
preference and omit rebuildable caches, run-history keys, and unrelated keys.
