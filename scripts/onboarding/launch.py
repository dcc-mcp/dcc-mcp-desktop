"""Launch the isolated guide by default. Only --live opens the normal DCC Buddy client."""

import argparse
from contextlib import contextmanager
from http.client import HTTPException
import json
import mmap
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import time

from fixture import blender_fixture
from preview_lifetime import claim_preview

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DEBUG = Path(os.environ.get("DCC_BUDDY_PREVIEW_DIR") or ROOT / "src-tauri" / "target" / "debug").resolve()
BLENDER = Path(os.environ.get("DCC_BUDDY_BLENDER") or r"C:\Program Files\Blender Foundation\Blender 5.1\blender.exe")
TEST = "onboarding::tests::live_registered_instance_completes_only_after_handshake"
VX = os.environ.get("DCC_BUDDY_VX") or "vx"
CLIENT = "dcc-mcp-desktop.exe"
PREVIEW = "DCC_BUDDY_GUIDE_PREVIEW"
ISOLATED = "DCC_MCP_DESKTOP_ISOLATED"


def check_client(directory, *, live=False):
    binary = directory / CLIENT
    hint = "Run scripts\\onboarding\\build.cmd in this checkout."
    if not binary.is_file() or binary.stat().st_size < 2:
        raise RuntimeError(f"Missing preview at {binary}. {hint}")
    with binary.open("rb") as stream, mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as image:
        if image[:2] != b"MZ" or any(image.find(flag.encode("ascii")) < 0 for flag in (PREVIEW, ISOLATED)):
            raise RuntimeError(f"Not a DCC Buddy Guide Runtime preview. {hint}")
        if live and any(image.find(flag) < 0 for flag in
                        (b"guide-channel-heartbeat-v1", b"DCC_BUDDY_GUIDE_DIRECT", b"guide companion mounted")):
            raise RuntimeError("This older build cannot start the direct guide. Run scripts/onboarding/build-live.cmd.")
    if (directory / "start-preview.ps1").exists() and (directory / "cuemesh.exe").exists():
        raise RuntimeError("Use the Cargo debug output directory, not a portable bundle")
    return binary


def isolated_env(root):
    """Whitelisted environment shared only by children of this run."""
    keep = {"SYSTEMROOT", "WINDIR", "PATHEXT", "COMSPEC", "PROGRAMFILES", "PROGRAMFILES(X86)",
            "PROGRAMDATA", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "SYSTEMDRIVE"}
    env = {key: value for key, value in os.environ.items() if key.upper() in keep}
    system = Path(os.environ.get("SystemRoot", r"C:\Windows"))
    env["PATH"] = os.pathsep.join(map(str, (system / "System32", system)))
    for key in ("APPDATA", "LOCALAPPDATA", "USERPROFILE", "TMP", "BLENDER_USER_CONFIG",
                "BLENDER_USER_SCRIPTS", "BLENDER_USER_RESOURCES", "BLENDER_USER_DATAFILES",
                "DCC_MCP_REGISTRY_DIR", "DCC_MCP_HOME", "DCC_BUDDY_HOME", "CUEMESH_HOME",
                "CUEMESH_DIR", "CUEMESH_WORKSPACE", "SIDECARKIT_RUNTIME_DIR"):
        directory = root / key
        directory.mkdir()
        env[key] = str(directory)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    env.update({
        PREVIEW: "1", ISOLATED: "1", "DCC_MCP_HOST": "127.0.0.1",
        "DCC_MCP_GATEWAY_PORT": str(port), "DCC_MCP_REMOTE_PORT": "0",
        "DCC_MCP_GATEWAY_REMOTE_PORT": "0", "DCC_MCP_CDP_PORT": "0",
        "DCC_MCP_GATEWAY_ADMIN_DB": str(root / "admin.sqlite"),
        "DCC_MCP_DISABLE_TELEMETRY": "1", "DCC_MCP_DISABLE_DEFAULT_SKILL_PATHS": "1",
        "DCC_BUDDY_CUEMESH_PORT": "0", "DCC_BUDDY_CUEMESH_LAN": "0",
        "CUEMESH_DATABASE_URL": str(root / "cue.sqlite"),
        "DCC_BUDDY_DATA_DIR": env["DCC_BUDDY_HOME"], "AGENT_BUDDY_DISABLE": "1",
        "HOME": env["USERPROFILE"], "TEMP": env["TMP"], "PYTHONDONTWRITEBYTECODE": "1",
        "NO_PROXY": "*",
    })
    return env


