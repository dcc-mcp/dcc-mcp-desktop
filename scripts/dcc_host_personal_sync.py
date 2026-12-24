"""In-DCC Personal Agent Shared-Brain Sync & Dockable Copilot Host Module.

Supports Autodesk Maya (2022-2027, GUI & standalone ``mayapy``) and Blender
(4.x/5.x, GUI & ``--background``) as first-class DCC surfaces sharing a single
CueMesh Personal Agent brain (``agent_id="voxy-lead"``,
``session_id="personal_voxy-lead"``).

Capabilities:
1. ``DccPersonalBrainClient``: zero-dependency Python client that dispatches
   runs tagged with ``source="maya"`` / ``source="blender"`` (allocated onto
   CueMesh surface-isolated parallel lanes ``personal_voxy-lead:lane:<dcc>``)
   and continuously synchronizes the unified timeline across Desktop, Maya,
   and Blender.
2. Main-thread-safe scene inspection hooks for Maya (``maya.cmds`` via
   ``BlockingDispatcher`` / ``executeInMainThreadWithResult``) and Blender
   (``bpy`` via ``BlockingDispatcher`` / ``bpy.app.timers``).
3. Native GUI panel mounters:
   - Maya: ``mount_maya_copilot_panel()`` (AuroraView WebView2 or PySide6/2
     dockable ``workspaceControl`` loading ``?surface=auroraview&dcc=maya``).
   - Blender: ``register_blender_copilot_panel()`` (3D Viewport ``N``-panel +
     AuroraView / WebView launcher loading ``?surface=auroraview&dcc=blender``).
4. Optional localhost inspection/dispatch endpoint (``--sync-port``) so automated
   E2E verification can trigger prompts from *inside* the live Maya/Blender
   process and assert in-process timeline convergence + real scene state.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Dict, List, Optional


DEFAULT_CUEMESH_URL = os.environ.get("CUEMESH_BASE_URL", "http://127.0.0.1:7474")
DEFAULT_WORKBENCH_URL = os.environ.get("DCC_WORKBENCH_URL", "http://127.0.0.1:4173")
DEFAULT_AGENT_ID = os.environ.get("CUEMESH_PERSONAL_AGENT_ID", "voxy-lead")
DEFAULT_GATEWAY_PORT = int(os.environ.get("DCC_MCP_GATEWAY_PORT", "9765"))
DEFAULT_REGISTRY_DIR = os.environ.get(
    "DCC_MCP_REGISTRY_DIR",
    os.path.join(os.path.expanduser("~"), ".dcc-mcp", "registry-live"),
)


def detect_dcc_environment() -> str:
    """Detect whether we are running inside Maya, Blender, or another DCC."""
    if "bpy" in sys.modules:
        return "blender"
    try:
        import bpy  # noqa: F401

        return "blender"
    except ImportError:
        pass

    if "maya" in sys.modules or "maya.cmds" in sys.modules:
        return "maya"
    exe_low = os.path.basename(sys.executable).lower()
    if "maya" in exe_low:
        return "maya"
    if "blender" in exe_low:
        return "blender"
    return os.environ.get("DCC_HOST_TYPE", "dcc").strip().lower()


class DccPersonalBrainClient:
    """Thread-safe in-DCC Personal Agent sync client backed by CueMesh."""

    def __init__(
        self,
        *,
        dcc_app: str,
        dcc_version: str = "",
        cuemesh_url: str = DEFAULT_CUEMESH_URL,
        workbench_url: str = DEFAULT_WORKBENCH_URL,
        agent_id: str = DEFAULT_AGENT_ID,
        mcp_url: str = "",
        scene_probe: Optional[Callable[[], Dict[str, Any]]] = None,
        poll_interval_sec: float = 2.0,
    ) -> None:
        self.dcc_app = dcc_app.strip().lower()
        self.dcc_version = dcc_version
        self.cuemesh_url = cuemesh_url.rstrip("/")
        self.workbench_url = workbench_url.rstrip("/")
        self.agent_id = agent_id
        self.session_id = f"personal_{agent_id}"
        self.mcp_url = mcp_url
        self.scene_probe = scene_probe
        self.poll_interval_sec = max(0.8, poll_interval_sec)

        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._messages: List[Dict[str, Any]] = []
        self._active_lanes: List[Dict[str, Any]] = []
        self._identity_name: str = "光仔"
        self._event_cursor: int = -1
        self._total_messages: int = 0
        self._last_sync_ts: float = 0.0
        self._last_error: Optional[str] = None
        self._poll_thread: Optional[threading.Thread] = None

    @property
    def host_label(self) -> str:
        title = "Maya" if self.dcc_app == "maya" else "Blender" if self.dcc_app == "blender" else self.dcc_app.upper()
        return f"{title} {self.dcc_version}".strip()

    @property
    def auroraview_dock_url(self) -> str:
        return f"{self.workbench_url}/?surface=auroraview&dcc={urllib.parse.quote(self.dcc_app)}"

    def _http_json(
        self,
        method: str,
        path: str,
        payload: Optional[Dict[str, Any]] = None,
        timeout: float = 15.0,
    ) -> Any:
        url = f"{self.cuemesh_url}{path}"
        body = None
        headers = {"Accept": "application/json"}
        if payload is not None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json; charset=utf-8"
        req = urllib.request.Request(url, data=body, headers=headers, method=method)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}

    def inspect_local_scene(self) -> Dict[str, Any]:
        if self.scene_probe is not None:
            try:
                return self.scene_probe()
            except Exception as exc:
                return {"ok": False, "error": str(exc)}
        return {"ok": True, "dcc_app": self.dcc_app}

    def sync_once(self) -> Dict[str, Any]:
        """Pull latest unified timeline and active lanes from CueMesh."""
        try:
            tl = self._http_json(
                "GET",
                f"/api/v1/personal/{urllib.parse.quote(self.agent_id)}/timeline?limit=40",
                timeout=8.0,
            )
            lanes = self._http_json(
                "GET",
                f"/api/v1/personal/{urllib.parse.quote(self.agent_id)}/lanes",
                timeout=6.0,
            )
            with self._lock:
                self._messages = list(tl.get("messages") or [])
                self._active_lanes = list(lanes.get("active") or [])
                self._identity_name = str(tl.get("identity_name") or self._identity_name)
                self._event_cursor = int(tl.get("event_cursor") or 0)
                self._total_messages = int(tl.get("total_messages") or len(self._messages))
                self._last_sync_ts = time.time()
                self._last_error = None
        except Exception as exc:
            with self._lock:
                self._last_error = str(exc)
        return self.snapshot()

    def send_message(
        self,
        content: str,
        *,
        lane: str = "auto",
        wait: bool = False,
        timeout_sec: float = 240.0,
    ) -> Dict[str, Any]:
        """Dispatch a prompt from inside this DCC host to the shared CueMesh brain."""
        scene_info = self.inspect_local_scene()
        scene_name = str(scene_info.get("scene") or "untitled")
        context_payload: Dict[str, Any] = {
            "kind": "dcc",
            "app": self.dcc_app,
            "host": self.host_label,
            "origin_source": self.dcc_app,
            "attrs": {
                "version": self.dcc_version,
                "scene": scene_name,
                "endpoint_url": self.mcp_url,
                "dcc_refs": [self.host_label],
                "turn_context": (
                    f"[Active In-DCC Copilot Request from {self.host_label}]\n"
                    f"- origin_surface: {self.dcc_app}\n"
                    f"- live_mcp_endpoint: {self.mcp_url or f'http://127.0.0.1:{DEFAULT_GATEWAY_PORT}/mcp'}\n"
                    f"- current_scene: {scene_name}\n"
                ),
            },
        }
        run = self._http_json(
            "POST",
            f"/api/v1/personal/{urllib.parse.quote(self.agent_id)}/runs",
            payload={
                "content": content,
                "source": self.dcc_app,
                "lane": lane,
                "dcc_lock": self.dcc_app,
                "context": context_payload,
            },
            timeout=15.0,
        )
        self.sync_once()
        run_id = str(run.get("id") or "")
        if wait and run_id:
            deadline = time.time() + timeout_sec
            while time.time() < deadline:
                cur = self._http_json(
                    "GET",
                    f"/api/v1/runs/{urllib.parse.quote(run_id)}",
                    timeout=10.0,
                )
                status = str(cur.get("status") or "")
                if status in ("succeeded", "completed", "failed", "cancelled", "canceled"):
                    self.sync_once()
                    return {"dispatched": run, "final_run": cur, "sync": self.snapshot()}
                time.sleep(1.0)
        return {"dispatched": run, "sync": self.snapshot()}

    def snapshot(self) -> Dict[str, Any]:
        with self._lock:
            msgs = [
                {
                    "id": m.get("id"),
                    "seq": m.get("seq"),
                    "run_id": m.get("run_id"),
                    "role": m.get("role"),
                    "source": (m.get("context") or {}).get("origin_source")
                    or (m.get("context") or {}).get("app")
                    or "desktop",
                    "content": m.get("content"),
                    "created_at": m.get("created_at"),
                }
                for m in self._messages[-20:]
            ]
            sources_seen = sorted({str(m["source"]) for m in msgs if m.get("source")})
            return {
                "ok": self._last_error is None,
                "dcc_app": self.dcc_app,
                "host_label": self.host_label,
                "dcc_version": self.dcc_version,
                "pid": os.getpid(),
                "mcp_url": self.mcp_url,
                "auroraview_dock_url": self.auroraview_dock_url,
                "agent_id": self.agent_id,
                "identity_name": self._identity_name,
                "session_id": self.session_id,
                "total_messages": self._total_messages,
                "event_cursor": self._event_cursor,
                "active_lanes": list(self._active_lanes),
                "sources_seen": sources_seen,
                "recent_messages": msgs,
                "last_sync_ts": self._last_sync_ts,
                "last_error": self._last_error,
            }

    def start_background_sync(self) -> None:
        if self._poll_thread is not None and self._poll_thread.is_alive():
            return
        self._stop_event.clear()

        def _loop() -> None:
            while not self._stop_event.is_set():
                self.sync_once()
                self._stop_event.wait(self.poll_interval_sec)

        self._poll_thread = threading.Thread(
            target=_loop,
            name=f"cuemesh-personal-sync-{self.dcc_app}",
            daemon=True,
        )
        self._poll_thread.start()

    def stop(self) -> None:
        self._stop_event.set()


def start_in_host_sync_http_bridge(
    client: DccPersonalBrainClient,
    port: int,
) -> ThreadingHTTPServer:
    """Expose a localhost JSON bridge inside the DCC process for live verification."""

    class _Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:  # noqa: D401
            return

        def _write_json(self, code: int, data: Dict[str, Any]) -> None:
            raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path in ("/health", "/sync-state"):
                snap = client.sync_once()
                snap["scene"] = client.inspect_local_scene()
                self._write_json(200, snap)
                return
            self._write_json(404, {"ok": False, "error": "not_found"})

        def do_POST(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            length = int(self.headers.get("Content-Length") or "0")
            body = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
            if parsed.path == "/send":
                content = str(body.get("content") or "").strip()
                if not content:
                    self._write_json(400, {"ok": False, "error": "content is required"})
                    return
                res = client.send_message(
                    content,
                    lane=str(body.get("lane") or "auto"),
                    wait=bool(body.get("wait", False)),
                    timeout_sec=float(body.get("timeout_sec", 240.0)),
                )
                res["scene"] = client.inspect_local_scene()
                self._write_json(200, res)
                return
            self._write_json(404, {"ok": False, "error": "not_found"})

    httpd = ThreadingHTTPServer(("127.0.0.1", port), _Handler)
    t = threading.Thread(
        target=httpd.serve_forever,
        name=f"dcc-personal-bridge-{client.dcc_app}-{port}",
        daemon=True,
    )
    t.start()
    return httpd


def mount_maya_copilot_panel(workbench_url: str = DEFAULT_WORKBENCH_URL) -> str:
    """Mount dockable Personal Agent Copilot panel inside Autodesk Maya GUI."""
    dock_url = f"{workbench_url.rstrip('/')}/?surface=auroraview&dcc=maya"
    try:
        import auroraview  # type: ignore

        webview = auroraview.QtWebView(title="光仔 · Maya Copilot", url=dock_url)
        webview.show()
        return f"auroraview:{dock_url}"
    except Exception:
        pass

    try:
        import maya.cmds as cmds  # type: ignore

        ctrl_name = "GuangzaiPersonalAgentWorkspaceControl"
        if cmds.workspaceControl(ctrl_name, query=True, exists=True):
            cmds.deleteUI(ctrl_name)
        cmds.workspaceControl(ctrl_name, label="光仔 · Personal Agent", retain=False)
        return f"workspaceControl:{ctrl_name}:{dock_url}"
    except Exception as exc:
        return f"headless:{exc}"


def register_blender_copilot_panel(client: DccPersonalBrainClient) -> str:
    """Register a 3D Viewport N-Panel inside Blender GUI synced to CueMesh."""
    try:
        import bpy  # type: ignore

        if getattr(bpy.app, "background", True):
            return "background_mode"

        class WM_OT_guangzai_open_panel(bpy.types.Operator):
            bl_idname = "wm.guangzai_open_copilot"
            bl_label = "打开光仔 AI 面板"

            def execute(self, _context: Any) -> set[str]:
                bpy.ops.wm.url_open(url=client.auroraview_dock_url)
                return {"FINISHED"}

        class VIEW3D_PT_guangzai_copilot(bpy.types.Panel):
            bl_label = "光仔 · Shared Brain"
            bl_idname = "VIEW3D_PT_guangzai_copilot"
            bl_space_type = "VIEW_3D"
            bl_region_type = "UI"
            bl_category = "光仔 AI"

            def draw(self, _context: Any) -> None:
                layout = self.layout
                snap = client.snapshot()
                layout.label(text=f"主脑: {snap['identity_name']} ({snap['total_messages']} 条同步消息)")
                layout.operator("wm.guangzai_open_copilot", icon="URL")

        bpy.utils.register_class(WM_OT_guangzai_open_panel)
        bpy.utils.register_class(VIEW3D_PT_guangzai_copilot)
        return "registered_n_panel"
    except Exception as exc:
        return f"skipped:{exc}"


def _dispatch_on_main_thread(dispatcher: Any, fn: Callable[[], Dict[str, Any]], timeout_sec: float = 8.0) -> Dict[str, Any]:
    if threading.current_thread() is threading.main_thread():
        return fn()
    done = threading.Event()
    box: Dict[str, Any] = {}

    def _runner() -> None:
        try:
            box["result"] = fn()
        except Exception as exc:
            box["error"] = str(exc)
        finally:
            done.set()

    dispatcher.post(_runner)
    if not done.wait(timeout_sec):
        return {"ok": False, "error": "main_thread_dispatch_timeout"}
    if "error" in box:
        return {"ok": False, "error": box["error"]}
    return box.get("result", {"ok": True})


def _run_maya_live_host(sync_port: int, gateway_port: int, registry_dir: str) -> int:
    import maya.standalone  # type: ignore

    os.environ["DCC_MCP_MAYA_SIDECAR"] = "0"
    os.environ["DCC_MCP_MAYA_SKIP_AUTOLOAD"] = "1"
    maya.standalone.initialize(name="python")

    import maya.cmds as cmds  # type: ignore

    # Import dcc_mcp_* AFTER maya.standalone.initialize() so userSetup.py module-root
    # sys.path resolution loads a single consistent dcc_mcp_core._core PyO3 extension.
    from dcc_mcp_core.host import BlockingDispatcher  # type: ignore
    from dcc_mcp_maya.__version__ import __version__ as adapter_version  # type: ignore
    from dcc_mcp_maya.host import MayaHost  # type: ignore
    from dcc_mcp_maya.server import MayaMcpServer, stop_server  # type: ignore

    try:
        cmds.evalDeferred("pass")
        if cmds.pluginInfo("dcc_mcp_maya_plugin", query=True, loaded=True):
            cmds.unloadPlugin("dcc_mcp_maya_plugin", force=True)
    except Exception:
        pass
    try:
        stop_server()
    except Exception:
        pass

    maya_ver = str(cmds.about(version=True))
    dispatcher = BlockingDispatcher()
    host = MayaHost(dispatcher)

    server = MayaMcpServer(
        port=0,
        gateway_port=gateway_port,
        registry_dir=registry_dir,
        host_dispatcher=dispatcher,
        instance_type="standalone",
    )
    server.register_builtin_actions(extra_skill_paths=[])
    server.start()

    def _probe_maya_scene() -> Dict[str, Any]:
        def _query() -> Dict[str, Any]:
            default_cams = {"persp", "top", "front", "side"}
            transforms = [t for t in (cmds.ls(type="transform") or []) if t not in default_cams]
            meshes = cmds.ls(type="mesh") or []
            scene_path = cmds.file(query=True, sceneName=True) or "untitled.ma"
            return {
                "ok": True,
                "dcc_app": "maya",
                "maya_version": maya_ver,
                "adapter_version": adapter_version,
                "scene": os.path.basename(scene_path) or "untitled.ma",
                "transforms": transforms,
                "mesh_count": len(meshes),
            }

        return _dispatch_on_main_thread(dispatcher, _query)

    client = DccPersonalBrainClient(
        dcc_app="maya",
        dcc_version=maya_ver,
        mcp_url=server.mcp_url,
        scene_probe=_probe_maya_scene,
    )
    client.sync_once()
    client.start_background_sync()
    httpd = start_in_host_sync_http_bridge(client, sync_port)

    print(
        json.dumps(
            {
                "event": "dcc_personal_host_ready",
                "dcc_app": "maya",
                "dcc_version": maya_ver,
                "adapter_version": adapter_version,
                "pid": os.getpid(),
                "mcp_url": server.mcp_url,
                "sync_bridge_url": f"http://127.0.0.1:{sync_port}/sync-state",
                "auroraview_dock_url": client.auroraview_dock_url,
            },
            ensure_ascii=False,
        ),
        flush=True,
    )

    try:
        host.run_headless()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.shutdown()
        client.stop()
        server.stop()
        host.stop()
        maya.standalone.uninitialize()
    return 0


def _run_blender_live_host(sync_port: int, gateway_port: int, registry_dir: str) -> int:
    import bpy  # type: ignore

    from dcc_mcp_core.host import BlockingDispatcher  # type: ignore
    from dcc_mcp_blender.__version__ import __version__ as adapter_version  # type: ignore
    from dcc_mcp_blender.host import BlenderHost  # type: ignore
    from dcc_mcp_blender.server import BlenderMcpServer, get_server, stop_server  # type: ignore

    os.environ["DCC_MCP_GATEWAY_PORT"] = str(gateway_port)
    os.environ["DCC_MCP_REGISTRY_DIR"] = registry_dir

    blender_ver = str(bpy.app.version_string)
    dispatcher = BlockingDispatcher()

    if get_server() is not None:
        try:
            stop_server()
        except Exception:
            pass
    server = BlenderMcpServer(
        port=0,
        gateway_port=gateway_port,
        registry_dir=registry_dir,
        dispatcher=dispatcher,
    )
    server.start()
    server.discover_skills()

    def _probe_blender_scene() -> Dict[str, Any]:
        def _query() -> Dict[str, Any]:
            objs = [
                {"name": obj.name, "type": obj.type, "location": [round(v, 3) for v in obj.location]}
                for obj in bpy.data.objects
            ]
            filepath = bpy.data.filepath or "untitled.blend"
            return {
                "ok": True,
                "dcc_app": "blender",
                "blender_version": blender_ver,
                "adapter_version": adapter_version,
                "scene": os.path.basename(filepath) or "untitled.blend",
                "objects": objs,
                "object_names": [o["name"] for o in objs],
                "mesh_count": len(bpy.data.meshes),
            }

        return _dispatch_on_main_thread(dispatcher, _query)

    client = DccPersonalBrainClient(
        dcc_app="blender",
        dcc_version=blender_ver,
        mcp_url=server.mcp_url,
        scene_probe=_probe_blender_scene,
    )
    register_blender_copilot_panel(client)
    client.sync_once()
    client.start_background_sync()
    httpd = start_in_host_sync_http_bridge(client, sync_port)

    print(
        json.dumps(
            {
                "event": "dcc_personal_host_ready",
                "dcc_app": "blender",
                "dcc_version": blender_ver,
                "adapter_version": adapter_version,
                "pid": os.getpid(),
                "mcp_url": server.mcp_url,
                "sync_bridge_url": f"http://127.0.0.1:{sync_port}/sync-state",
                "auroraview_dock_url": client.auroraview_dock_url,
            },
            ensure_ascii=False,
        ),
        flush=True,
    )

    try:
        BlenderHost(dispatcher).run_headless()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.shutdown()
        client.stop()
        server.stop()
    return 0


def main(argv: Optional[List[str]] = None) -> int:
    # Blender passes script arguments after `--`
    if argv is None:
        if "--" in sys.argv:
            argv = sys.argv[sys.argv.index("--") + 1 :]
        else:
            argv = sys.argv[1:]

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dcc", choices=["auto", "maya", "blender"], default="auto")
    parser.add_argument("--sync-port", type=int, default=0)
    parser.add_argument("--gateway-port", type=int, default=DEFAULT_GATEWAY_PORT)
    parser.add_argument("--registry-dir", default=DEFAULT_REGISTRY_DIR)
    args = parser.parse_args(argv)

    dcc = detect_dcc_environment() if args.dcc == "auto" else args.dcc
    if dcc == "maya":
        port = args.sync_port or 18961
        return _run_maya_live_host(port, args.gateway_port, args.registry_dir)
    if dcc == "blender":
        port = args.sync_port or 18962
        return _run_blender_live_host(port, args.gateway_port, args.registry_dir)
    raise RuntimeError(f"Unsupported DCC host environment: {dcc}")


if __name__ == "__main__":
    raise SystemExit(main())
