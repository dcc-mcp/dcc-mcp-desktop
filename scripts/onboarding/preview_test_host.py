"""Windowless Windows process tree for the launcher self-test only."""

import os
from pathlib import Path
import subprocess
import sys
import time
from unittest.mock import patch


def command(role):
    return [sys.executable, "-B", "-E", "-s", __file__, role]


def wait_for(name):
    deadline = time.monotonic() + 30
    while not Path(name).exists():
        if time.monotonic() >= deadline:
            raise TimeoutError(name)
        time.sleep(0.05)


def client():
    assert os.environ["DCC_MCP_DESKTOP_ISOLATED"] == "1"
    assert Path(os.environ["TMP"]) == Path.cwd() / "TMP"
    Path(os.environ["DCC_MCP_DESKTOP_STARTUP_LOG"]).write_text(
        "tauri initialized\nfrontend requested main window reveal\n", encoding="ascii")
    Path("TMP/dcc-buddy-webview2-test").mkdir()
    worker = subprocess.Popen(command("worker"), creationflags=subprocess.CREATE_NO_WINDOW)
    Path(f"{os.getpid()}.{worker.pid}.ready").touch()
    wait_for("quit")


def launcher(mutex, args):
    import launch
    import preview_lifetime

    # Keep the actual launcher, private environment and Windows process tree.
    # Never invoke a real desktop or DCC, even if the duplicate guard regresses.
    preview_lifetime.PREVIEW_MUTEX = mutex
    popen = subprocess.Popen

    def fake_client(binary, **kwargs):
        return popen(command("client"), creationflags=subprocess.CREATE_NO_WINDOW, **kwargs)

    with (patch.object(launch, "check_client", return_value=sys.executable),
          patch.object(launch, "blender_fixture", side_effect=AssertionError("Unexpected DCC launch")),
          patch.object(launch.subprocess, "Popen", fake_client)):
        launch.main(args)


if __name__ == "__main__":
    if sys.argv[1] == "worker":
        wait_for("release")
        Path("TMP/dcc-buddy-webview2-test").rmdir()
        # Keep the private working directory locked briefly after profile removal.
        time.sleep(0.25)
    elif sys.argv[1] == "client":
        client()
    else:
        launcher(sys.argv[1], sys.argv[2:])
