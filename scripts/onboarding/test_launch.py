"""Regression checks for the Windows preview's asynchronous profile release."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from launch import isolated_env, seed_previous_version, wait_for_webview_cleanup


class ProfileCleanupTests(unittest.TestCase):
    def test_previous_version_only_seeds_a_new_demo_ledger(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            env = isolated_env(root)
            seed_previous_version(root, "0.1.9")
            path = Path(env["DCC_BUDDY_HOME"]) / "migrations" / "state-ledger.json"
            self.assertTrue(path.is_relative_to(root))
            self.assertEqual(json.loads(path.read_text())["lastAppVersion"], "0.1.9")
            with self.assertRaises(FileExistsError):
                seed_previous_version(root, "0.1.8")

    def test_waits_for_only_the_owned_profile(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            profile = root / "TMP" / "dcc-buddy-webview2-test"
            profile.mkdir(parents=True)
            peer = root / "TMP" / "unrelated"
            peer.mkdir()
            with patch("launch.time.sleep", side_effect=lambda _: profile.rmdir()) as sleep:
                wait_for_webview_cleanup(root)
                sleep.assert_called_once()
            self.assertTrue(peer.is_dir())
        self.assertFalse(root.exists())

    def test_stuck_worker_has_a_deadline(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "TMP" / "dcc-buddy-webview2-test").mkdir(parents=True)
            with self.assertRaises(TimeoutError):
                wait_for_webview_cleanup(root, timeout=0)


if __name__ == "__main__":
    unittest.main()
