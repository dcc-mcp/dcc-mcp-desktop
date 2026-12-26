"""Isolated relocatable runtime deployment pilot (Python 3.7+ stdlib only).

Stages a minimal, self-contained application environment containing:
- a pinned CPython runtime (or caller-provided interpreter directory)
- a pinned Rust/Go CLI tool (e.g. ``fd``)
- a harmless stdio MCP JSON-RPC 2.0 server exposing ``env_probe``
- a ``dcc-mcp-runtime`` schema-v1 ``runtime/manifest.json``

Writes a complete SHA-256 ``env-lock.json`` outside the staged root, supports
offline archive export/restore to a different path, executes a sanitized
``-I -S -B`` MCP handshake + tool call, and emits structured JSON receipts
(``ready``, ``tool_call``, ``failed``, ``exit``) with actionable recovery hints.

Never modifies user PATH, global VX_HOME, browsers, subscriptions, or approvals.
"""

from __future__ import print_function

import argparse
import hashlib
import json
import os
import platform as py_platform
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

LOCK_SCHEMA_VERSION = "1"
RUNTIME_MANIFEST_SCHEMA_VERSION = "1"
DEFAULT_CORE_RANGE = ">=0.22.2,<1.0.0"
HEX64_RE = re.compile(r"^[0-9a-f]{64}$")
SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
WINDOWS_REPARSE_FLAG = 0x400

EXCLUDE_DIR_NAMES = frozenset(["__pycache__", "python.exe.WebView2", "pythonw.exe.WebView2"])
EXCLUDE_SUFFIXES = (".pyc", ".pyo")

MCP_SERVER_SOURCE = '''"""Harmless stdio MCP JSON-RPC 2.0 probe server for isolated env verification."""

import json
import os
import subprocess
import sys


def _send(payload):
    sys.stdout.write(json.dumps(payload, separators=(",", ":")) + "\\n")
    sys.stdout.flush()


def _handle_env_probe(args):
    fixture_dir = args.get("fixture_dir") or ""
    tool_exe = os.environ.get("PILOT_TOOL_EXE") or ""
    tool_name = os.environ.get("PILOT_TOOL_NAME") or ""
    tool_version_output = ""
    tool_matches = []
    if tool_exe and os.path.isfile(tool_exe):
        ver = subprocess.run(
            [tool_exe, "--version"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            universal_newlines=True,
            timeout=10,
            check=False,
        )
        tool_version_output = (ver.stdout or ver.stderr).strip()
        if fixture_dir and os.path.isdir(fixture_dir) and tool_name == "fd":
            scan = subprocess.run(
                [tool_exe, "--type", "f", ".", fixture_dir],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                universal_newlines=True,
                timeout=10,
                check=False,
            )
            if scan.returncode == 0:
                tool_matches = sorted(
                    os.path.basename(line.strip())
                    for line in scan.stdout.splitlines()
                    if line.strip()
                )
    return {
        "env_id": os.environ.get("PILOT_ENV_ID", ""),
        "python_version": ".".join(str(x) for x in sys.version_info[:3]),
        "python_executable": sys.executable,
        "python_prefix": sys.prefix,
        "isolated_flag": bool(getattr(sys.flags, "isolated", 0)),
        "no_site_flag": bool(getattr(sys.flags, "no_site", 0)),
        "vx_home": os.environ.get("VX_HOME", ""),
        "runtime_root": os.environ.get("DCC_MCP_RUNTIME_ROOT", ""),
        "path_entries": [p for p in os.environ.get("PATH", "").split(os.pathsep) if p],
        "tool_name": tool_name,
        "tool_version_output": tool_version_output,
        "tool_matches": tool_matches,
    }


def main():
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        req = json.loads(line)
        req_id = req.get("id")
        method = req.get("method")
        params = req.get("params") or {}
        if method == "initialize":
            _send({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "serverInfo": {
                        "name": "dcc-mcp-isolated-pilot",
                        "version": "0.1.0",
                    },
                    "capabilities": {"tools": {}},
                },
            })
        elif method == "notifications/initialized":
            continue
        elif method == "tools/list":
            _send({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "tools": [
                        {
                            "name": "env_probe",
                            "description": "Report isolated Python prefix, env vars, and bundled tool readback.",
                            "inputSchema": {
                                "type": "object",
                                "properties": {
                                    "fixture_dir": {"type": "string"},
                                },
                            },
                        }
                    ]
                },
            })
        elif method == "tools/call":
            name = params.get("name")
            if name != "env_probe":
                _send({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32602, "message": "Unknown tool: " + str(name)},
                })
                continue
            payload = _handle_env_probe(params.get("arguments") or {})
            _send({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [
                        {"type": "text", "text": json.dumps(payload, sort_keys=True)}
                    ],
                    "isError": False,
                },
            })
        elif method == "shutdown":
            _send({"jsonrpc": "2.0", "id": req_id, "result": None})
            return 0
        else:
            _send({
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32601, "message": "Method not found: " + str(method)},
            })
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
'''


