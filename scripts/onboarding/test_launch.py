"""Regression checks for the Windows preview's asynchronous profile release."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from launch import wait_for_webview_cleanup


class ProfileCleanupTests(unittest.TestCase):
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
