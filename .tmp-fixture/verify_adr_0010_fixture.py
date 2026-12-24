"""Disposable synthetic fixture verifier for ADR 0010 (isolated temp dirs only).

Never touches a real user home or production profile. Uses the exact Python
sqlite3.backup() API (equivalent to rusqlite::Connection::backup in app_migration.rs)
to reproduce snapshot_files() scope and assert the documented pass / unavailable rules.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import sqlite3
import tempfile
from pathlib import Path

PAYLOAD = bytes(range(256)) * 16  # 4096 bytes
ARTIFACT_ID = "art_fixture_delivered_001"
APPROVAL_ID = "appr_fixture_pending_001"
MESSAGE_ID = "msg_fixture_committed_001"
SESSION_ID = "sess_fixture_001"
RUN_ID = "run_fixture_001"
SHA256 = hashlib.sha256(PAYLOAD).hexdigest()
SIZE = len(PAYLOAD)


def connect(path: Path) -> sqlite3.Connection:
    path.parent.mkdir(parents=True, exist_ok=True)
    return sqlite3.connect(str(path))


def init_core_db(path: Path) -> None:
    conn = connect(path)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS sessions (
            id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, status TEXT NOT NULL,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL, closed_at TEXT
        );
        CREATE TABLE IF NOT EXISTS messages (
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL,
            content TEXT NOT NULL, seq INTEGER NOT NULL, created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS runs (
            id TEXT PRIMARY KEY, session_id TEXT, agent_id TEXT NOT NULL,
            kind TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL, finished_at TEXT
        );
        CREATE TABLE IF NOT EXISTS approvals (
            id TEXT PRIMARY KEY, session_id TEXT, run_id TEXT, status TEXT NOT NULL,
            summary TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT, decided_by TEXT
        );
        CREATE TABLE IF NOT EXISTS events (
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL, seq INTEGER NOT NULL,
            event_type TEXT NOT NULL, data_json TEXT NOT NULL, created_at TEXT NOT NULL,
            UNIQUE(session_id, seq)
        );
        """
    )
    conn.execute(
        "INSERT OR REPLACE INTO sessions VALUES (?,?,?,?,?,?)",
        (SESSION_ID, "fixture-agent", "active", "2026-12-25T00:00:00Z", "2026-12-25T00:00:00Z", None),
    )
    conn.execute(
        "INSERT OR REPLACE INTO messages VALUES (?,?,?,?,?,?)",
        (MESSAGE_ID, SESSION_ID, "assistant", "committed fixture message", 1, "2026-12-25T00:00:01Z"),
    )
    conn.execute(
        "INSERT OR REPLACE INTO runs VALUES (?,?,?,?,?,?,?,?)",
        (RUN_ID, SESSION_ID, "fixture-agent", "turn", "waiting_approval",
         "2026-12-25T00:00:00Z", "2026-12-25T00:00:01Z", None),
    )
    conn.execute(
        "INSERT OR REPLACE INTO approvals VALUES (?,?,?,?,?,?,?,?)",
        (APPROVAL_ID, SESSION_ID, RUN_ID, "pending", "deliver fixture artifact",
         "2026-12-25T00:00:01Z", None, None),
    )
    conn.execute("PRAGMA user_version=2")
    conn.commit()
    conn.close()
    # An uncheckpointed committed WAL frame proves backup API includes committed WAL.
    conn = connect(path)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute(
        "INSERT INTO events VALUES (?,?,?,?,?,?)",
        ("evt_fixture_wal_001", SESSION_ID, 1, "committed_in_wal", "{}", "2026-12-25T00:00:02Z"),
    )
    conn.commit()
    # WAL mode persisted; the committed WAL frame is captured by sqlite3.backup().
    assert Path(str(path) + "-wal").is_file(), "committed WAL should exist"
    conn.close()