class PilotError(Exception):
    """Structured recoverable/non-recoverable pilot failure."""

    def __init__(self, error_code, message, recovery_hint, recoverable=True):
        # type: (str, str, str, bool) -> None
        super(PilotError, self).__init__(message)
        self.error_code = error_code
        self.message = message
        self.recovery_hint = recovery_hint
        self.recoverable = recoverable

    def to_receipt(self, env_id):
        # type: (str) -> Dict[str, Any]
        return {
            "event": "failed",
            "env_id": env_id,
            "error_code": self.error_code,
            "message": self.message,
            "recoverable": self.recoverable,
            "recovery_hint": self.recovery_hint,
        }


def current_platform():
    # type: () -> str
    system = py_platform.system().lower()
    if system.startswith("win"):
        os_name = "windows"
    elif system == "darwin":
        os_name = "macos"
    else:
        os_name = system
    machine = py_platform.machine().lower()
    if machine in ("amd64", "x86_64"):
        arch = "x86_64"
    elif machine in ("arm64", "aarch64"):
        arch = "aarch64"
    else:
        arch = machine
    return "{}-{}".format(os_name, arch)


def sha256_file(path):
    # type: (Path) -> str
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while True:
            chunk = stream.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def sha256_bytes(data):
    # type: (bytes) -> str
    return hashlib.sha256(data).hexdigest()


def _is_link_or_reparse(path):
    # type: (Path) -> bool
    if path.is_symlink():
        return True
    try:
        st = path.lstat()
    except OSError:
        return False
    if stat.S_ISLNK(st.st_mode):
        return True
    return bool(getattr(st, "st_file_attributes", 0) & WINDOWS_REPARSE_FLAG)


def _validate_safe_relpath(relative):
    # type: (str) -> str
    if not relative or relative.startswith("/") or relative.startswith("\\"):
        raise PilotError(
            "path_escape",
            "Lock entry must be a non-empty relative path: {}".format(relative),
            "Regenerate the environment bundle from a clean trusted source.",
            recoverable=True,
        )
    if ":" in relative.split("/")[0]:
        raise PilotError(
            "path_escape",
            "Drive-qualified path is rejected: {}".format(relative),
            "Regenerate the environment bundle with relative POSIX paths.",
            recoverable=True,
        )
    normalized = relative.replace("\\", "/")
    parts = normalized.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise PilotError(
            "path_escape",
            "Unsafe relative path segment in lock entry: {}".format(relative),
            "Regenerate the environment bundle without traversal segments.",
            recoverable=True,
        )
    return normalized


def _resolve_inside(root, relative):
    # type: (Path, str) -> Path
    normalized = _validate_safe_relpath(relative)
    root_resolved = root.resolve()
    candidate = root_resolved / Path(*normalized.split("/"))
    try:
        candidate.resolve().relative_to(root_resolved)
    except ValueError:
        raise PilotError(
            "path_escape",
            "Resolved path escapes environment root: {}".format(relative),
            "Remove the untrusted archive and restore from a verified bundle.",
            recoverable=True,
        )
    return candidate


