"""Private, loopback-only Blender fixture. No attachment to a running instance."""

from contextlib import contextmanager
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import subprocess
import time
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
HIDDEN = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def inventory(cli, root, env):
    result = subprocess.run(
        [cli, "--gateway", "local", "--no-auto-gateway", "--no-update-maintenance",
         "--output", "json", "list"],
        cwd=root, env=env, capture_output=True, timeout=15, creationflags=HIDDEN,
    )
    if result.returncode:
        raise RuntimeError("Bundled dccmcp could not read the private registry")
    data = json.loads(result.stdout)
    if (not isinstance(data, dict) or not data.get("registry_dir")
            or Path(data["registry_dir"]).resolve() != Path(env["DCC_MCP_REGISTRY_DIR"]).resolve()
            or not isinstance(data.get("instances"), list)):
        raise RuntimeError("Unexpected registry or invalid inventory")
    return data["instances"]


def registered_instance(rows, pid, ready):
    if len(rows) != 1:
        raise RuntimeError("Expected exactly one private Blender instance")
    item = rows[0]
    identity = item.get("instance_id")
    port = item.get("port")
    url = urlsplit(item.get("mcp_url") or "")
    if (not isinstance(identity, str) or not identity or identity != ready.get("instance_id")
            or item.get("pid") != pid or ready.get("pid") != pid or item.get("dcc_type") != "blender"
            or item.get("host") != "127.0.0.1" or not isinstance(port, int) or not 0 < port <= 65535
            or port != ready.get("port") or url.scheme != "http" or url.netloc != f"127.0.0.1:{port}"
            or url.path.rstrip("/") != "/mcp" or url.query or url.fragment or item.get("stale")):
        raise RuntimeError("Unexpected target identity in the private registry")
    return identity


def wait_for_registration(host, cli, root, env, timeout=90):
    ready = root / "ready"
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if host.poll() is not None:
            raise RuntimeError("Blender exited before registration. Check its DCC-MCP adapter and Core.")
        if ready.exists():
            rows = inventory(cli, root, env)
            if rows:
                data = json.loads(ready.read_text(encoding="ascii"))
                instance = registered_instance(rows, host.pid, data)
                if host.poll() is not None:
                    raise RuntimeError("Blender stopped during registration")
                client = HTTPConnection("127.0.0.1", data["port"], timeout=5)
                try:
                    client.request("GET", "/health")
                    if client.getresponse().status != 200:
                        raise RuntimeError("The private Blender health endpoint did not return 200")
                finally:
                    client.close()
                print(f"Private Blender PID {host.pid} ready on 127.0.0.1:{data['port']}", flush=True)
                return instance
        time.sleep(0.2)
    raise TimeoutError("Blender registration timed out")


def stop_host(host, root):
    try:
        (root / "stop").touch()
        host.wait(timeout=15)
    except subprocess.TimeoutExpired:
        # Continue cleanup without hiding a registration or client failure.
        pass
    finally:
        if host.poll() is None:
            host.kill()
            host.wait(timeout=10)


@contextmanager
def blender_fixture(root, env, blender, cli):
    if not blender.is_file():
        raise RuntimeError("Set DCC_BUDDY_BLENDER to a Blender executable with the DCC-MCP adapter")
    if not cli.is_file():
        raise RuntimeError("Missing bundled dccmcp.exe. Prepare the Windows sidecars first.")
    if inventory(cli, root, env):
        raise RuntimeError("Private registry must initially be empty")
    host = subprocess.Popen(
        [blender, "--background", "--factory-startup", "--disable-autoexec",
         "--python-exit-code", "1", "--python", HERE / "blender_host.py"],
        cwd=root, env=dict(env, DCC_BUDDY_FIXTURE_OWNER=str(os.getpid())),
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=HIDDEN,
    )
    try:
        yield wait_for_registration(host, cli, root, env)
    finally:
        stop_host(host, root)
    if host.returncode != 0 or inventory(cli, root, env):
        raise RuntimeError("Blender fixture did not exit cleanly")
    print("Blender exited. Private registry is empty.")