def wait_for_webview_cleanup(root, timeout=20):
    # On Windows a separate worker can hold WebView2 handles for up to 12 seconds.
    deadline = time.monotonic() + timeout
    while any((root / "TMP").glob("dcc-buddy-webview2-*")):
        if time.monotonic() >= deadline:
            raise TimeoutError("Private WebView2 profile is still in use")
        time.sleep(0.1)


@contextmanager
def preview_root():
    directory = tempfile.TemporaryDirectory(prefix="dcc-buddy-onboarding-")
    try:
        yield Path(directory.name)
    finally:
        # After removing its profile the cleanup worker can still hold its
        # working directory open until Windows finishes tearing it down.
        deadline = time.monotonic() + 2
        while True:
            try:
                directory.cleanup()
                break
            except PermissionError as error:
                if getattr(error, "winerror", None) not in (5, 32, 33) or time.monotonic() >= deadline:
                    raise
                time.sleep(0.05)


def seed_previous_version(root, version):
    ledger = root / "DCC_BUDDY_HOME" / "migrations" / "state-ledger.json"
    ledger.parent.mkdir()
    with ledger.open("x", encoding="utf-8") as stream:
        json.dump({"schemaVersion": 3, "lastAppVersion": version, "firstInstalledVersion": version,
                   "lastMigratedAtMs": 0, "appliedMigrations": []}, stream)


def cargo(mode):
    if DEBUG.name.lower() != "debug":
        raise RuntimeError("For a build, DCC_BUDDY_PREVIEW_DIR must end in debug")
    env = os.environ.copy()
    env.update(CARGO_TARGET_DIR=str(DEBUG.parent), CARGO_BUILD_BUILD_DIR=str(DEBUG.parent))
    env.setdefault("CARGO_PROFILE_DEV_DEBUG", "0")
    env.setdefault("CARGO_PROFILE_TEST_DEBUG", "0")
    command = [VX, "cargo", mode, "--locked", "--manifest-path", "src-tauri/Cargo.toml",
               "--target-dir", str(DEBUG.parent), "--bin", "dcc-mcp-desktop"]
    return command, env


def ensure_voice_bridge():
    target = "x86_64-pc-windows-msvc"
    binary = ROOT / "src-tauri" / "binaries" / f"dcc-voice-bridge-{target}.exe"
    if not binary.is_file():
        subprocess.run([VX, "just", "build-voice-bridge", target], cwd=ROOT, check=True)


def build_client():
    command, env = cargo("build")
    tools = ("dcc-mcp-server", "dccmcp", "agent-buddy-daemon", "dcc-cua")
    if not all((ROOT / "src-tauri" / "binaries" / f"{tool}-x86_64-pc-windows-msvc.exe").is_file()
               for tool in tools):
        subprocess.run([VX, "just", "fetch-sidecars-windows"], cwd=ROOT, check=True)
    ensure_voice_bridge()
    subprocess.run([VX, "just", "build-frontend"], cwd=ROOT, check=True)
    subprocess.run(command, cwd=ROOT, env=env, check=True)
    print(f"Built {check_client(DEBUG)}")


def build_test_binary():
    ensure_voice_bridge()
    command, env = cargo("test")
    output = subprocess.check_output(command + ["--no-run", "--message-format=json"], cwd=ROOT, env=env)
    for line in output.splitlines():
        if not line.startswith(b"{"):
            continue
        record = json.loads(line)
        if (record.get("reason") == "compiler-artifact" and record.get("executable")
                and record["target"]["name"] == "dcc-mcp-desktop" and record["profile"]["test"]):
            return Path(record["executable"])
    raise RuntimeError("Cargo did not report the desktop test executable")