def _copy_tree_filtered(src, dst):
    # type: (Path, Path) -> None
    if not src.is_dir():
        raise PilotError(
            "missing_asset",
            "Source directory not found: {}".format(src),
            "Verify the pinned local VX store directory exists before staging.",
            recoverable=True,
        )
    for current, dirnames, filenames in os.walk(str(src)):
        dirnames[:] = sorted(
            d for d in dirnames if d not in EXCLUDE_DIR_NAMES
        )
        rel_dir = os.path.relpath(current, str(src))
        target_dir = dst if rel_dir == "." else dst / rel_dir
        target_dir.mkdir(parents=True, exist_ok=True)
        for filename in sorted(filenames):
            if filename.endswith(EXCLUDE_SUFFIXES):
                continue
            src_file = Path(current) / filename
            if _is_link_or_reparse(src_file):
                continue
            dst_file = target_dir / filename
            shutil.copy2(str(src_file), str(dst_file))


def _build_file_inventory(root):
    # type: (Path) -> Dict[str, str]
    inventory = {}  # type: Dict[str, str]
    root_resolved = root.resolve()
    for current, dirnames, filenames in os.walk(str(root_resolved)):
        dirnames.sort()
        filenames.sort()
        for dname in dirnames:
            dpath = Path(current) / dname
            if _is_link_or_reparse(dpath):
                raise PilotError(
                    "link_rejected",
                    "Symlink or reparse point rejected in bundle root: {}".format(dname),
                    "Stage the environment with regular files only and re-run verification.",
                    recoverable=True,
                )
        for fname in filenames:
            fpath = Path(current) / fname
            if _is_link_or_reparse(fpath):
                raise PilotError(
                    "link_rejected",
                    "Symlink or reparse point rejected in bundle root: {}".format(fname),
                    "Stage the environment with regular files only and re-run verification.",
                    recoverable=True,
                )
            rel = fpath.relative_to(root_resolved).as_posix()
            inventory[rel] = sha256_file(fpath)
    return inventory


def _find_relative_exe(base_dir, name):
    # type: (Path, str) -> Path
    candidates = [name + ".exe", name] if os.name == "nt" else [name]
    for sub in ("", "bin", "Scripts"):
        folder = base_dir if not sub else base_dir / sub
        for candidate in candidates:
            path = folder / candidate
            if path.is_file():
                return path
    raise PilotError(
        "missing_asset",
        "Executable for tool '{}' not found under {}".format(name, base_dir),
        "Provide a complete pinned tool directory containing the executable.",
        recoverable=True,
    )


def _derive_python_abi(python_version, plat):
    # type: (str, str) -> str
    parts = python_version.split(".")
    major_minor = "cp{}{}".format(parts[0], parts[1]) if len(parts) >= 2 else "cp3"
    if plat == "windows-x86_64":
        return "{}-win_amd64".format(major_minor)
    return "{}-{}".format(major_minor, plat.replace("-", "_").replace(".", "_"))


def _write_json(path, data):
    # type: (Path, Dict[str, Any]) -> bytes
    encoded = (json.dumps(data, indent=2, sort_keys=True) + "\n").encode("utf-8")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(encoded)
    return encoded


