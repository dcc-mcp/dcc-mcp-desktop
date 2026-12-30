"""Offline release-asset acceptance tests. No daemon, remote release or credentials."""

import hashlib
import json
from pathlib import Path
import stat
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "packaging"))
import stage_assistant_web as staging
import windows_assistant as windows


class AssistantWebTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.archive = self.root / "candidate.zip"
        self.web = self.root / "web"

    def bundle(self, entries):
        with zipfile.ZipFile(self.archive, "w", compression=zipfile.ZIP_DEFLATED) as bundle:
            for name, data in entries:
                bundle.writestr(name, data)
        return hashlib.sha256(self.archive.read_bytes()).hexdigest()

    def stage(self, pin):
        staging.stage(self.archive, pin, self.web)

    def assert_rejected(self, pin):
        with self.assertRaises((ValueError, zipfile.BadZipFile)):
            self.stage(pin)
        self.assertEqual(set(self.root.iterdir()), {self.archive})

    def test_release_layout_and_bytes_are_preserved(self):
        page = b'<script type="module" src="./assets/app.js"></script>'
        self.stage(self.bundle([("index.html", page), ("assets/app.js", b"/* fixture */"), ("assets/", b"")]))
        self.assertEqual((self.web / "index.html").read_bytes(), page)
        self.assertEqual((self.web / "assets/app.js").read_bytes(), b"/* fixture */")

    def test_preview_pins_only_authenticated_public_files(self):
        entries = [("index.html", b"root"), ("host.js", b"host"), ("assets/main.css", b"css"),
                   ("assets/main.js", b"js"), ("legal/NOTICE", b"notice")]
        digest = self.bundle(entries)
        pin = staging.stage(self.archive, digest.upper(), self.web, preview=True)
        self.assertEqual(pin, {
            "bytes": self.archive.stat().st_size, "sha256": digest, "entries": len(entries),
            "css": "assets/main.css",
            "assets": {name: hashlib.sha256(data).hexdigest() for name, data in entries[1:4]},
        })

    def test_preview_rejects_unsupported_assets_before_publishing(self):
        files = [("index.html", b"root"), ("host.js", b"host"), ("assets/style.css", b"css")]
        for entries in (files[::2], files[:2], files + [("assets/script.map", b"data")],
                        files + [("assets/other.css", b"extra")],
                        files + [("assets/large.js", b"x" * (4 * 1024 * 1024 + 1))]):
            with self.subTest(name=entries[-1][0]), self.assertRaises(ValueError):
                staging.stage(self.archive, self.bundle(entries), self.web, preview=True)
            self.assertFalse(self.web.exists())

    def test_bad_pin_is_rejected_before_extracting(self):
        self.bundle([("index.html", b"fixture")])
        for pin in ("", "latest", "0" * 64):
            with self.subTest(pin=pin):
                self.assert_rejected(pin)

    def test_non_zip_or_nested_entrypoint_is_rejected(self):
        self.archive.write_bytes(b"not a ZIP")
        self.assert_rejected(hashlib.sha256(self.archive.read_bytes()).hexdigest())
        for entries in ([("dist/index.html", b"nested")], [("index.html", b"")]):
            self.assert_rejected(self.bundle(entries))

    def test_existing_destination_is_not_replaced(self):
        self.web.mkdir()
        sentinel = self.web / "existing"
        sentinel.write_text("keep")
        pin = self.bundle([("index.html", b"new")])
        with self.assertRaisesRegex(ValueError, "existing"):
            self.stage(pin)
        self.assertEqual(sentinel.read_text(), "keep")
        self.assertEqual(set(self.web.iterdir()), {sentinel})

    def test_unsafe_names_never_publish_partial_contents(self):
        for name in ("../escape", "/abs", "C:/drive", "file:stream", "assets//empty",
                     "ends.", "assets/con.txt", ".hidden", "./relative"):
            with self.subTest(name=name):
                self.assert_rejected(self.bundle([("index.html", b"ok"), (name, b"no")]))
        # Write a literal backslash into the ZIP on either OS.
        self.bundle([("index.html", b"ok"), ("a-b", b"no")])
        self.archive.write_bytes(self.archive.read_bytes().replace(b"a-b", b"a\\b"))
        self.assert_rejected(hashlib.sha256(self.archive.read_bytes()).hexdigest())

    def test_conflicts_and_non_regular_entries_are_rejected(self):
        for extra in ([("A/x", b"x"), ("a/y", b"y")], [("assets", b"x"), ("assets/app", b"y")],
                      [("INDEX.HTML", b"x")]):
            self.assert_rejected(self.bundle([("index.html", b"ok"), *extra]))
        for attrs in ((stat.S_IFLNK | 0o777) << 16, (stat.S_IFIFO | 0o600) << 16, 0x400):
            member = zipfile.ZipInfo("link")
            member.external_attr = attrs
            self.assert_rejected(self.bundle([("index.html", b"ok"), (member, b"target")]))

    def test_unsupported_compression_is_rejected(self):
        with zipfile.ZipFile(self.archive, "w", compression=zipfile.ZIP_BZIP2) as bundle:
            bundle.writestr("index.html", b"fixture")
        self.assert_rejected(hashlib.sha256(self.archive.read_bytes()).hexdigest())

    def test_corrupted_file_with_matching_archive_pin_is_not_published(self):
        with zipfile.ZipFile(self.archive, "w", compression=zipfile.ZIP_STORED) as bundle:
            bundle.writestr("index.html", b"fixture")
        self.archive.write_bytes(self.archive.read_bytes().replace(b"fixture", b"changed"))
        self.assert_rejected(hashlib.sha256(self.archive.read_bytes()).hexdigest())

    def test_size_and_entry_limits(self):
        pin = self.bundle([("index.html", b"abc")])
        for key, limit in (("MAX_ARCHIVE", 4), ("MAX_ENTRIES", 0), ("MAX_EXPANDED", 2)):
            with self.subTest(key=key), patch.object(staging, key, limit):
                self.assert_rejected(pin)


class WindowsAssistantTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.archive = self.root / "dcc-assistant-web-9.8.7.zip"
        with zipfile.ZipFile(self.archive, "w") as bundle:
            bundle.writestr("host.js", b"host")
            bundle.writestr("assets/style.css", b"css")
        data = self.archive.read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        self.pin = {
            "schema": "dcc-mcp/assistant-build-pin/v1",
            "upstream_repository": "dcc-mcp/dcc-assistant",
            "upstream_commit": "a" * 40, "upstream_ci_run": "123",
            "version": "9.8.7", "archive": self.archive.name, "sha256": digest,
        }
        self.enterContext(patch.multiple(
            windows, BUILD_PIN=self.root / "pin.json", NATIVE_PIN=self.root / "native.json",
            RESOURCE=self.root / "binaries" / "dcc-assistant-web.zip",
        ))
        windows.BUILD_PIN.write_text(json.dumps(self.pin))
        with zipfile.ZipFile(self.archive) as bundle:
            inventory = staging.preview_inventory(bundle, len(data), digest)
        windows.NATIVE_PIN.write_text(json.dumps(inventory))

    def test_import_preserves_zip_and_offline_check_rejects_stale_bytes(self):
        with patch.object(windows, "download", side_effect=AssertionError("Unexpected download")):
            with self.assertRaisesRegex(ValueError, "Missing regular"):
                windows.stage()
            windows.stage(self.archive)
            self.assertEqual(windows.RESOURCE.read_bytes(), self.archive.read_bytes())
            windows.stage()
            self.archive.write_bytes(b"other release")
            with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
                windows.stage(self.archive)
            windows.stage()
            windows.RESOURCE.write_bytes(b"stale")
            with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
                windows.stage()

    def test_native_inventory_must_match_before_publishing(self):
        inventory = json.loads(windows.NATIVE_PIN.read_text())
        for change in ({"sha256": "0" * 64}, {"bytes": 1}, {"assets": {}}):
            windows.NATIVE_PIN.write_text(json.dumps(inventory | change))
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "differs"):
                windows.stage(self.archive)
            self.assertFalse(windows.RESOURCE.exists())

    def test_gh_uses_only_the_pinned_run_and_its_exact_artifact(self):
        repo = self.pin["upstream_repository"]
        run = {
            "id": 123, "path": ".github/workflows/verify.yml", "status": "completed",
            "head_repository": {"full_name": repo}, "repository": {"full_name": repo},
            "conclusion": "success",
            "head_sha": self.pin["upstream_commit"], "event": "push",
        }
        with (
            patch.object(windows.subprocess, "check_output") as api,
            patch.object(windows.subprocess, "run") as gh,
        ):
            for change in ({"upstream_ci_run": ""}, {"upstream_event": "pull_request"}):
                with self.subTest(change=change), self.assertRaisesRegex(ValueError, "pinned CI"):
                    windows.download(self.pin | change, self.root)
            api.assert_not_called()
            for change in (
                {"conclusion": "failure"}, {"head_sha": "b" * 40}, {"id": 124},
                {"path": "other.yml"}, {"head_repository": None}, {"event": "pull_request"},
            ):
                api.return_value = json.dumps(run | change)
                with self.subTest(change=change), self.assertRaisesRegex(ValueError, "verify.yml"):
                    windows.download(self.pin, self.root)
            gh.assert_not_called()
            for event, revision in (("push", "a" * 40), ("pull_request", "b" * 40)):
                api.return_value = json.dumps(run | {"event": event})
                pin = self.pin | {"upstream_event": event, "upstream_merge_commit": "b" * 40}
                self.assertEqual(windows.download(pin, self.root), self.archive)
                self.assertEqual(api.call_args.args[0], ["gh", "api", f"repos/{repo}/actions/runs/123"])
                self.assertEqual(gh.call_args.args[0], [
                    "gh", "run", "download", "123", "--repo", repo,
                    "--name", f"dcc-assistant-web-{revision}", "--dir", str(self.root),
                ])

    def test_each_installer_must_contain_the_pinned_zip(self):
        for name in ("nsis/buddy-setup.exe", "msi/buddy.msi"):
            path = self.root / name
            path.parent.mkdir()
            path.touch()
        data = self.archive.read_bytes()
        with (
            patch.object(windows, "msi_member", return_value="PathFile_x"),
            patch.object(windows.subprocess, "check_output") as extract,
        ):
            extract.return_value = data
            windows.verify_bundles(self.root)
            self.assertEqual([call.args[0][-1] for call in extract.call_args_list],
                             ["dcc-assistant-web.zip", "PathFile_x"])
            for payloads in ([b""], [data, b"wrong version"]):
                extract.side_effect = payloads
                with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
                    windows.verify_bundles(self.root)

    def test_only_release_bundling_adds_the_archive_at_the_install_root(self):
        config = "src-tauri/tauri.windows-release.conf.json"
        overlay = json.loads((windows.REPO / config).read_text(encoding="utf-8"))
        self.assertEqual(overlay["bundle"]["resources"], {"binaries/dcc-assistant-web.zip": "dcc-assistant-web.zip"})
        self.assertIn("windows_assistant.py --check", overlay["build"]["beforeBundleCommand"])
        workflow = (windows.REPO / ".github/workflows/release.yml").read_text(encoding="utf-8")
        bundle = workflow.index("--config " + config)
        verify = workflow.index("windows_assistant.py --verify-bundles")
        self.assertLess(workflow.index("windows_assistant.py --from-ci"), bundle)
        self.assertLess(bundle, verify)
        self.assertLess(verify, workflow.index("stage-platform-artifacts.mjs"))
        self.assertNotIn("dcc-assistant-web.zip", (windows.REPO / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
