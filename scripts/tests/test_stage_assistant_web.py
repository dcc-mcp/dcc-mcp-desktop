"""Offline release-asset acceptance tests. No daemon, remote release or credentials."""

import hashlib
from pathlib import Path
import stat
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "packaging"))
import stage_assistant_web as staging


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


if __name__ == "__main__":
    unittest.main()