def stage_environment(
    env_id,
    root,
    lock_path,
    python_src,
    python_version,
    tool_name,
    tool_version,
    tool_src,
    source_kind="vx-store-candidate",
    build_id=None,
    plat=None,
):
    # type: (str, Path, Path, Path, str, str, str, Path, str, Optional[str], Optional[str]) -> Dict[str, Any]
    if not SAFE_ID_RE.match(env_id):
        raise PilotError(
            "invalid_input",
            "Invalid env_id: {}".format(env_id),
            "Use ASCII letters, digits, dots, underscores, or hyphens (max 64 chars).",
            recoverable=True,
        )
    root = root.resolve()
    lock_path = lock_path.resolve()
    try:
        lock_path.relative_to(root)
        raise PilotError(
            "path_escape",
            "lock_path must be stored outside the staged root.",
            "Pass a --lock path outside --root to keep the trust boundary separate.",
            recoverable=True,
        )
    except ValueError:
        pass

    if root.exists():
        raise PilotError(
            "invalid_input",
            "Target root already exists: {}".format(root),
            "Choose a fresh empty path or run cleanup first.",
            recoverable=True,
        )

    plat = plat or current_platform()
    build_id = build_id or "{}-{}".format(source_kind, tool_version)

    python_dst = root / "store" / "python" / python_version / plat
    tool_dst = root / "store" / tool_name / tool_version / plat
    _copy_tree_filtered(python_src.resolve(), python_dst)
    _copy_tree_filtered(tool_src.resolve(), tool_dst)

    python_exe = _find_relative_exe(python_dst, "python")
    tool_exe = _find_relative_exe(tool_dst, tool_name)

    server_path = root / "runtime" / "mcp_echo_server.py"
    server_path.parent.mkdir(parents=True, exist_ok=True)
    server_path.write_text(MCP_SERVER_SOURCE, encoding="utf-8")

    manifest_path = root / "runtime" / "manifest.json"
    runtime_manifest = {
        "schema_version": RUNTIME_MANIFEST_SCHEMA_VERSION,
        "runtime_id": "dcc-mcp-isolated-pilot",
        "version": "0.1.0",
        "python_version": python_version,
        "python_abi": _derive_python_abi(python_version, plat),
        "platform": plat,
        "dcc_mcp_core": DEFAULT_CORE_RANGE,
        "runtime_sha256": None,
        "signature": None,
        "adapters": [],
    }
    _write_json(manifest_path, runtime_manifest)

    inventory = _build_file_inventory(root)
    python_rel = python_exe.relative_to(root).as_posix()
    tool_rel = tool_exe.relative_to(root).as_posix()
    server_rel = server_path.relative_to(root).as_posix()
    manifest_rel = manifest_path.relative_to(root).as_posix()

    lock_doc = {
        "schema_version": LOCK_SCHEMA_VERSION,
        "env_id": env_id,
        "platform": plat,
        "runtime_manifest": manifest_rel,
        "entry": {
            "python_relpath": python_rel,
            "server_script_relpath": server_rel,
        },
        "tools": {
            "python": {
                "version": python_version,
                "source_kind": source_kind,
                "build_id": "{}-python-{}".format(source_kind, python_version),
                "entry_relpath": python_rel,
                "sha256": inventory[python_rel],
            },
            tool_name: {
                "version": tool_version,
                "source_kind": source_kind,
                "build_id": build_id,
                "entry_relpath": tool_rel,
                "sha256": inventory[tool_rel],
            },
        },
        "files": inventory,
    }
    lock_bytes = _write_json(lock_path, lock_doc)
    lock_sha256 = sha256_bytes(lock_bytes)

    return {
        "event": "staged",
        "env_id": env_id,
        "platform": plat,
        "root": str(root),
        "lock_path": str(lock_path),
        "lock_sha256": lock_sha256,
        "file_count": len(inventory),
        "python_version": python_version,
        "tool_name": tool_name,
        "tool_version": tool_version,
    }


