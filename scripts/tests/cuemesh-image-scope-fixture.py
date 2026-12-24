import base64
import json
import os
import pathlib
import struct
import subprocess
import sys
import tempfile
import threading
import time
import uuid
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

if len(sys.argv) != 2:
    raise SystemExit("Provide the CueMesh executable path.")
executable = pathlib.Path(sys.argv[1]).resolve(strict=True)


def chunk(kind, data):
    return (
        struct.pack(">I", len(data))
        + kind
        + data
        + struct.pack(">I", zlib.crc32(kind + data))
    )


w, h = 280, 160
pixels = []
for y in range(h):
    row = bytearray([0])
    for x in range(w):
        color = (244, 244, 244)
        if any(
            (x - cx) ** 2 + (y - cy) ** 2 < 16**2
            for cx, cy in [(42, 46), (83, 120), (115, 70)]
        ):
            color = (220, 30, 54)
        if (168 < x < 199 or 221 < x < 252) and 57 < y < 97:
            color = (22, 76, 202)
        row.extend(color)
    pixels.append(row)
image = (
    b"\x89PNG\r\n\x1a\n"
    + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
    + chunk(b"IDAT", zlib.compress(b"".join(pixels)))
    + chunk(b"IEND", b"")
)
data = base64.b64encode(image).decode()

targets = [str(uuid.uuid4()) for _ in range(2)]


class Gateway(BaseHTTPRequestHandler):
    def emit(self, result):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(result).encode())

    def do_GET(self):
        assert self.path == "/v1/instances"
        self.emit(
            {
                "instances": [
                    {
                        "instance_id": t,
                        "dcc_type": "maya",
                        "instance_short": t[:8],
                        "display_id": t,
                        "status": "available",
                        "stale": False,
                    }
                    for t in targets
                ]
            }
        )

    def do_POST(self):
        assert self.path == "/v1/call"
        args = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        target = next(t for t in targets if t[:8] == args["tool_slug"].split(".")[1])
        self.emit(
            {
                "request_id": str(uuid.uuid4()),
                "output": {"success": True},
                "_meta": {"dcc": {"instance_id": target}},
            }
        )

    def log_message(self, *args):
        pass