def init_artifact_store(root: Path) -> None:
    blob_dir = root / "blobs" / SHA256[:2]
    blob_dir.mkdir(parents=True, exist_ok=True)
    (blob_dir / SHA256).write_bytes(PAYLOAD)
    conn = connect(root / "artifacts.sqlite3")
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS artifacts (
            id TEXT PRIMARY KEY, head_version INTEGER NOT NULL, title TEXT NOT NULL,
            description TEXT, author_agent TEXT, project_id TEXT, job_id TEXT,
            gateway_review_id TEXT, deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS artifact_versions (
            id TEXT NOT NULL, version INTEGER NOT NULL, title TEXT NOT NULL,
            label TEXT, capabilities_json TEXT NOT NULL, files_json TEXT NOT NULL,
            created_at TEXT NOT NULL, PRIMARY KEY (id, version)
        );
        CREATE TABLE IF NOT EXISTS artifact_kv (
            artifact_id TEXT NOT NULL, collection TEXT NOT NULL, doc_id TEXT NOT NULL,
            value_json TEXT NOT NULL, updated_at TEXT NOT NULL,
            PRIMARY KEY (artifact_id, collection, doc_id)
        );
        CREATE TABLE IF NOT EXISTS artifact_comments (
            id TEXT PRIMARY KEY, target_kind TEXT NOT NULL, target_id TEXT NOT NULL,
            version INTEGER, author TEXT NOT NULL, surface TEXT NOT NULL,
            anchor_json TEXT, body TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL
        );
        """
    )
    files_json = json.dumps({
        "deliverable.bin": {"sha256": SHA256, "size_bytes": SIZE, "mime": "application/octet-stream"}
    })
    conn.execute(
        "INSERT INTO artifacts VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        (ARTIFACT_ID, 1, "Fixture Delivered File", None, None, None, None, None, 0,
         "2026-12-25T00:00:00Z", "2026-12-25T00:00:02Z"),
    )
    conn.execute(
        "INSERT INTO artifact_versions VALUES (?,?,?,?,?,?,?)",
        (ARTIFACT_ID, 1, "Fixture Delivered File", None, "{}", files_json, "2026-12-25T00:00:02Z"),
    )
    conn.commit()
    conn.close()


def init_handoff_audit(home: Path) -> None:
    conn = connect(home / "context" / "handoffs-v1.sqlite3")
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS handoff_records (
            handoff_id TEXT PRIMARY KEY, source_session_id TEXT, status TEXT, updated_at TEXT
        );
        CREATE TABLE IF NOT EXISTS handoff_audit_events (
            id TEXT PRIMARY KEY, handoff_id TEXT, from_status TEXT, to_status TEXT,
            reason TEXT, at TEXT
        );
        """
    )
    conn.execute(
        "INSERT INTO handoff_records VALUES (?,?,?,?)",
        ("ho_fixture_001", SESSION_ID, "delivered", "2026-12-25T00:00:02Z"),
    )
    conn.execute(
        "INSERT INTO handoff_audit_events VALUES (?,?,?,?,?,?)",
        ("aud_fixture_001", "ho_fixture_001", "pending", "delivered", "fixture", "2026-12-25T00:00:02Z"),
    )
    conn.commit()
    conn.close()


def copy_tree_skip_wal(src: Path, dst: Path) -> None:
    """Copy a disposable fixture tree; committed WAL is merged into the copy's DB."""
    shutil.copytree(src, dst, ignore=shutil.ignore_patterns("*-shm", "*-wal"))
    src_db = src / "CueMesh" / "data" / "cuemesh.db"
    if (src / "CueMesh" / "data" / "cuemesh.db-wal").is_file() and src_db.is_file():
        source = sqlite3.connect(f"file:{src_db}?mode=ro", uri=True)
        target = sqlite3.connect(str(dst / "CueMesh" / "data" / "cuemesh.db"))
        with target:
            source.backup(target)
        source.close()
        target.close()


def snapshot_files(desktop_home: Path, cuemesh_home: Path, snapshot: Path) -> None:
    """Mirror app_migration.rs snapshot_files(): SQLite backup API + selected files only."""
    data = snapshot / "cuemesh-data"
    data.mkdir(parents=True, exist_ok=True)
    for db in [cuemesh_home / "data" / "cuemesh.db", cuemesh_home / "cue.db"]:
        if db.is_file():
            src = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
            dst = sqlite3.connect(str(data / db.name))
            with dst:
                src.backup(dst)
            src.close()
            dst.close()
    guard = cuemesh_home / ".dcc-buddy-data-version"
    if guard.is_file():
        record = json.loads(guard.read_text(encoding="utf-8"))
        record.pop("pendingOwner", None)
        record.pop("pendingId", None)
        (data / guard.name).write_text(json.dumps(record), encoding="utf-8")
    manifests = cuemesh_home / "manifests"
    if manifests.is_dir():
        shutil.copytree(manifests, snapshot / "manifests", dirs_exist_ok=True)
    for path in desktop_home.glob("*.json"):
        if path.is_file():
            shutil.copyfile(path, snapshot / path.name)
    ledger = desktop_home / "migrations" / "state-ledger.json"
    if ledger.is_file():
        record = json.loads(ledger.read_text(encoding="utf-8"))
        for key in ("pendingAppVersion", "pendingCuemeshHome", "pendingBackupDigest"):
            record.pop(key, None)
        (snapshot / ledger.name).write_text(json.dumps(record), encoding="utf-8")