def verify_root(root, lock_path, expected_lock_sha256, check_platform=True):
    # type: (Path, Path, str, bool) -> Tuple[Dict[str, Any], str]
    root = root.resolve()
    lock_path = lock_path.resolve()
    if not lock_path.is_file():
        raise PilotError(
            "missing_asset",
            "Lock file not found: {}".format(lock_path),
            "Provide the external env-lock.json receipt paired with this bundle.",
            recoverable=True,
        )
    if not HEX64_RE.match(expected_lock_sha256):
        raise PilotError(
            "lock_digest_mismatch",
            "Expected lock SHA-256 must be a 64-char lowercase hex string.",
            "Obtain the pinned lock_sha256 digest from your trusted release/receipt store.",
            recoverable=True,
        )
    lock_bytes = lock_path.read_bytes()
    actual_lock_sha256 = sha256_bytes(lock_bytes)
    if actual_lock_sha256 != expected_lock_sha256:
        raise PilotError(
            "lock_digest_mismatch",
            "Lock digest mismatch (expected {}, got {}).".format(
                expected_lock_sha256[:12], actual_lock_sha256[:12]
            ),
            "Refetch or restore the matching env-lock.json and verify its pinned digest.",
            recoverable=True,
        )
    lock_doc = json.loads(lock_bytes.decode("utf-8"))
    if lock_doc.get("schema_version") != LOCK_SCHEMA_VERSION:
        raise PilotError(
            "invalid_input",
            "Unsupported lock schema_version: {}".format(lock_doc.get("schema_version")),
            "Use a schema v1 env-lock.json generated by a compatible bundle tool.",
            recoverable=False,
        )
    host_platform = current_platform()
    if check_platform and lock_doc.get("platform") != host_platform:
        raise PilotError(
            "platform_mismatch",
            "Bundle targets platform '{}' but host is '{}'.".format(
                lock_doc.get("platform"), host_platform
            ),
            "Select an environment bundle built for '{}'.".format(host_platform),
            recoverable=True,
        )
    if not root.is_dir():
        raise PilotError(
            "missing_asset",
            "Environment root directory does not exist: {}".format(root),
            "Restore the environment archive to this path before launching.",
            recoverable=True,
        )

    files = lock_doc.get("files")
    if not isinstance(files, dict) or not files:
        raise PilotError(
            "invalid_input",
            "Lock file must contain a non-empty file inventory.",
            "Regenerate the environment bundle and lock file.",
            recoverable=True,
        )

    expected_set = set()
    for rel, expected_digest in files.items():
        if not isinstance(expected_digest, str) or not HEX64_RE.match(expected_digest):
            raise PilotError(
                "digest_mismatch",
                "Invalid SHA-256 entry for '{}'.".format(rel),
                "Regenerate env-lock.json from a verified bundle.",
                recoverable=True,
            )
        target = _resolve_inside(root, rel)
        if _is_link_or_reparse(target):
            raise PilotError(
                "link_rejected",
                "Symlink or reparse point rejected: {}".format(rel),
                "Remove the tampered directory and restore from the verified archive.",
                recoverable=True,
            )
        if not target.is_file():
            raise PilotError(
                "missing_asset",
                "Required bundle file is missing: {}".format(rel),
                "Re-run offline restore from the verified archive to recover missing files.",
                recoverable=True,
            )
        actual_digest = sha256_file(target)
        if actual_digest != expected_digest:
            raise PilotError(
                "digest_mismatch",
                "SHA-256 mismatch for '{}' (expected {}, got {}).".format(
                    rel, expected_digest[:12], actual_digest[:12]
                ),
                "Delete this corrupted environment root and restore from the verified archive.",
                recoverable=True,
            )
        expected_set.add(target.resolve().relative_to(root).as_posix())

    actual_set = set()
    for current, dirnames, filenames in os.walk(str(root)):
        for dname in dirnames:
            if _is_link_or_reparse(Path(current) / dname):
                raise PilotError(
                    "link_rejected",
                    "Unexpected symlink/reparse directory: {}".format(dname),
                    "Restore into a clean empty directory from the verified archive.",
                    recoverable=True,
                )
        for fname in filenames:
            fpath = Path(current) / fname
            if _is_link_or_reparse(fpath):
                raise PilotError(
                    "link_rejected",
                    "Unexpected symlink/reparse file: {}".format(fname),
                    "Restore into a clean empty directory from the verified archive.",
                    recoverable=True,
                )
            actual_set.add(fpath.resolve().relative_to(root).as_posix())

    if actual_set != expected_set:
        extras = sorted(actual_set - expected_set)
        missing = sorted(expected_set - actual_set)
        raise PilotError(
            "inventory_mismatch",
            "Bundle inventory mismatch (extra={}, missing={}).".format(
                extras[:5], missing[:5]
            ),
            "Clean the target root and restore from the verified archive.",
            recoverable=True,
        )

    return lock_doc, actual_lock_sha256


def export_archive(root, lock_path, expected_lock_sha256, archive_path):
    # type: (Path, Path, str, Path) -> Dict[str, Any]
    lock_doc, lock_sha256 = verify_root(
        root, lock_path, expected_lock_sha256, check_platform=False
    )
    archive_path = archive_path.resolve()
    archive_path.parent.mkdir(parents=True, exist_ok=True)
    root_resolved = root.resolve()
    with tarfile.open(str(archive_path), mode="w:gz") as tf:
        for rel in sorted(lock_doc["files"].keys()):
            src = _resolve_inside(root_resolved, rel)
            tf.add(str(src), arcname=rel, recursive=False)
    return {
        "event": "exported",
        "env_id": lock_doc["env_id"],
        "archive_path": str(archive_path),
        "archive_sha256": sha256_file(archive_path),
        "lock_sha256": lock_sha256,
        "file_count": len(lock_doc["files"]),
    }


