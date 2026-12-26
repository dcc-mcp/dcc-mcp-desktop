"""Unit and integration tests for scripts/runtime/isolated_env_pilot.py."""

import importlib.util
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT_PATH = (
    Path(__file__).resolve().parents[1] / "runtime" / "isolated_env_pilot.py"
)
SPEC = importlib.util.spec_from_file_location("isolated_env_pilot", str(SCRIPT_PATH))
pilot = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(pilot)


def _create_python_shim(folder, version_label):
    folder.mkdir(parents=True, exist_ok=True)
    if os.name == "nt":
        # Lightweight shim delegating to the running test interpreter without
        # duplicating a full CPython directory during unit tests.
        cmd = folder / "python.exe"
        # Use a tiny wrapper script launched via sys.executable is not possible
        # as .exe, so unit tests copy the real python only when needed or use a
        # real helper launcher test; here we write a .cmd shim on non-probe paths
        # and copy stdlib-less launcher in probe tests via real sys.executable.
        cmd.write_bytes(b"shim-" + version_label.encode("ascii"))
    else:
        exe = folder / "python"
        exe.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        exe.chmod(0o755)


def _create_tool_fixture(folder, name, version_label):
    folder.mkdir(parents=True, exist_ok=True)
    if os.name == "nt":
        exe = folder / (name + ".exe")
        exe.write_bytes(b"tool-" + name.encode("ascii") + b"-" + version_label.encode("ascii"))
    else:
        exe = folder / name
        exe.write_text("#!/bin/sh\necho '{} {}'\n".format(name, version_label), encoding="utf-8")
        exe.chmod(0o755)


class IsolatedEnvPilotTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="dcc-pilot-test-"))
        self.src_py_a = self.tmp / "src" / "py-a"
        self.src_tool_a = self.tmp / "src" / "tool-a"
        _create_python_shim(self.src_py_a, "3.11.18")
        _create_tool_fixture(self.src_tool_a, "fd", "10.4.1")

    def tearDown(self):
        shutil.rmtree(str(self.tmp), ignore_errors=True)

    def _stage_sample(self, env_id="env-a", plat=None, py_ver="3.11.18", tool_ver="10.4.1"):
        root = self.tmp / "staged" / env_id
        lock_path = self.tmp / "locks" / (env_id + ".lock.json")
        receipt = pilot.stage_environment(
            env_id=env_id,
            root=root,
            lock_path=lock_path,
            python_src=self.src_py_a,
            python_version=py_ver,
            tool_name="fd",
            tool_version=tool_ver,
            tool_src=self.src_tool_a,
            plat=plat,
        )
        return root, lock_path, receipt

    def test_stage_export_restore_to_new_path_and_manifest_schema(self):
        root, lock_path, staged = self._stage_sample()
        self.assertEqual(staged["event"], "staged")
        self.assertEqual(len(staged["lock_sha256"]), 64)

        manifest = json.loads((root / "runtime" / "manifest.json").read_text(encoding="utf-8"))
        for key in (
            "schema_version",
            "runtime_id",
            "version",
            "python_version",
            "python_abi",
            "platform",
            "dcc_mcp_core",
            "runtime_sha256",
            "signature",
            "adapters",
        ):
            self.assertIn(key, manifest)
        self.assertEqual(manifest["schema_version"], "1")

        lock_doc = json.loads(lock_path.read_text(encoding="utf-8"))
        for rel in lock_doc["files"].keys():
            self.assertFalse(os.path.isabs(rel))
            self.assertNotIn(":", rel)
        self.assertEqual(lock_doc["tools"]["fd"]["version"], "10.4.1")
        self.assertNotIn("token", json.dumps(lock_doc).lower())

        archive = self.tmp / "exports" / "env-a.tar.gz"
        exported = pilot.export_archive(root, lock_path, staged["lock_sha256"], archive)
        self.assertEqual(exported["event"], "exported")
        self.assertTrue(archive.is_file())

        restored_root = self.tmp / "relocated" / "env-a"
        restored = pilot.restore_archive(
            archive, lock_path, staged["lock_sha256"], restored_root
        )
        self.assertEqual(restored["event"], "restored")
        self.assertTrue(restored["offline"])
        self.assertTrue((restored_root / "runtime" / "mcp_echo_server.py").is_file())

    def test_missing_asset_reports_recoverable_error(self):
        root, lock_path, staged = self._stage_sample()
        (root / "runtime" / "mcp_echo_server.py").unlink()
        with self.assertRaises(pilot.PilotError) as ctx:
            pilot.verify_root(root, lock_path, staged["lock_sha256"])
        self.assertEqual(ctx.exception.error_code, "missing_asset")
        self.assertTrue(ctx.exception.recoverable)
        self.assertIn("restore", ctx.exception.recovery_hint.lower())

    def test_digest_mismatch_reports_recoverable_error(self):
        root, lock_path, staged = self._stage_sample()
        target = root / "runtime" / "mcp_echo_server.py"
        target.write_text(target.read_text(encoding="utf-8") + "\n# tampered\n", encoding="utf-8")
        with self.assertRaises(pilot.PilotError) as ctx:
            pilot.verify_root(root, lock_path, staged["lock_sha256"])
        self.assertEqual(ctx.exception.error_code, "digest_mismatch")
        self.assertTrue(ctx.exception.recoverable)
        self.assertIn("restore", ctx.exception.recovery_hint.lower())

    def test_inventory_mismatch_rejects_extra_file(self):
        root, lock_path, staged = self._stage_sample()
        (root / "unexpected.txt").write_text("stray", encoding="utf-8")
        with self.assertRaises(pilot.PilotError) as ctx:
            pilot.verify_root(root, lock_path, staged["lock_sha256"])
        self.assertEqual(ctx.exception.error_code, "inventory_mismatch")

    def test_lock_digest_mismatch_rejected(self):
        root, lock_path, _ = self._stage_sample()
        with self.assertRaises(pilot.PilotError) as ctx:
            pilot.verify_root(root, lock_path, "0" * 64)
        self.assertEqual(ctx.exception.error_code, "lock_digest_mismatch")

    def test_platform_mismatch_rejected(self):
        root, lock_path, staged = self._stage_sample(plat="linux-aarch64")
        with self.assertRaises(pilot.PilotError) as ctx:
            pilot.verify_root(root, lock_path, staged["lock_sha256"], check_platform=True)
        self.assertEqual(ctx.exception.error_code, "platform_mismatch")

    def test_path_escape_rejected(self):
        with self.assertRaises(pilot.PilotError) as ctx:
            pilot._resolve_inside(self.tmp, "../outside.txt")
        self.assertEqual(ctx.exception.error_code, "path_escape")

    def test_two_envs_cleanup_isolation(self):
        root_a, lock_a, staged_a = self._stage_sample(env_id="env-a", py_ver="3.11.18", tool_ver="10.4.1")
        root_b, lock_b, staged_b = self._stage_sample(env_id="env-b", py_ver="3.12.16", tool_ver="10.4.2")
        clean_receipt = pilot.cleanup_environment(root_a, "env-a")
        self.assertEqual(clean_receipt["event"], "exit")
        self.assertTrue(clean_receipt["cleaned_up"])
        self.assertFalse(clean_receipt["other_envs_affected"])
        self.assertFalse(root_a.exists())
        verified_b, _ = pilot.verify_root(root_b, lock_b, staged_b["lock_sha256"])
        self.assertEqual(verified_b["env_id"], "env-b")


if __name__ == "__main__":
    unittest.main()
