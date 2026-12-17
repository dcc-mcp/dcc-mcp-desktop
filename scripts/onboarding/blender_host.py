"""Serve an empty, background Blender session for the local connection guide."""
import os
import sys
import time
from pathlib import Path

sys.dont_write_bytecode = True

from dcc_mcp_blender.host import BlenderUiDispatcher
from dcc_mcp_blender.server import BlenderMcpServer

dispatcher = BlenderUiDispatcher()
server = BlenderMcpServer(
    port=0,
    registry_dir=os.environ["DCC_MCP_REGISTRY_DIR"],
    gateway_port=int(os.environ["DCC_MCP_GATEWAY_PORT"]),
    enable_gateway_failover=False,
    dispatcher=dispatcher,
    enable_workflows=False,
    metrics_enabled=False,
)
config = server._config
if (config.host != "127.0.0.1" or config.gateway_remote_port != 0
        or config.registry_dir != os.environ["DCC_MCP_REGISTRY_DIR"]):
    raise RuntimeError("Expected a private loopback registry")
server.start()
try:
    Path("ready").write_text(str(server.port), encoding="ascii")
    deadline = time.monotonic() + 1800
    while not Path("stop").exists() and time.monotonic() < deadline:
        dispatcher._timer_tick()
        time.sleep(0.03)
finally:
    server.stop()
