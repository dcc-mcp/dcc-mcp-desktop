"""Launch DCC Buddy with a private Blender host, or run its opt-in Rust test."""
import argparse
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DEBUG = Path(os.environ.get("DCC_BUDDY_PREVIEW_DIR", ROOT / "src-tauri" / "target" / "debug")).resolve()
BLENDER = Path(os.getenv("DCC_BUDDY_BLENDER", r"C:\Program Files\Blender Foundation\Blender 5.1\blender.exe"))
TEST = "onboarding::tests::live_registered_instance_completes_only_after_handshake"


def isolated_env(root):
    keep = {"SYSTEMROOT", "WINDIR", "PATH", "PATHEXT", "COMSPEC", "PROGRAMFILES",
            "PROGRAMFILES(X86)", "PROGRAMDATA", "NUMBER_OF_PROCESSORS",
            "PROCESSOR_ARCHITECTURE", "SYSTEMDRIVE"}
    env = {key: value for key, value in os.environ.items() if key.upper() in keep}
    for key in ("APPDATA", "LOCALAPPDATA", "HOME", "USERPROFILE", "TEMP", "TMP",
                "BLENDER_USER_CONFIG", "BLENDER_USER_SCRIPTS", "BLENDER_USER_RESOURCES",
                "BLENDER_USER_DATAFILES", "DCC_MCP_REGISTRY_DIR", "DCC_MCP_HOME",
                "DCC_BUDDY_HOME", "CUEMESH_HOME", "SIDECARKIT_RUNTIME_DIR"):
        directory = root / key
        directory.mkdir()
        env[key] = str(directory)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    env.update(DCC_MCP_DISABLE_TELEMETRY="1", DCC_MCP_HOST="127.0.0.1",
               DCC_MCP_GATEWAY_PORT=str(port), DCC_MCP_DISABLE_DEFAULT_SKILL_PATHS="1",
               DCC_MCP_DESKTOP_ISOLATED="1", DCC_BUDDY_CUEMESH_PORT="0", DCC_BUDDY_CUEMESH_LAN="0",
               AGENT_BUDDY_DISABLE="1", PYTHONDONTWRITEBYTECODE="1", NO_PROXY="*")
    return env


def inventory(root, env):
    response = subprocess.check_output(
        [DEBUG / "dccmcp.exe", "--gateway", "local", "--no-auto-gateway",
         "--no-update-maintenance", "--output", "json", "list"], cwd=root, env=env, timeout=12)
    data = json.loads(response)
    if Path(data["registry_dir"]) != Path(env["DCC_MCP_REGISTRY_DIR"]):
        raise RuntimeError("Unexpected registry")
    return data["instances"]


def build_test_binary():
    env = os.environ.copy()
    env.update(CARGO_TARGET_DIR=str(DEBUG.parent), CARGO_PROFILE_TEST_DEBUG="0")
    command = ["vx", "cargo", "test", "--manifest-path", "src-tauri/Cargo.toml",
               "--locked", "--bin", "dcc-mcp-desktop", "--no-run", "--message-format=json"]
    output = subprocess.check_output(command, cwd=ROOT, env=env)
    for line in output.splitlines():
        if not line.startswith(b"{"):
            continue
        record = json.loads(line)
        if (record.get("reason") == "compiler-artifact" and record.get("executable")
                and record["target"]["name"] == "dcc-mcp-desktop" and record["profile"]["test"]):
            return Path(record["executable"])
    raise RuntimeError("Cargo did not report a desktop test executable")


def wait_for_webview_cleanup(root, timeout=15):
    # The desktop's deferred cleanup worker can hold the WebView2 profile for 12 seconds.
    # Never race that worker by recursively cleaning its parent while it is still active.
    deadline = time.monotonic() + timeout
    while any((root / "TMP").glob("dcc-buddy-webview2-*")):
        if time.monotonic() >= deadline:
            raise TimeoutError("Timed out waiting for the desktop's WebView2 profile cleanup")
        time.sleep(0.1)


def seed_previous_version(root, version):
    # Only the disposable demo home receives a ledger. No installed app or user profile changes.
    ledger = root / "DCC_BUDDY_HOME" / "migrations" / "state-ledger.json"
    ledger.parent.mkdir()
    with ledger.open("x", encoding="utf-8") as stream:
        json.dump({"schemaVersion": 3, "lastAppVersion": version, "firstInstalledVersion": version,
                   "lastMigratedAtMs": 0, "appliedMigrations": []}, stream)


def run(root, test_binary, previous_version=None):
    env = isolated_env(root)
    if previous_version:
        seed_previous_version(root, previous_version)
    if inventory(root, env):
        raise RuntimeError("Expected an empty private registry")
    host = subprocess.Popen(
        [BLENDER, "--background", "--factory-startup", "--disable-autoexec",
         "--python-exit-code", "1", "--python", HERE / "blender_host.py"],
        cwd=root, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        ready = root / "ready"
        for _ in range(200):
            if host.poll() is not None:
                raise RuntimeError("Blender exited before registration. Check the installed adapter.")
            if ready.exists() and (rows := inventory(root, env)):
                break
            time.sleep(0.15)
        else:
            raise TimeoutError("Blender did not register within 30 seconds")
        item, = rows
        if (item["host"] != "127.0.0.1" or item["pid"] != host.pid
                or item["port"] != int(ready.read_text()) or item["dcc_type"] != "blender"):
            raise RuntimeError("Unexpected host in the isolated registry")
        print(f"Blender PID {host.pid} registered locally on port {item['port']}", flush=True)
        if test_binary:
            env["DCC_BUDDY_TEST_INSTANCE"] = item["instance_id"]
            result = subprocess.check_output(
                [test_binary, "--exact", TEST, "--ignored", "--nocapture"],
                cwd=root, env=env, timeout=30)
            print(result.decode(errors="replace"))
            if b"1 passed" not in result:
                raise RuntimeError("The requested desktop integration test did not run")
        else:
            print("Open the guide in the title bar. Quit DCC Buddy to stop the background host.")
            subprocess.run([DEBUG / "dcc-mcp-desktop.exe"], cwd=root, env=env, check=True)
    finally:
        (root / "stop").touch()
        try:
            host.wait(timeout=10)
        except subprocess.TimeoutExpired:
            host.kill()
            host.wait()
        if host.returncode != 0 or inventory(root, env):
            raise RuntimeError("The Blender fixture did not exit cleanly")
        print("Blender exited. Private registry is empty.")
        if not test_binary:
            wait_for_webview_cleanup(root)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--verify", action="store_true", help="Run the live Tauri command test")
    parser.add_argument("--previous-version", choices=["0.1.8", "0.1.9", "0.1.10"],
                        help="Seed only the isolated demo's previous product version")
    args = parser.parse_args()
    test_binary = build_test_binary() if args.verify else None
    with tempfile.TemporaryDirectory(prefix="dcc-buddy-onboarding-") as temp:
        run(Path(temp), test_binary, args.previous_version)