gateway = ThreadingHTTPServer(("127.0.0.1", 0), Gateway)
threading.Thread(target=gateway.serve_forever, daemon=True).start()
with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
    root = pathlib.Path(tmp)
    (root / "team.cuemesh.yaml").write_text(
        """apiVersion: cuemesh.dev/v1
kind: Team
metadata: {name: image-verification, manifest: image-verification}
agents:
  - id: codex
    type: generic
    capabilities: {sessions: supported, acp: supported}
    entrypoints:
      acp: {command: [codex, app-server], cwd: "env:CUEMESH_WORKSPACE", protocol: codex-app-server}
  - id: claude
    type: generic
    entrypoints:
      acp: {command: [claude], protocol: claude-cli}
  - id: buddy
    type: workbuddy
    entrypoints:
      acp: {command: [codebuddy, --acp]}
  - id: enterprise
    type: workbuddy
    entrypoints:
      acp: {protocol: workbuddy-enterprise-acp}
""".replace(
            "[codex, app-server]",
            json.dumps(
                [
                    sys.executable,
                    str(
                        pathlib.Path(__file__).with_name(
                            "codex-image-protocol-fixture.py"
                        )
                    ),
                ]
            ),
        )
    )
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("CUEMESH_")}
    env.update(
        CUEMESH_HOME=tmp,
        CUEMESH_WORKSPACE=tmp,
        CUEMESH_DCC_MCP_URL=f"http://127.0.0.1:{gateway.server_port}",
    )
    process = subprocess.Popen(
        [
            str(executable),
            "serve",
            "--bind",
            "127.0.0.1:0",
            "--dir",
            tmp,
            "--database",
            str(root / "db.sqlite"),
        ],
        env=env,
        cwd=tmp,
        stdout=subprocess.DEVNULL,
    )

    base = None

    def api(path, payload=None, code=None):
        request = Request(
            base + "/api/v1" + path,
            None if payload is None else json.dumps(payload).encode(),
            {"Content-Type": "application/json"},
        )
        try:
            with urlopen(request, timeout=5) as r:
                status = r.status
                out = json.load(r)
        except HTTPError as e:
            status = e.code
            out = json.load(e)
        assert status == code if code else status < 300, (status, out)
        return out

    try:
        for _ in range(100):
            try:
                endpoint = json.loads(
                    (root / "run" / "cuemesh.endpoint.json").read_text()
                )
                if endpoint["pid"] == process.pid:
                    base = "http://" + endpoint["bind"]
                    break
            except (OSError, ValueError, KeyError):
                pass
            if process.poll() is not None:
                raise RuntimeError(
                    "The isolated CueMesh process exited during startup."
                )
            time.sleep(0.2)
        if not base:
            raise RuntimeError("The isolated CueMesh endpoint was not published.")
        for _ in range(30):
            try:
                runtimes = api("/runtimes")
                break
            except URLError:
                time.sleep(0.2)
        else:
            raise RuntimeError("The isolated CueMesh API did not become ready.")
        caps = {
            r["agent_id"]: r["entrypoints"]["acp"]["image_input"]
            for r in runtimes["runtimes"]
        }
        assert caps == {
            "codex": "supported",
            "claude": "supported",
            "buddy": "unknown",
            "enterprise": "unsupported",
        }, caps
        session = api("/sessions", {"agent_id": "codex"})["id"]
        route = "/sessions/" + session
        other = "/sessions/" + api("/sessions", {"agent_id": "codex"})["id"]
        enterprise = "/sessions/" + api("/sessions", {"agent_id": "enterprise"})["id"]
        asset = {"name": "synthetic.png", "mime_type": "image/png", "data": data}
        api(route + "/images", {**asset, "mime_type": "image/jpeg"}, 400)
        api(route + "/images", {**asset, "data": "invalid"}, 400)
        id = api(route + "/images", asset, 201)["id"]
        assert api(route + "/images/" + id)["data"] == data
        api(other + "/images/" + id, code=404)
        context = {"kind": "browser", "app": "qa", "attrs": {"reference_image_id": id}}
        api(other + "/runs", {"content": "cross session", "context": context}, 404)
        api(enterprise + "/runs", {"content": "unsupported", "context": context}, 400)

        def run(content, context=None):
            body = {"content": content}
            if context:
                body["context"] = context
            run = api(route + "/runs", body, 202)["id"]
            end = time.monotonic() + 130
            while time.monotonic() < end:
                status = api("/runs/" + run)
                if status["status"] in ("completed", "failed", "cancelled"):
                    break
                time.sleep(0.3)
            assert status["status"] == "completed", status
            events = api(route + "/events.json")["events"]
            assert any(
                e["event_type"] == "prompt.delta" and e["data"]["run_id"] == run
                for e in events
            )
            assert data not in json.dumps(events)
            messages = api(route + "/messages")["messages"]
            return messages[-1]["content"].strip()

        first = {
            "kind": "dcc",
            "app": "maya",
            "attrs": {"gateway_session": targets[0], "reference_image_id": id},
        }
        same = {"kind": "dcc", "app": "maya", "attrs": {"gateway_session": targets[0]}}
        second = {
            "kind": "dcc",
            "app": "maya",
            "attrs": {"gateway_session": targets[1]},
        }
        assert run("expect image", first) == "fixture verified"
        assert run("expect image", same) == "fixture verified"
        assert run("expect no image", second) == "fixture verified"
        print(
            "fixture verified capability, upload, session isolation, invalid inputs, Codex SSE events, exact DCC reuse and target isolation",
            flush=True,
        )
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=8)
        gateway.shutdown()
        gateway.server_close()