def restore_archive(archive_path, lock_path, expected_lock_sha256, target_root):
    # type: (Path, Path, str, Path) -> Dict[str, Any]
    archive_path = archive_path.resolve()
    lock_path = lock_path.resolve()
    target_root = target_root.resolve()
    if not archive_path.is_file():
        raise PilotError(
            "missing_asset",
            "Archive file not found: {}".format(archive_path),
            "Provide the exported bundle archive (.tar.gz) for offline restore.",
            recoverable=True,
        )
    if target_root.exists():
        raise PilotError(
            "invalid_input",
            "Restore target already exists: {}".format(target_root),
            "Choose a fresh empty path for offline restore.",
            recoverable=True,
        )
    if not lock_path.is_file():
        raise PilotError(
            "missing_asset",
            "Lock file not found: {}".format(lock_path),
            "Provide the external env-lock.json receipt paired with this archive.",
            recoverable=True,
        )
    lock_bytes = lock_path.read_bytes()
    actual_lock_sha256 = sha256_bytes(lock_bytes)
    if actual_lock_sha256 != expected_lock_sha256:
        raise PilotError(
            "lock_digest_mismatch",
            "Lock digest mismatch before restore.",
            "Obtain the matching env-lock.json and trusted lock_sha256 digest.",
            recoverable=True,
        )
    lock_doc = json.loads(lock_bytes.decode("utf-8"))
    if lock_doc.get("platform") != current_platform():
        raise PilotError(
            "platform_mismatch",
            "Archive targets platform '{}' but host is '{}'.".format(
                lock_doc.get("platform"), current_platform()
            ),
            "Restore an archive built for '{}'.".format(current_platform()),
            recoverable=True,
        )

    target_root.mkdir(parents=True, exist_ok=False)
    try:
        with tarfile.open(str(archive_path), mode="r:gz") as tf:
            for member in tf.getmembers():
                if not member.isfile():
                    raise PilotError(
                        "link_rejected",
                        "Non-regular archive member rejected: {}".format(member.name),
                        "Use a verified bundle archive containing only regular files.",
                        recoverable=True,
                    )
                dest = _resolve_inside(target_root, member.name)
                dest.parent.mkdir(parents=True, exist_ok=True)
                extracted = tf.extractfile(member)
                if extracted is None:
                    raise PilotError(
                        "missing_asset",
                        "Unable to read archive member: {}".format(member.name),
                        "Re-export the bundle archive from a verified environment.",
                        recoverable=True,
                    )
                with dest.open("wb") as out:
                    shutil.copyfileobj(extracted, out)
        verified_lock, _ = verify_root(
            target_root, lock_path, expected_lock_sha256, check_platform=True
        )
    except Exception:
        shutil.rmtree(str(target_root), ignore_errors=True)
        raise

    return {
        "event": "restored",
        "env_id": verified_lock["env_id"],
        "root": str(target_root),
        "lock_sha256": actual_lock_sha256,
        "file_count": len(verified_lock["files"]),
        "offline": True,
    }


def _sanitized_env(root, env_id, isolated_vx_home, tool_exe, tool_name):
    # type: (Path, str, Path, Path, str) -> Dict[str, str]
    isolated_tmp = isolated_vx_home / "tmp"
    isolated_tmp.mkdir(parents=True, exist_ok=True)
    env = {
        "PATH": str(tool_exe.parent),
        "VX_HOME": str(isolated_vx_home),
        "DCC_MCP_RUNTIME_ROOT": str(root),
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONUTF8": "1",
        "TMP": str(isolated_tmp),
        "TEMP": str(isolated_tmp),
        "PILOT_ENV_ID": env_id,
        "PILOT_TOOL_EXE": str(tool_exe),
        "PILOT_TOOL_NAME": tool_name,
    }
    if os.name == "nt":
        for key in ("SYSTEMROOT", "WINDIR"):
            val = os.environ.get(key)
            if val:
                env[key] = val
    return env