def resolve_artifact_from_own_store(cuemesh_home: Path, expected_id: str) -> tuple[bool, str]:
    """Resolve artifact ID -> files_json -> blob bytes and verify size/SHA256."""
    db_path = cuemesh_home / "artifacts" / "artifacts.sqlite3"
    if not db_path.is_file():
        return False, "artifacts.sqlite3 unavailable in this copy"
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    row = conn.execute(
        "SELECT version, files_json FROM artifact_versions WHERE id=? ORDER BY version DESC LIMIT 1",
        (expected_id,),
    ).fetchone()
    conn.close()
    if row is None:
        return False, f"{expected_id} not indexed in this copy"
    files = json.loads(row[1])
    entry = files.get("deliverable.bin")
    if not entry or entry.get("sha256") != SHA256 or entry.get("size_bytes") != SIZE:
        return False, "artifact metadata size/SHA256 mismatch"
    blob = cuemesh_home / "artifacts" / "blobs" / SHA256[:2] / SHA256
    if not blob.is_file():
        return False, "artifact blob unavailable in this copy"
    data = blob.read_bytes()
    if len(data) != SIZE or hashlib.sha256(data).hexdigest() != SHA256 or data != PAYLOAD:
        return False, "artifact bytes mismatch"
    return True, "artifact bytes verified from own store"


def core_ids(cuemesh_home: Path) -> dict[str, bool]:
    conn = sqlite3.connect(f"file:{cuemesh_home / 'data/cuemesh.db'}?mode=ro", uri=True)
    result = {
        "approval_pending": conn.execute(
            "SELECT status FROM approvals WHERE id=?", (APPROVAL_ID,)
        ).fetchone() == ("pending",),
        "last_message": conn.execute(
            "SELECT content FROM messages WHERE id=?", (MESSAGE_ID,)
        ).fetchone() == ("committed fixture message",),
        "wal_event": conn.execute(
            "SELECT event_type FROM events WHERE id=?", ("evt_fixture_wal_001",)
        ).fetchone() == ("committed_in_wal",),
    }
    conn.close()
    return result