def verify(binary, root, env, instance):
    test_env = dict(env, DCC_BUDDY_TEST_INSTANCE=instance)
    result = subprocess.run([binary, "--exact", TEST, "--ignored", "--test-threads=1"],
                            cwd=root, env=test_env, capture_output=True, timeout=180)
    if result.returncode or b"test result: ok. 1 passed; 0 failed;" not in result.stdout:
        raise RuntimeError(f"Expected one passing live test: {TEST}")
    print(f"PASS {TEST}")


def report_guide_timings(log, seen):
    """Only project-owned phase names and monotonic times leave the isolated log."""
    phases = (
        "tauri initialized", "main webview created", "main window setup ready",
        "main navigation started", "main window watchdog expired", "main navigation finished",
        "main window revealed by watchdog", "main window revealed by frontend",
        "main window revealed after frontend error", "main window show failed",
        "frontend requested main window reveal", "guide foreground confirmed",
        "guide binding requested", "guide binding ready", "guide provider verified",
        "guide transfer requested", "guide transfer ready", "guide transfer refused",
        "guide grant requested", "guide grant received", "guide grant refused",
        "guide provider readiness failed", "guide grant timeout",
        "guide host hello failed", "guide host session failed", "guide interrupt unavailable",
        "guide companion requested", "guide companion show requested", "guide companion mounted",
        "guide fixture ready", "guide fixture approved", "guide fixture failed",
        "guide exact reference", "guide anchor received", "guide manual fallback",
        "guide navigation delivered", "guide navigation uncertain",
    )
    try:
        lines = log.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return
    for line in lines:
        match = re.fullmatch(r"([a-z ]{1,64}) elapsed_ms=([0-9]+)", line)
        if match and match[1] in phases and match[0] not in seen:
            seen.add(match[0])
            print(match[0], flush=True)


def watch_startup(child, log, timeout=120):
    """Report only known phases. A slow or delegated primary must never be terminated."""
    deadline = time.monotonic() + timeout
    seen = set()
    while True:
        try:
            code = child.wait(timeout=0.5)
        except subprocess.TimeoutExpired:
            code = None
        report_guide_timings(log, seen)
        if any(value.startswith("main window revealed after frontend error ") or
               value.startswith("main window show failed ") for value in seen):
            raise RuntimeError("DCC Buddy could not load the main view. Check WebView2 and rebuild.")
        if code is not None and code != 0:
            raise RuntimeError(f"DCC Buddy exited with status {code} before startup completed.")
        if any(value.startswith("frontend requested main window reveal ") for value in seen):
            return
        if code is not None:
            if seen:
                raise RuntimeError("DCC Buddy exited before the frontend acknowledged startup.")
            print("An existing DCC Buddy instance may own the session. No direct action was replayed.", flush=True)
            return
        if time.monotonic() >= deadline:
            raise RuntimeError("No frontend acknowledgement yet. DCC Buddy was left running. Do not start another copy.")


def regular_desktop(binary, env):
    with tempfile.TemporaryDirectory(prefix="dcc-buddy-live-", ignore_cleanup_errors=True) as folder:
        log = Path(folder) / "startup.log"
        child = subprocess.Popen([binary], cwd=ROOT, env=dict(env, DCC_MCP_DESKTOP_STARTUP_LOG=str(log)))
        print(f"DCC Buddy startup PID {child.pid}. Waiting for the main view.", flush=True)
        watch_startup(child, log)


