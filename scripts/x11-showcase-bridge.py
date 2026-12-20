import base64
import hashlib
import hmac
import json
import os
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


ROOT = Path(os.environ["DCC_BUDDY_X11_WEB_ROOT"]).resolve()
GRANTS = Path(os.environ["DCC_BUDDY_X11_GRANTS"]).resolve()
EXPECTED_SCOPE = json.loads(os.environ["DCC_BUDDY_X11_SCOPE"])
INSTANCE = os.environ["DCC_BUDDY_X11_INSTANCE"]
PORT = int(os.environ.get("DCC_BUDDY_X11_PORT", "8765"))


def read_grant():
    document = json.loads(GRANTS.read_text(encoding="utf-8"))
    for grant in document.get("grants", []):
        if grant.get("instance") == INSTANCE and grant.get("scope") == EXPECTED_SCOPE:
            return grant
    raise RuntimeError("matching private display grant is missing")


def read_frame():
    grant = read_grant()
    path = GRANTS.parent / INSTANCE / "display.json"
    envelope = json.loads(path.read_text(encoding="utf-8"))
    payload_text = envelope["payload"]
    expected_mac = hmac.new(
        bytes.fromhex(grant["secret"]), payload_text.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    if not hmac.compare_digest(expected_mac, envelope["mac"]):
        raise RuntimeError("private display signature mismatch")
    frame = json.loads(payload_text)
    now = int(time.time() * 1000)
    if frame.get("instance") != INSTANCE or frame.get("scope") not in (None, EXPECTED_SCOPE):
        raise RuntimeError("private display identity mismatch")
    if abs(now - int(frame["sentMs"])) > 3500:
        raise RuntimeError("private display frame expired")
    return frame, grant


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, *_args):
        return

    def send_json(self, data, status=200):
        raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        print(f"x11_bridge_get {self.path}", flush=True)
        if self.path == "/__dcc_buddy_x11/scopes":
            try:
                read_frame()
                self.send_json([EXPECTED_SCOPE])
            except Exception as error:
                print(f"x11_bridge_scopes_error {error}", flush=True)
                self.send_json([])
            return
        if self.path.startswith("/__dcc_buddy_x11/list"):
            try:
                frame, grant = read_frame()
                self.send_json([{k: frame[k] for k in (
                    "version", "provider", "runtime", "application", "instance", "pid", "hwnd",
                    "display", "seq", "epoch", "owner", "recording", "sentMs", "width", "height",
                    "stage", "progress", "ack") } | {"controls": grant["controls"]}])
            except Exception as error:
                print(f"x11_bridge_list_error {error}", flush=True)
                self.send_json([])
            return
        super().do_GET()

    def do_POST(self):
        print(f"x11_bridge_post {self.path}", flush=True)
        if not self.path.startswith("/__dcc_buddy_x11/"):
            self.send_json({"error": "not found"}, 404)
            return
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length) or b"{}")
        try:
            frame, grant = read_frame()
            if self.path.endswith("/scopes"):
                self.send_json([EXPECTED_SCOPE])
                return
            if self.path.endswith("/list"):
                data = [{k: frame[k] for k in (
                    "version", "provider", "runtime", "application", "instance", "pid", "hwnd",
                    "display", "seq", "epoch", "owner", "recording", "sentMs", "width", "height",
                    "stage", "progress", "ack")} | {"controls": grant["controls"]}]
                self.send_json(data)
                return
            if self.path.endswith("/frame"):
                data = dict(frame)
                data["controls"] = grant["controls"]
                if int(body.get("after", 0)) == int(frame["seq"]):
                    data["jpeg"] = None
                self.send_json(data)
                return
            if self.path.endswith("/control"):
                self.send_json({"error": "controls stay disabled in X11 showcase"}, 403)
                return
        except Exception as error:
            self.send_json({"error": str(error)}, 503)
            return
        self.send_json({"error": "not found"}, 404)


ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