def run_probe(root, lock_path, expected_lock_sha256, isolated_vx_home, fixture_dir=None, timeout=20):
    # type: (Path, Path, str, Path, Optional[Path], int) -> List[Dict[str, Any]]
    lock_doc, lock_sha256 = verify_root(
        root, lock_path, expected_lock_sha256, check_platform=True
    )
    root = root.resolve()
    isolated_vx_home = isolated_vx_home.resolve()
    isolated_vx_home.mkdir(parents=True, exist_ok=True)

    entry = lock_doc["entry"]
    python_exe = _resolve_inside(root, entry["python_relpath"])
    server_script = _resolve_inside(root, entry["server_script_relpath"])
    tools = lock_doc["tools"]
    tool_name = next(name for name in sorted(tools.keys()) if name != "python")
    tool_info = tools[tool_name]
    tool_exe = _resolve_inside(root, tool_info["entry_relpath"])

    env = _sanitized_env(root, lock_doc["env_id"], isolated_vx_home, tool_exe, tool_name)
    argv = [str(python_exe), "-I", "-S", "-B", str(server_script)]

    receipts = []  # type: List[Dict[str, Any]]
    proc = None
    try:
        proc = subprocess.Popen(
            argv,
            cwd=str(root),
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            universal_newlines=True,
        )

        def rpc(req_id, method, params=None):
            # type: (int, str, Optional[Dict[str, Any]]) -> Dict[str, Any]
            assert proc is not None and proc.stdin is not None and proc.stdout is not None
            msg = {"jsonrpc": "2.0", "id": req_id, "method": method}
            if params is not None:
                msg["params"] = params
            proc.stdin.write(json.dumps(msg, separators=(",", ":")) + "\n")
            proc.stdin.flush()
            line = proc.stdout.readline()
            if not line:
                err = proc.stderr.read() if proc.stderr else ""
                raise PilotError(
                    "protocol_error",
                    "MCP server closed stdout unexpectedly during '{}': {}".format(
                        method, err.strip()
                    ),
                    "Verify the isolated Python runtime and server script integrity.",
                    recoverable=True,
                )
            resp = json.loads(line)
            if "error" in resp:
                raise PilotError(
                    "protocol_error",
                    "MCP error during '{}': {}".format(method, resp["error"]),
                    "Check MCP server compatibility and retry with a clean restore.",
                    recoverable=True,
                )
            return resp["result"]

        init_res = rpc(
            1,
            "initialize",
            {
                "protocolVersion": "2024-11-05",
                "clientInfo": {"name": "isolated-env-pilot", "version": "0.1.0"},
                "capabilities": {},
            },
        )
        list_res = rpc(2, "tools/list", {})
        tool_names = [t["name"] for t in list_res.get("tools", [])]

        call_args = {}
        if fixture_dir is not None:
            call_args["fixture_dir"] = str(fixture_dir.resolve())
        call_res = rpc(
            3,
            "tools/call",
            {"name": "env_probe", "arguments": call_args},
        )
        text = call_res["content"][0]["text"]
        probe = json.loads(text)

        receipts.append({
            "event": "ready",
            "env_id": lock_doc["env_id"],
            "root": str(root),
            "platform": lock_doc["platform"],
            "lock_sha256": lock_sha256,
            "python_version": probe["python_version"],
            "python_prefix": probe["python_prefix"],
            "tool_name": tool_name,
            "tool_version": tool_info["version"],
            "isolated_env": bool(
                probe["isolated_flag"]
                and probe["no_site_flag"]
                and probe["vx_home"] == str(isolated_vx_home)
                and probe["path_entries"] == [str(tool_exe.parent)]
            ),
            "mcp_server_info": init_res.get("serverInfo"),
            "tool_names": tool_names,
        })
        receipts.append({
            "event": "tool_call",
            "env_id": lock_doc["env_id"],
            "tool_name": "env_probe",
            "ok": not bool(call_res.get("isError", False)),
            "result": probe,
        })
        rpc(4, "shutdown", {})
        exit_code = proc.wait(timeout=timeout)
    except OSError as exc:
        raise PilotError(
            "launch_failed",
            "Failed to start isolated MCP runtime: {}".format(exc),
            "Restore the bundle into a clean path and verify antivirus/ACL permissions.",
            recoverable=True,
        )
    finally:
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)

    receipts.append({
        "event": "exit",
        "env_id": lock_doc["env_id"],
        "exit_code": exit_code,
        "cleaned_up": True,
        "other_envs_affected": False,
    })
    return receipts


def cleanup_environment(root, env_id):
    # type: (Path, str) -> Dict[str, Any]
    resolved = root.resolve()
    removed = False
    if resolved.exists():
        shutil.rmtree(str(resolved))
        removed = True
    return {
        "event": "exit",
        "env_id": env_id,
        "exit_code": 0,
        "cleaned_up": removed,
        "other_envs_affected": False,
    }


