"""Opt-in Windows smoke for the supported WorkBuddy installation. Never opens the authorization URL."""

import concurrent.futures
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

OFFICIAL_HOSTS = {
    "codebuddy.ai",
    "www.codebuddy.ai",
    "codebuddy.cn",
    "www.workbuddy.cn",
    "copilot.tencent.com",
}


def wait_until(operation, seconds=30):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if value := operation():
            return value
        time.sleep(0.2)
    raise AssertionError("WorkBuddy test condition timed out")


def smoke(executable):
    with tempfile.TemporaryDirectory(prefix="cue-managed-http-proof-") as root:
        directory = pathlib.Path(root)
        token = uuid.uuid4().hex
        manifest = {
            "apiVersion": "cuemesh.dev/v1",
            "kind": "Team",
            "agents": [
                {
                    "id": "workbuddy-acp",
                    "type": "workbuddy",
                    "entrypoints": {"acp": {"protocol": "workbuddy-http-acp", "managed": True}},
                }
            ],
        }
        (directory / "test.cuemesh.yaml").write_text(json.dumps(manifest), encoding="utf-8")
        env = {key: value for key, value in os.environ.items() if not key.upper().startswith("CUEMESH_")}
        env.update(CUEMESH_HOME=root, CUEMESH_TOKEN=token)
        service = subprocess.Popen(
            [executable, "serve", "--dir", root, "--bind", "127.0.0.1:0"],
            env=env,
            cwd=root,
            creationflags=subprocess.CREATE_NO_WINDOW,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            def endpoint():
                try:
                    ready = json.loads((directory / "run/cuemesh.endpoint.json").read_text())
                except (OSError, ValueError):
                    return None
                return ready["bind"] if ready["pid"] == service.pid else None

            bind = wait_until(endpoint)
            api = f"http://{bind}/api/v1"
            base = api + "/agents/workbuddy-acp/workbuddy-http"

            def call(path, method="GET", body=None, authenticated=True, expected=(200,)):
                headers = {"Content-Type": "application/json"}
                if authenticated:
                    headers["Authorization"] = "Bearer " + token
                request = urllib.request.Request(
                    (api if path.startswith("/sessions") else base) + path,
                    None if body is None else json.dumps(body).encode(),
                    headers,
                    method=method,
                )
                try:
                    response = urllib.request.urlopen(request, timeout=100)
                except urllib.error.HTTPError as error:
                    response = error
                with response:
                    payload = response.read()
                    value = json.loads(payload) if payload else {}
                    if response.status not in expected:
                        # Provider errors may contain sensitive authorization details.
                        raise AssertionError(f"{method}: unexpected HTTP {response.status}")
                    return value

            def assert_discovery(stage, available):
                request = urllib.request.Request(
                    api + "/runtimes", headers={"Authorization": "Bearer " + token}
                )
                with urllib.request.urlopen(request, timeout=30) as response:
                    payload = json.load(response)
                runtime = next(item for item in payload["runtimes"] if item["agent_id"] == "workbuddy-acp")
                entry = runtime["entrypoints"]["acp"]
                assert entry.get("transport") == "workbuddy-http-acp"
                assert entry.get("runtime_configurable") is True
                assert entry.get("stage") == stage
                assert entry.get("available") is available

            call("/runtime", authenticated=False, expected=(401,))
            assert_discovery("stopped", False)
            initial_stage = call("/runtime").get("stage")
            if initial_stage != "installed":
                allowed = {"unsupported_platform", "unsupported_installation", "starting", "initialized", "error"}
                detail = initial_stage if initial_stage in allowed else "unrecognized"
                raise AssertionError(f"WorkBuddy runtime is not ready to start: {detail}")
            assert call("/runtime", "POST")["stage"] == "initialized"
            assert_discovery("initialized", False)
            assert call("/runtime", "POST")["stage"] == "initialized"
            session = call("/sessions", "POST", {"agent_id": "workbuddy-acp"}, expected=(201,))
            call(f"/sessions/{session['id']}/runs", "POST", {"content": "Must not dispatch"}, expected=(403,))
            auth = call("/auth")
            assert auth["status"] == "unknown" and "external" in auth["methods"], "External authentication was not advertised"
            attempt = str(uuid.uuid4())
            action_path = f"/auth/{attempt}/action"
            call(action_path, authenticated=False, expected=(401,))

            def action_url():
                return call(action_path, expected=(200, 404)).get("authorization_url")

            with concurrent.futures.ThreadPoolExecutor(max_workers=1) as executor:
                active = executor.submit(
                    call, "/auth", "POST", {"attempt_id": attempt, "method_id": "external"}
                )
                try:
                    def pending_action():
                        if active.done():
                            active.result()
                            raise AssertionError("Authentication ended without an action")
                        return action_url()

                    url = urllib.parse.urlparse(wait_until(pending_action, seconds=70))
                    assert url.scheme == "https" and url.hostname in OFFICIAL_HOSTS
                    metadata = {
                        "fragment": bool(url.fragment),
                        "nondefault_port": url.port not in (None, 443),
                        "userinfo": url.username is not None or url.password is not None,
                    }
                    print("Official action structure", json.dumps(metadata))
                    assert not any(metadata.values())
                    assert not active.done()
                    call(f"/auth/{uuid.uuid4()}", "DELETE", expected=(404,))
                    assert call(f"/auth/{attempt}", "DELETE", expected=(202,))["status"] == "cancellation_requested"
                    assert active.result(timeout=10)["status"] == "cancelled"
                    call(action_path, expected=(404,))
                    assert call("/runtime")["stage"] == "installed"
                finally:
                    call("/runtime", "DELETE", expected=(204,))
            print("WorkBuddy signed runtime initialized, official action received, and cancellation confirmed.")
        finally:
            service.terminate()
            service.wait(timeout=10)


if __name__ == "__main__":
    smoke(str(pathlib.Path(sys.argv[1]).resolve(strict=True)))
