"""Run inside the launcher's factory-startup background Blender process."""

import ctypes
import json
import os
from pathlib import Path
import sys
import time

sys.dont_write_bytecode = True


def check_config(server, registry, port):
    config = server._config
    if (config.host != "127.0.0.1" or config.gateway_port != port
            or config.gateway_remote_host not in ("127.0.0.1", None, "")
            or config.gateway_remote_port != 0 or server._enable_gateway_failover
            or Path(config.registry_dir).resolve() != registry):
        raise RuntimeError("Refusing a non-private Blender service")


def run():
    import bpy

    root = Path.cwd().resolve()
    registry = Path(os.environ["DCC_MCP_REGISTRY_DIR"]).resolve()
    port = int(os.environ["DCC_MCP_GATEWAY_PORT"])
    parent = int(os.environ["DCC_BUDDY_FIXTURE_OWNER"])
    if (not bpy.app.background or "--factory-startup" not in sys.argv or bpy.data.filepath
            or parent != os.getppid() or registry != root / "DCC_MCP_REGISTRY_DIR"
            or os.environ.get("DCC_MCP_DESKTOP_ISOLATED") != "1" or not 0 < port <= 65535):
        raise RuntimeError("Use the isolated launcher")

    # Keep a handle to the original launcher. A reused PID cannot keep the fixture alive.
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = [ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]
    kernel.OpenProcess.restype = ctypes.c_void_p
    kernel.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    kernel.CloseHandle.argtypes = [ctypes.c_void_p]
    owner = kernel.OpenProcess(0x00100000, False, parent)  # SYNCHRONIZE only
    if not owner:
        raise RuntimeError("Launcher is unavailable")
    try:
        from dcc_mcp_blender.host import BlenderUiDispatcher
        from dcc_mcp_blender.server import BlenderMcpServer

        dispatcher = BlenderUiDispatcher()
        server = BlenderMcpServer(
            port=0, registry_dir=str(registry), gateway_port=port,
            enable_gateway_failover=False, dispatcher=dispatcher,
            enable_workflows=False, metrics_enabled=False,
        )
        check_config(server, registry, port)
        try:
            server.start()
            if not server.is_running or not server.instance_id:
                raise RuntimeError("Blender did not receive an instance ID")
            record = {"pid": os.getpid(), "instance_id": str(server.instance_id), "port": server.port}
            tmp = root / "ready.tmp"
            tmp.write_text(json.dumps(record), encoding="ascii")
            tmp.replace(root / "ready")
            deadline = time.monotonic() + 1800
            while not (root / "stop").exists() and time.monotonic() < deadline:
                if kernel.WaitForSingleObject(owner, 0) != 258:  # WAIT_TIMEOUT
                    break
                dispatcher._timer_tick()
                time.sleep(0.03)
        finally:
            server.stop()
    finally:
        kernel.CloseHandle(owner)


if __name__ == "__main__":
    run()