def _emit(payload, receipt_file=None):
    # type: (Any, Optional[Path]) -> None
    text = json.dumps(payload, indent=2, sort_keys=True)
    if receipt_file is not None:
        receipt_file.parent.mkdir(parents=True, exist_ok=True)
        receipt_file.write_text(text + "\n", encoding="utf-8")
    print(text)


def main(argv=None):
    # type: (Optional[List[str]]) -> int
    parser = argparse.ArgumentParser(description="Isolated relocatable runtime deployment pilot")
    parser.add_argument("--receipt", help="Optional path to write JSON receipt output")
    sub = parser.add_subparsers(dest="command")

    p_stage = sub.add_parser("stage")
    p_stage.add_argument("--env-id", required=True)
    p_stage.add_argument("--root", required=True)
    p_stage.add_argument("--lock", required=True)
    p_stage.add_argument("--python-src", required=True)
    p_stage.add_argument("--python-version", required=True)
    p_stage.add_argument("--tool-name", required=True)
    p_stage.add_argument("--tool-version", required=True)
    p_stage.add_argument("--tool-src", required=True)
    p_stage.add_argument("--source-kind", default="vx-store-candidate")
    p_stage.add_argument("--build-id", default=None)
    p_stage.add_argument("--platform", default=None)

    p_export = sub.add_parser("export")
    p_export.add_argument("--root", required=True)
    p_export.add_argument("--lock", required=True)
    p_export.add_argument("--expected-lock-sha256", required=True)
    p_export.add_argument("--archive", required=True)

    p_restore = sub.add_parser("restore")
    p_restore.add_argument("--archive", required=True)
    p_restore.add_argument("--lock", required=True)
    p_restore.add_argument("--expected-lock-sha256", required=True)
    p_restore.add_argument("--target", required=True)

    p_probe = sub.add_parser("run-probe")
    p_probe.add_argument("--env-id", default="unknown")
    p_probe.add_argument("--root", required=True)
    p_probe.add_argument("--lock", required=True)
    p_probe.add_argument("--expected-lock-sha256", required=True)
    p_probe.add_argument("--vx-home", required=True)
    p_probe.add_argument("--fixture-dir", default=None)

    p_clean = sub.add_parser("cleanup")
    p_clean.add_argument("--env-id", required=True)
    p_clean.add_argument("--root", required=True)

    args = parser.parse_args(argv)
    if not args.command:
        parser.error("A subcommand is required")

    receipt_path = Path(args.receipt) if args.receipt else None
    env_id = getattr(args, "env_id", "unknown")

    try:
        if args.command == "stage":
            result = stage_environment(
                env_id=args.env_id,
                root=Path(args.root),
                lock_path=Path(args.lock),
                python_src=Path(args.python_src),
                python_version=args.python_version,
                tool_name=args.tool_name,
                tool_version=args.tool_version,
                tool_src=Path(args.tool_src),
                source_kind=args.source_kind,
                build_id=args.build_id,
                plat=args.platform,
            )
        elif args.command == "export":
            result = export_archive(
                root=Path(args.root),
                lock_path=Path(args.lock),
                expected_lock_sha256=args.expected_lock_sha256,
                archive_path=Path(args.archive),
            )
        elif args.command == "restore":
            result = restore_archive(
                archive_path=Path(args.archive),
                lock_path=Path(args.lock),
                expected_lock_sha256=args.expected_lock_sha256,
                target_root=Path(args.target),
            )
        elif args.command == "run-probe":
            result = run_probe(
                root=Path(args.root),
                lock_path=Path(args.lock),
                expected_lock_sha256=args.expected_lock_sha256,
                isolated_vx_home=Path(args.vx_home),
                fixture_dir=Path(args.fixture_dir) if args.fixture_dir else None,
            )
        elif args.command == "cleanup":
            result = cleanup_environment(Path(args.root), args.env_id)
        else:
            parser.error("Unsupported command: " + str(args.command))
            return 2
    except PilotError as exc:
        _emit(exc.to_receipt(env_id), receipt_path)
        return 1

    _emit(result, receipt_path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