def desktop(binary, root, env):
    log = root / "startup.log"
    child = subprocess.Popen([binary], cwd=root, env=dict(env, DCC_MCP_DESKTOP_STARTUP_LOG=str(log)))
    print(f"DCC Buddy preview PID {child.pid}. Quit the preview to end this run.", flush=True)
    try:
        if env.get("DCC_BUDDY_GUIDE_LIVE") or env.get("DCC_BUDDY_GUIDE_FIXTURE"):
            seen = set()
            while True:
                try:
                    code = child.wait(timeout=0.5)
                except subprocess.TimeoutExpired:
                    report_guide_timings(log, seen)
                    continue
                report_guide_timings(log, seen)
                break
        else:
            code = child.wait()
        if code:
            raise RuntimeError(f"DCC Buddy exited with status {code}")
        startup = log.read_bytes() if log.is_file() else b""
        if b"tauri initialized" not in startup:
            raise RuntimeError("Preview exited before Tauri initialized. Check WebView2 and rebuild.")
        if b"frontend requested main window reveal" not in startup:
            raise RuntimeError("The guide did not mount. Check WebView2 and rebuild the desktop.")
    finally:
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=15)
        wait_for_webview_cleanup(root)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--client", action="store_true", help="Run only the preview (default)")
    mode.add_argument("--coach-fixture", action="store_true", help="Open a private DCC Buddy host with a synthetic anchor")
    mode.add_argument("--live", action="store_true", help="Open the normal DCC Buddy client and WeCom guide")
    mode.add_argument("--live-preview", action="store_true", help="Open isolated navigation only, with no channel service")
    mode.add_argument("--blender", action="store_true", help="Add a private background Blender")
    mode.add_argument("--fixture-check", action="store_true", help="Check only Blender registration and shutdown")
    mode.add_argument("--verify", action="store_true", help="Run the live Tauri integration test")
    mode.add_argument("--check", action="store_true", help="Check the preview binary without launching it")
    mode.add_argument("--build", action="store_true", help="Build the preview without launching it")
    parser.add_argument("--start-guide", nargs=3, metavar=("RUNTIME", "PID", "HWND"),
                        help="Start once against an explicitly approved, exact WeCom binding")
    parser.add_argument("--previous-version", help="Seed a previous version in the temporary profile")
    args = parser.parse_args(argv)
    if args.start_guide:
        version, pid, hwnd = args.start_guide
        if (not (args.live or args.live_preview) or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version)
                or not all(re.fullmatch(r"[1-9][0-9]{0,19}", value) for value in (pid, hwnd))
                or int(pid) >= 2**32 or int(hwnd) >= 2**64):
            parser.error("Expected --live or --live-preview and a positive exact binding")
    if args.previous_version and not re.fullmatch(r"\d+\.\d+\.\d+", args.previous_version):
        parser.error("Expected a numeric previous version, e.g. 0.1.10")
    if args.build:
        build_client()
        return
    test = build_test_binary() if args.verify else None
    binary = None if args.verify or args.fixture_check else check_client(DEBUG, live=True) if args.live or args.live_preview else check_client(DEBUG)
    if args.live:
        env = dict(os.environ, DCC_BUDDY_GUIDE_LIVE="1")
        env.pop("DCC_BUDDY_GUIDE_DIRECT", None)
        if args.start_guide:
            env["DCC_BUDDY_GUIDE_DIRECT"] = ":".join(args.start_guide)
        env.pop(PREVIEW, None)
        env.pop(ISOLATED, None)
        regular_desktop(binary, env)
        return
    if args.check:
        print(f"Verified preview markers: {binary}")
        return
    if not (args.fixture_check or args.verify):
        claim_preview()
    with preview_root() as root:
        env = isolated_env(root)
        if args.coach_fixture:
            env["DCC_BUDDY_GUIDE_FIXTURE"]="1"
        if args.live_preview:
            env["DCC_BUDDY_GUIDE_LIVE"] = "1"
            if args.start_guide:
                env["DCC_BUDDY_GUIDE_DIRECT"] = ":".join(args.start_guide)
        if args.previous_version:
            seed_previous_version(root, args.previous_version)
        if args.blender or args.fixture_check or args.verify:
            cli = DEBUG / "dccmcp.exe"
            if not cli.is_file():
                cli = ROOT / "src-tauri" / "binaries" / "dccmcp-x86_64-pc-windows-msvc.exe"
            with blender_fixture(root, env, BLENDER, cli) as instance:
                if test:
                    verify(test, root, env, instance)
                elif args.blender:
                    desktop(binary, root, env)
        else:
            desktop(binary, root, env)


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, ValueError, HTTPException, subprocess.SubprocessError) as error:
        print(f"DCC Buddy: {error}", file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        sys.exit(130)