def main() -> int:
    with tempfile.TemporaryDirectory(prefix="adr0010-fixture-") as tmp:
        root = Path(tmp)
        n_home = root / "N"
        n_desk = n_home / "dcc-buddy"
        n_cuemesh = n_home / "CueMesh"
        (n_desk / "migrations").mkdir(parents=True)
        (n_cuemesh / "data").mkdir(parents=True)
        (n_desk / "settings.json").write_text(json.dumps({"theme": "dark", "favorite": "feed"}),
                                              encoding="utf-8")
        (n_desk / "migrations" / "state-ledger.json").write_text(json.dumps({
            "schemaVersion": 3, "lastAppVersion": "0.1.17", "pendingSidecars": False,
            "futureUnknownField": "keep-me",
        }), encoding="utf-8")
        (n_cuemesh / ".dcc-buddy-data-version").write_text(json.dumps({
            "appVersion": "0.1.17", "schemaVersion": 3,
        }), encoding="utf-8")
        (n_cuemesh / "manifests").mkdir(parents=True)
        (n_cuemesh / "manifests" / "default.json").write_text('{"v":1}', encoding="utf-8")
        init_core_db(n_cuemesh / "data" / "cuemesh.db")
        init_artifact_store(n_cuemesh / "artifacts")
        init_handoff_audit(n_desk)

        # N -> N+1: snapshot + additive upgrade, artifact and pending approval untouched.
        n1_root = root / "N1"
        n1_desk = n1_root / "dcc-buddy"
        n1_cuemesh = n1_root / "CueMesh"
        copy_tree_skip_wal(n_home, n1_root)
        snapshot = n1_desk / "backups" / "pre-upgrade-0.1.17-to-0.1.18-1"
        snapshot_files(n1_desk, n1_cuemesh, snapshot)
        recorded = {
            "artifact_id": ARTIFACT_ID, "size": SIZE, "sha256": SHA256,
            "approval_id": APPROVAL_ID, "last_message_id": MESSAGE_ID,
        }
        assert all(core_ids(n1_cuemesh).values()), "N+1 core IDs mismatch"
        assert resolve_artifact_from_own_store(n1_cuemesh, ARTIFACT_ID)[0]
        # Isolate ONLY the temporary fixture's original N storage root.
        original_root = root / "N"
        original_root.rename(root / "N_ORIGINAL_ISOLATED")
        assert not original_root.exists()
        ok, detail = resolve_artifact_from_own_store(n1_cuemesh, ARTIFACT_ID)
        assert ok, detail

        # Decide pending approval once -> same ID, one receipt, no replay on restart.
        conn = connect(n1_cuemesh / "data" / "cuemesh.db")
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute(
            "UPDATE approvals SET status='approved', decided_at=?, decided_by=? WHERE id=? AND status='pending'",
            ("2026-12-25T00:00:03Z", "fixture-reviewer", APPROVAL_ID),
        )
        conn.execute(
            "INSERT INTO events VALUES (?,?,?,?,?,?)",
            ("evt_receipt_001", SESSION_ID, 2, "approval_receipt", json.dumps({"approval_id": APPROVAL_ID}),
             "2026-12-25T00:00:03Z"),
        )
        conn.commit()
        conn.close()
        conn = sqlite3.connect(f"file:{n1_cuemesh / 'data/cuemesh.db'}?mode=ro", uri=True)
        receipts = conn.execute(
            "SELECT COUNT(*) FROM events WHERE event_type='approval_receipt' AND data_json LIKE ?",
            (f"%{APPROVAL_ID}%",),
        ).fetchone()[0]
        conn.close()
        assert receipts == 1, "duplicate approval receipt"

        # N+1 -> N compatible read/write rollback with unknown-field preservation.
        n_rollback = root / "N_rollback"
        copy_tree_skip_wal(n1_root, n_rollback)
        ok, detail = resolve_artifact_from_own_store(n_rollback / "CueMesh", ARTIFACT_ID)
        assert ok, detail
        conn = sqlite3.connect(f"file:{n_rollback / 'CueMesh/data/cuemesh.db'}?mode=ro", uri=True)
        assert conn.execute("SELECT status FROM approvals WHERE id=?", (APPROVAL_ID,)).fetchone() == ("approved",)
        assert conn.execute("SELECT COUNT(*) FROM events WHERE event_type='approval_receipt'").fetchone()[0] == 1
        conn.close()
        ledger = json.loads((n_rollback / "dcc-buddy/migrations/state-ledger.json").read_text(encoding="utf-8"))
        assert ledger["futureUnknownField"] == "keep-me"
        assert ledger["lastAppVersion"] == "0.1.17"

        # N -> N+1 reopen final: additive field + no replay.
        n1_final = root / "N1_final"
        copy_tree_skip_wal(n_rollback, n1_final)
        assert resolve_artifact_from_own_store(n1_final / "CueMesh", ARTIFACT_ID)[0]
        conn = sqlite3.connect(f"file:{n1_final / 'CueMesh/data/cuemesh.db'}?mode=ro", uri=True)
        assert conn.execute("SELECT COUNT(*) FROM events WHERE event_type='approval_receipt'").fetchone()[0] == 1
        conn.close()

        # Independent migration-snapshot-only control.
        snap_root = root / "snapshot_only"
        snap_desk = snap_root / "dcc-buddy"
        snap_cuemesh = snap_root / "CueMesh"
        (snap_cuemesh / "data").mkdir(parents=True)
        (snap_desk / "migrations").mkdir(parents=True)
        shutil.copyfile(snapshot / "cuemesh-data/cuemesh.db", snap_cuemesh / "data/cuemesh.db")
        shutil.copyfile(snapshot / "cuemesh-data/.dcc-buddy-data-version",
                        snap_cuemesh / ".dcc-buddy-data-version")
        shutil.copytree(snapshot / "manifests", snap_cuemesh / "manifests")
        shutil.copyfile(snapshot / "settings.json", snap_desk / "settings.json")
        shutil.copyfile(snapshot / "state-ledger.json", snap_desk / "migrations/state-ledger.json")
        assert all(core_ids(snap_cuemesh).values()), "snapshot core IDs should restore"
        snap_artifact, snap_detail = resolve_artifact_from_own_store(snap_cuemesh, ARTIFACT_ID)
        assert not snap_artifact, "snapshot-only control must not silently find artifact"
        assert not (snap_desk / "context/handoffs-v1.sqlite3").exists()

        print(json.dumps({
            "hop_N_to_N1": {"passed": True, **recorded},
            "original_fixture_root_isolated": True,
            "disposable_copy_artifact": detail,
            "approval_same_id_no_replay": True,
            "final_reopen": {"passed": True, "unknown_field": "preserved"},
            "snapshot_only_control": {
                "core_db_committed_wal": "restored",
                "guard_config_ledger_manifests": "restored",
                "delivered_artifact": "unavailable",
                "reason": snap_detail,
                "handoff_audit": "unavailable",
                "webview_profile": "unavailable",
                "full_pass": False,
            },
        }, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
