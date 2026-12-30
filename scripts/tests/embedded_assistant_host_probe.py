"""Offline host half of the pinned Desktop contract test. No UI or provider."""

import hashlib
import json
import os
from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parents[2]


def document(path):
    return json.loads(path.read_text(encoding="utf-8"))


def check_bundle(sdk):
    pin = document(ROOT / "docs/assistant-build-pin.json")
    inventory = document(ROOT / "src-tauri/src/embedded_assistant/preview-current.json")
    lock = document(sdk / "integration-lock.json")
    web = lock["web_variants"][pin["version"]]["web"]
    assert web["repo"] == pin["upstream_repository"]
    assert web["revision"] == pin["upstream_commit"]
    if pin.get("upstream_event") == "pull_request":
        assert "ci_run" not in web
        assert web["review_run"] == pin["upstream_ci_run"]
        assert web["review_merge"] == pin["upstream_merge_commit"]
    else:
        assert "review_run" not in web and "review_merge" not in web
        assert web["ci_run"] == pin["upstream_ci_run"]
    assert web["sha256"] == pin["sha256"] == inventory["sha256"]

    # Use the pinned Host SDK workspace builder's actual reader. A stock
    # wheel intentionally has a different baseline and is not a linked kit.
    from dcc_assistant_host import bundle, motion_archive

    archive = Path(os.environ["DCC_BUDDY_ASSISTANT_PREVIEW_ZIP"])
    assert archive.name == pin["archive"]
    release = bundle.Release(pin["version"], pin["sha256"])
    assert archive.stat().st_size == inventory["bytes"]
    files = motion_archive.read_reviewed(archive, release)
    assert len(files) == inventory["entries"]
    for name, digest in inventory["assets"].items():
        assert hashlib.sha256(files[name]).hexdigest() == digest


def run(instance):
    from dcc_assistant_host.desktop import DesktopSession

    client = DesktopSession(instance, "maya")
    try:
        view = client.call({"type": "read"})
        assert view["connected"] and view["instanceId"] == instance
        assert view["agent"]["id"] == "dcc-assistant"
        assert not view["sessions"]
        assert client._post("status", {})["state"] == "ready"
        client.call({"type": "createSession", "agentId": view["agent"]["id"]})
        selected = client.call({"type": "read"})
        session = selected["sessionId"]
        assert session and selected["canSend"]
        text = "Describe the disposable test instance."
        client.call({"type": "send", "sessionId": session, "text": text})
        active = client.call({"type": "read"})
        key = active["pending"]["key"]
        assert active["canCancel"]
        # CueMesh appends a user message at prepare_prompt_attempt. With no
        # scheduler the draft names the new session but no attempt has begun.
        assert [row["title"] for row in active["sessions"] if row["id"] == session] == [text]
        assert not active["messages"] and not active["pending"]["input"]
        client.call({"type": "cancel", "sessionId": session, "runKey": key})
        finished = client.call({"type": "read"})
        assert finished["sessionId"] == session and not finished["canCancel"]
        events = client._post("events", {"sessionId": session, "after": -1})
        phases = [
            event["type"]
            for event in events["events"]
            if event["data"].get("runKey") == key and event["type"].startswith("prompt.")
        ]
        assert phases == ["prompt.queued", "prompt.cancelled"]
        assert all(
            event["data"]["attempt"] == 0
            for event in events["events"]
            if event["data"].get("runKey") == key
        )
        for result in (view, selected, active, finished, events):
            if client._grant in json.dumps(result):
                raise RuntimeError("A private grant crossed the public view boundary")
    finally:
        client.close()


if __name__ == "__main__":
    # Only the Rust fixture supplies this pipe and isolated descriptor.
    if (
        not __debug__
        or os.environ.get("DCC_BUDDY_AUTOSTART") != "0"
        or sys.stdin.readline() != "ready\n"
    ):
        raise SystemExit("Run this probe from the Desktop contract test")
    source = Path(os.environ["DCC_BUDDY_ASSISTANT_HOST_SOURCE"]).resolve(strict=True)
    sys.path.insert(0, str(source / "src"))
    check_bundle(source)
    run(sys.argv[1])
