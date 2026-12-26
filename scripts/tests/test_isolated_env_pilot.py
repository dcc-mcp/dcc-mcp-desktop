"""Unit and integration tests for scripts/runtime/isolated_env_pilot.py."""

import importlib.util
import io
import json
import os
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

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
        host = pilot.current_platform()
        other_plat = "linux-aarch64" if host != "linux-aarch64" else "linux-x86_64"
        root, lock_path, staged = self._stage_sample(plat=other_plat)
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

    def test_stage_rejects_existing_lock_and_invalid_inputs(self):
        _, existing_lock, _ = self._stage_sample(env_id="env-existing")
        original_bytes = existing_lock.read_bytes()
        with self.assertRaises(pilot.PilotError) as ctx:
            pilot.stage_environment(
                env_id="env-overwrite",
                root=self.tmp / "staged" / "env-overwrite",
                lock_path=existing_lock,
                python_src=self.src_py_a,
                python_version="3.11.18",
                tool_name="fd",
                tool_version="10.4.1",
                tool_src=self.src_tool_a,
            )
        self.assertEqual(ctx.exception.error_code, "invalid_input")
        self.assertEqual(existing_lock.read_bytes(), original_bytes)

        bad_cases = [
            {"tool_name": "python"},
            {"tool_name": "PYTHON"},
            {"tool_name": "../fd"},
            {"python_version": "3.11/../18"},
            {"tool_version": "1.0/bad"},
            {"plat": "Windows/x64"},
        ]
        for idx, overrides in enumerate(bad_cases):
            kwargs = {
                "env_id": "env-bad-{}".format(idx),
                "root": self.tmp / "staged" / "env-bad-{}".format(idx),
                "lock_path": self.tmp / "locks" / "env-bad-{}.lock.json".format(idx),
                "python_src": self.src_py_a,
                "python_version": "3.11.18",
                "tool_name": "fd",
                "tool_version": "10.4.1",
                "tool_src": self.src_tool_a,
            }
            kwargs.update(overrides)
            with self.assertRaises(pilot.PilotError) as ctx:
                pilot.stage_environment(**kwargs)
            self.assertEqual(ctx.exception.error_code, "invalid_input")

    def test_export_and_cli_receipt_reject_root_and_lock_paths(self):
        root, lock_path, staged = self._stage_sample(env_id="env-out")
        lock_before = lock_path.read_bytes()

        with self.assertRaises(pilot.PilotError) as ctx:
            pilot.export_archive(root, lock_path, staged["lock_sha256"], root / "bundle.tar.gz")
        self.assertEqual(ctx.exception.error_code, "path_escape")

        with self.assertRaises(pilot.PilotError) as ctx:
            pilot.export_archive(root, lock_path, staged["lock_sha256"], lock_path)
        self.assertEqual(ctx.exception.error_code, "path_escape")
        self.assertEqual(lock_path.read_bytes(), lock_before)

        # CLI --receipt inside staged root must fail before staging creates root.
        new_root = self.tmp / "staged" / "env-cli-bad"
        new_lock = self.tmp / "locks" / "env-cli-bad.lock.json"
        stdout_buf = io.StringIO()
        with redirect_stdout(stdout_buf):
            code = pilot.main([
                "--receipt", str(new_root / "receipt.json"),
                "stage",
                "--env-id", "env-cli-bad",
                "--root", str(new_root),
                "--lock", str(new_lock),
                "--python-src", str(self.src_py_a),
                "--python-version", "3.11.18",
                "--tool-name", "fd",
                "--tool-version", "10.4.1",
                "--tool-src", str(self.src_tool_a),
            ])
        self.assertEqual(code, 1)
        self.assertFalse(new_root.exists())
        self.assertFalse(new_lock.exists())
        receipt = json.loads(stdout_buf.getvalue())
        self.assertEqual(receipt["event"], "failed")
        self.assertEqual(receipt["error_code"], "path_escape")

        # CLI --receipt pointing at lock must leave lock untouched.
        stdout_buf = io.StringIO()
        with redirect_stdout(stdout_buf):
            code = pilot.main([
                "--receipt", str(lock_path),
                "export",
                "--root", str(root),
                "--lock", str(lock_path),
                "--expected-lock-sha256", staged["lock_sha256"],
                "--archive", str(self.tmp / "exports" / "ok.tar.gz"),
            ])
        self.assertEqual(code, 1)
        self.assertEqual(lock_path.read_bytes(), lock_before)

    def test_restore_preserves_posix_mode_and_strips_special_bits(self):
        payload = b"#!/bin/sh\nexit 0\n"
        archive = self.tmp / "exports" / "mode.tar.gz"
        archive.parent.mkdir(parents=True, exist_ok=True)
        with tarfile.open(str(archive), mode="w:gz") as tf:
            info = tarfile.TarInfo(name="bin/tool")
            info.size = len(payload)
            info.mode = 0o4755  # setuid + rwxr-xr-x
            tf.addfile(info, io.BytesIO(payload))

        lock_doc = {
            "schema_version": "1",
            "env_id": "env-mode",
            "platform": pilot.current_platform(),
            "runtime_manifest": "bin/tool",
            "entry": {"python_relpath": "bin/tool", "server_script_relpath": "bin/tool"},
            "tools": {"python": {}, "fd": {}},
            "files": {"bin/tool": pilot.sha256_bytes(payload)},
        }
        lock_path = self.tmp / "locks" / "mode.lock.json"
        lock_bytes = pilot._write_json(lock_path, lock_doc)
        lock_sha = pilot.sha256_bytes(lock_bytes)
        target = self.tmp / "relocated" / "mode"

        if os.name != "nt":
            pilot.restore_archive(archive, lock_path, lock_sha, target)
            actual_mode = stat.S_IMODE((target / "bin" / "tool").stat().st_mode)
            self.assertEqual(actual_mode, 0o755)
        else:
            chmod_calls = []
            real_restore_mode = pilot._restore_file_mode

            def fake_restore_mode(dest, tar_mode):
                with mock.patch.object(os, "name", "posix"), mock.patch.object(
                    os, "chmod", side_effect=lambda p, m: chmod_calls.append((p.replace("\\", "/").rsplit("/", 1)[-1], m))
                ):
                    real_restore_mode(dest, tar_mode)

            with mock.patch.object(pilot, "_restore_file_mode", side_effect=fake_restore_mode):
                pilot.restore_archive(archive, lock_path, lock_sha, target)
            self.assertIn(("tool", 0o755), chmod_calls)

    def test_restore_rejects_corrupt_archive_symlink_member_and_bad_json(self):
        _, lock_path, staged = self._stage_sample(env_id="env-bad-arch")

        corrupt = self.tmp / "exports" / "corrupt.tar.gz"
        corrupt.parent.mkdir(parents=True, exist_ok=True)
        corrupt.write_bytes(b"not a gzip archive")
        corrupt_target = self.tmp / "relocated" / "corrupt"
        receipt_file = self.tmp / "receipts" / "corrupt.json"
        stdout_buf = io.StringIO()
        with redirect_stdout(stdout_buf):
            code = pilot.main([
                "--receipt", str(receipt_file),
                "restore",
                "--archive", str(corrupt),
                "--lock", str(lock_path),
                "--expected-lock-sha256", staged["lock_sha256"],
                "--target", str(corrupt_target),
            ])
        self.assertEqual(code, 1)
        self.assertFalse(corrupt_target.exists())
        receipt = json.loads(receipt_file.read_text(encoding="utf-8"))
        self.assertEqual(receipt["event"], "failed")
        self.assertEqual(receipt["error_code"], "invalid_input")
        self.assertTrue(receipt["recoverable"])
        self.assertTrue(receipt["recovery_hint"])

        symlink_tar = self.tmp / "exports" / "symlink.tar.gz"
        with tarfile.open(str(symlink_tar), mode="w:gz") as tf:
            link_info = tarfile.TarInfo(name="evil")
            link_info.type = tarfile.SYMTYPE
            link_info.linkname = "/etc/passwd"
            tf.addfile(link_info)
        sym_target = self.tmp / "relocated" / "symlink"
        with self.assertRaises(pilot.PilotError) as ctx:
            pilot.restore_archive(symlink_tar, lock_path, staged["lock_sha256"], sym_target)
        self.assertEqual(ctx.exception.error_code, "link_rejected")
        self.assertFalse(sym_target.exists())

        bad_lock = self.tmp / "locks" / "invalid.lock.json"
        bad_lock_bytes = b"{not-json"
        bad_lock.write_bytes(bad_lock_bytes)
        bad_lock_sha = pilot.sha256_bytes(bad_lock_bytes)
        with self.assertRaises(pilot.PilotError) as ctx:
            pilot.restore_archive(symlink_tar, bad_lock, bad_lock_sha, self.tmp / "relocated" / "bad-json")
        self.assertEqual(ctx.exception.error_code, "invalid_input")

        with self.assertRaises(pilot.PilotError) as ctx:
            pilot.verify_root(self.tmp, bad_lock, bad_lock_sha)
        self.assertEqual(ctx.exception.error_code, "invalid_input")

    def test_cleanup_rejects_links_fs_root_and_unowned_dirs(self):
        external_dir = self.tmp / "external-keep"
        external_dir.mkdir(parents=True, exist_ok=True)
        sentinel = external_dir / "keep.txt"
        sentinel.write_text("important", encoding="utf-8")

        # Mocked symlink/reparse check guarantees cross-platform coverage even
        # where unprivileged symlinks are unavailable.
        with mock.patch.object(pilot, "_is_link_or_reparse", return_value=True):
            with self.assertRaises(pilot.PilotError) as ctx:
                pilot.cleanup_environment(external_dir, "env-link")
            self.assertEqual(ctx.exception.error_code, "link_rejected")
        self.assertTrue(sentinel.is_file())

        # Real symlink (POSIX) or junction (Windows).
        linked_root = self.tmp / "linked-root"
        created_link = False
        if os.name == "nt":
            res = subprocess.run(
                ["cmd", "/c", "mklink", "/J", str(linked_root), str(external_dir)],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                check=False,
            )
            created_link = res.returncode == 0
        else:
            try:
                linked_root.symlink_to(external_dir, target_is_directory=True)
                created_link = True
            except OSError:
                created_link = False
        if created_link:
            try:
                with self.assertRaises(pilot.PilotError) as ctx:
                    pilot.cleanup_environment(linked_root, "env-link")
                self.assertEqual(ctx.exception.error_code, "link_rejected")
                self.assertTrue(sentinel.is_file())
            finally:
                if os.name == "nt":
                    os.rmdir(str(linked_root))
                else:
                    linked_root.unlink()

        # Filesystem root rejection.
        fs_root = Path(self.tmp.resolve().anchor)
        with self.assertRaises(pilot.PilotError) as ctx:
            pilot.cleanup_environment(fs_root, "env-root")
        self.assertEqual(ctx.exception.error_code, "path_escape")

        # Missing ownership marker rejection + main() exit code check.
        receipt_file = self.tmp / "receipts" / "cleanup-fail.json"
        stdout_buf = io.StringIO()
        with redirect_stdout(stdout_buf):
            code = pilot.main([
                "--receipt", str(receipt_file),
                "cleanup",
                "--env-id", "env-a",
                "--root", str(external_dir),
            ])
        self.assertEqual(code, 1)
        self.assertTrue(sentinel.is_file())
        receipt = json.loads(receipt_file.read_text(encoding="utf-8"))
        self.assertEqual(receipt["event"], "failed")
        self.assertEqual(receipt["error_code"], "invalid_input")

        # Wrong env_id rejection.
        root_b, _, _ = self._stage_sample(env_id="env-b")
        with self.assertRaises(pilot.PilotError) as ctx:
            pilot.cleanup_environment(root_b, "env-a")
        self.assertEqual(ctx.exception.error_code, "invalid_input")
        self.assertTrue(root_b.is_dir())

    def test_mcp_server_handle_env_probe_checks_returncodes(self):
        ns = {}
        exec(compile(pilot.MCP_SERVER_SOURCE, "mcp_echo_server.py", "exec"), ns)
        handle_env_probe = ns["_handle_env_probe"]

        fake_tool = self.tmp / "fake-fd"
        fake_tool.write_bytes(b"bin")
        fixture_dir = self.tmp / "fixtures"
        fixture_dir.mkdir(parents=True, exist_ok=True)
        (fixture_dir / "alpha.txt").write_text("a", encoding="utf-8")

        env_patch = {
            "PILOT_ENV_ID": "env-test",
            "PILOT_TOOL_EXE": str(fake_tool),
            "PILOT_TOOL_NAME": "fd",
        }
        with mock.patch.dict(os.environ, env_patch, clear=False):
            with mock.patch("subprocess.run") as run_mock:
                run_mock.side_effect = [
                    subprocess.CompletedProcess(["fd", "--version"], 0, "fd 10.4.1\n", ""),
                    subprocess.CompletedProcess(
                        ["fd", "--type", "f", ".", str(fixture_dir)],
                        0,
                        str(fixture_dir / "alpha.txt") + "\n",
                        "",
                    ),
                ]
                payload, is_error = handle_env_probe({"fixture_dir": str(fixture_dir)})
            self.assertFalse(is_error)
            self.assertEqual(payload["tool_version_returncode"], 0)
            self.assertEqual(payload["tool_scan_returncode"], 0)
            self.assertEqual(payload["tool_matches"], ["alpha.txt"])

            with mock.patch("subprocess.run") as run_mock:
                run_mock.return_value = subprocess.CompletedProcess(
                    ["fd", "--version"], 2, "", "bad flag"
                )
                payload, is_error = handle_env_probe({})
            self.assertTrue(is_error)
            self.assertEqual(payload["tool_version_returncode"], 2)
            self.assertTrue(payload["errors"])

            with mock.patch("subprocess.run") as run_mock:
                run_mock.side_effect = [
                    subprocess.CompletedProcess(["fd", "--version"], 0, "fd 10.4.1\n", ""),
                    subprocess.CompletedProcess(
                        ["fd", "--type", "f", ".", str(fixture_dir)],
                        1,
                        "",
                        "scan failed",
                    ),
                ]
                payload, is_error = handle_env_probe({"fixture_dir": str(fixture_dir)})
            self.assertTrue(is_error)
            self.assertEqual(payload["tool_scan_returncode"], 1)
            self.assertTrue(payload["errors"])

    def test_run_probe_success_cli_failure_and_timeout(self):
        root, lock_path, staged = self._stage_sample(env_id="env-probe")
        vx_home = self.tmp / "vx-home"
        fixture_dir = self.tmp / "probe-fixtures"
        fixture_dir.mkdir(parents=True, exist_ok=True)
        (fixture_dir / "sample.txt").write_text("ok", encoding="utf-8")

        if os.name == "nt":
            ok_tool = self.tmp / "fake_fd_ok.cmd"
            ok_tool.write_text("@if \"%1\"==\"--version\" (echo fd 10.4.1 & exit /b 0)\r\n@echo sample.txt\r\n@exit /b 0\r\n", encoding="utf-8")
            fail_tool = self.tmp / "fake_fd_fail.cmd"
            fail_tool.write_text("@echo cli boom 1>&2\r\n@exit /b 3\r\n", encoding="utf-8")
        else:
            ok_tool = self.tmp / "fake_fd_ok"
            ok_tool.write_text("#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 'fd 10.4.1'; exit 0; fi\necho 'sample.txt'\nexit 0\n", encoding="utf-8")
            ok_tool.chmod(0o755)
            fail_tool = self.tmp / "fake_fd_fail"
            fail_tool.write_text("#!/bin/sh\necho 'cli boom' >&2\nexit 3\n", encoding="utf-8")
            fail_tool.chmod(0o755)

        real_resolve = pilot._resolve_inside
        real_sanitized = pilot._sanitized_env
        lock_doc = json.loads(lock_path.read_text(encoding="utf-8"))

        def make_resolver(tool_path, server_override=None):
            def _fake_resolve(base_root, rel):
                if rel.endswith("python.exe") or rel.endswith("/python"):
                    return Path(sys.executable)
                if rel.endswith("mcp_echo_server.py") and server_override is not None:
                    return server_override
                if rel.endswith("fd.exe") or rel.endswith("/fd"):
                    return tool_path
                return real_resolve(base_root, rel)

            return _fake_resolve

        def _test_env(r, env_id, vxh, tool_exe, tool_name):
            env = real_sanitized(r, env_id, vxh, tool_exe, tool_name)
            if os.name == "nt":
                env["COMSPEC"] = os.environ.get("COMSPEC", r"C:\Windows\System32\cmd.exe")
            return env

        # Happy path end-to-end real MCP stdio roundtrip.
        with mock.patch.object(pilot, "verify_root", return_value=(lock_doc, staged["lock_sha256"])), \
             mock.patch.object(pilot, "_resolve_inside", side_effect=make_resolver(ok_tool)), \
             mock.patch.object(pilot, "_sanitized_env", side_effect=_test_env):
            receipts = pilot.run_probe(
                root, lock_path, staged["lock_sha256"], vx_home, fixture_dir=fixture_dir, timeout=10
            )
        self.assertEqual([r["event"] for r in receipts], ["ready", "tool_call", "exit"])
        self.assertTrue(receipts[1]["ok"])
        self.assertEqual(receipts[1]["result"]["tool_matches"], ["sample.txt"])
        self.assertEqual(receipts[2]["exit_code"], 0)

        # Bundled CLI non-zero exit must fail run_probe (no ready receipt, exit 1 in main).
        with mock.patch.object(pilot, "verify_root", return_value=(lock_doc, staged["lock_sha256"])), \
             mock.patch.object(pilot, "_resolve_inside", side_effect=make_resolver(fail_tool)), \
             mock.patch.object(pilot, "_sanitized_env", side_effect=_test_env):
            with self.assertRaises(pilot.PilotError) as ctx:
                pilot.run_probe(
                    root, lock_path, staged["lock_sha256"], vx_home, fixture_dir=fixture_dir, timeout=10
                )
        self.assertEqual(ctx.exception.error_code, "protocol_error")
        self.assertIn("exited with code 3", ctx.exception.message)

        # Verify main() translates CLI failure into exit code 1 and failed receipt.
        fail_receipt = self.tmp / "receipts" / "probe-cli-fail.json"
        stdout_buf = io.StringIO()
        with mock.patch.object(pilot, "verify_root", return_value=(lock_doc, staged["lock_sha256"])), \
             mock.patch.object(pilot, "_resolve_inside", side_effect=make_resolver(fail_tool)), \
             mock.patch.object(pilot, "_sanitized_env", side_effect=_test_env), \
             redirect_stdout(stdout_buf):
            code = pilot.main([
                "--receipt", str(fail_receipt),
                "run-probe",
                "--env-id", "env-probe",
                "--root", str(root),
                "--lock", str(lock_path),
                "--expected-lock-sha256", staged["lock_sha256"],
                "--vx-home", str(vx_home),
                "--fixture-dir", str(fixture_dir),
            ])
        self.assertEqual(code, 1)
        parsed_receipt = json.loads(fail_receipt.read_text(encoding="utf-8"))
        self.assertEqual(parsed_receipt["event"], "failed")
        self.assertEqual(parsed_receipt["error_code"], "protocol_error")

        # Hanging MCP server must time out instead of blocking in readline().
        hanging_server = self.tmp / "hanging_server.py"
        hanging_server.write_text("import time\ntime.sleep(30)\n", encoding="utf-8")
        start = time.monotonic()
        with mock.patch.object(pilot, "verify_root", return_value=(lock_doc, staged["lock_sha256"])), \
             mock.patch.object(pilot, "_resolve_inside", side_effect=make_resolver(ok_tool, hanging_server)), \
             mock.patch.object(pilot, "_sanitized_env", side_effect=_test_env):
            with self.assertRaises(pilot.PilotError) as ctx:
                pilot.run_probe(root, lock_path, staged["lock_sha256"], vx_home, timeout=0.6)
        elapsed = time.monotonic() - start
        self.assertEqual(ctx.exception.error_code, "protocol_error")
        self.assertIn("timed out", ctx.exception.message.lower())
        self.assertLess(elapsed, 8.0)

        # Lock with only python tool must raise PilotError rather than StopIteration.
        py_only_lock = json.loads(lock_path.read_text(encoding="utf-8"))
        py_only_lock["tools"] = {"python": py_only_lock["tools"]["python"]}
        with mock.patch.object(pilot, "verify_root", return_value=(py_only_lock, staged["lock_sha256"])):
            with self.assertRaises(pilot.PilotError) as ctx:
                pilot.run_probe(root, lock_path, staged["lock_sha256"], vx_home, timeout=5)
        self.assertEqual(ctx.exception.error_code, "invalid_input")


if __name__ == "__main__":
    unittest.main()
