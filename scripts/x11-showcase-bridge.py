"""Loopback HTTP bridge for the isolated private X11 showcase client.

Enforces the private display v1 contract (scope, instance, grant expiry,
signed envelope binding, terminal closed state, asymmetric freshness window,
and bounded POST bodies) without exposing unauthenticated GET endpoints.
"""

import hashlib
import hmac
import json
import os
import re
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


MAX_BODY_BYTES = 64 * 1024
MAX_FILE_BYTES = 1024 * 1024
MAX_GRANTS = 16
GRANT_TTL_MS = 3_600_000
FRAME_TTL_MS = 3_500
CLOCK_SKEW_MS = 1_000
ALLOWED_OWNERS = ("agent", "paused", "human")
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
HEX32_RE = re.compile(r"^[a-f0-9]{32}$")
HEX64_RE = re.compile(r"^[a-f0-9]{64}$")
INFO_FIELDS = (
    "version",
    "provider",
    "runtime",
    "application",
    "instance",
    "pid",
    "hwnd",
    "display",
    "seq",
    "epoch",
    "owner",
    "recording",
    "sentMs",
    "width",
    "height",
    "stage",
    "progress",
    "ack",
)
PREFIX = "/__dcc_buddy_x11/"
ALLOWED_ROUTES = {
    f"{PREFIX}scopes",
    f"{PREFIX}list",
    f"{PREFIX}frame",
    f"{PREFIX}control",
}


def _is_int(value):
    return isinstance(value, int) and not isinstance(value, bool)


def _is_exact_scope(value, expected):
    if not isinstance(value, dict) or set(value.keys()) != {"account", "workspace", "session"}:
        return False
    if not all(isinstance(v, str) and v.strip() != "" for v in value.values()):
        return False
    return value == expected


def _read_bounded_json(path):
    if path.is_symlink():
        raise RuntimeError("symlink rejected")
    if path.stat().st_size > MAX_FILE_BYTES:
        raise RuntimeError("file exceeds size limit")
    return json.loads(path.read_bytes().decode("utf-8"))


def _is_loopback_origin(origin):
    if not origin:
        return True
    parsed = urlsplit(origin)
    return parsed.scheme == "http" and parsed.hostname in LOOPBACK_HOSTS


def read_grant(grants_path, expected_scope, instance, now_ms=None):
    if not HEX32_RE.fullmatch(instance):
        raise RuntimeError("invalid instance")
    if not _is_exact_scope(expected_scope, expected_scope):
        raise RuntimeError("invalid expected scope")
    now = int(time.time() * 1000) if now_ms is None else int(now_ms)
    document = _read_bounded_json(grants_path)
    if not isinstance(document, dict) or document.get("version") != 1:
        raise RuntimeError("invalid grant version")
    grants = document.get("grants")
    if not isinstance(grants, list) or len(grants) > MAX_GRANTS:
        raise RuntimeError("invalid grant list")
    matches = [g for g in grants if isinstance(g, dict) and g.get("instance") == instance]
    if len(matches) != 1:
        raise RuntimeError("matching private display grant is missing or ambiguous")
    grant = matches[0]
    if not _is_exact_scope(grant.get("scope"), expected_scope):
        raise RuntimeError("grant scope mismatch")
    secret = grant.get("secret")
    if not isinstance(secret, str) or not HEX64_RE.fullmatch(secret):
        raise RuntimeError("invalid grant secret")
    expires_ms = grant.get("expiresMs")
    if not _is_int(expires_ms) or expires_ms <= now or expires_ms > now + GRANT_TTL_MS:
        raise RuntimeError("private display grant expired or invalid")
    if not isinstance(grant.get("controls"), bool):
        raise RuntimeError("invalid grant controls")
    if not _is_int(grant.get("pid")) or grant["pid"] <= 0:
        raise RuntimeError("invalid grant pid")
    if not _is_int(grant.get("hwnd")) or grant["hwnd"] <= 0:
        raise RuntimeError("invalid grant hwnd")
    for field in ("application", "runtime", "display"):
        val = grant.get(field)
        if not isinstance(val, str) or not val.strip():
            raise RuntimeError(f"invalid grant {field}")
    return grant


def read_frame(grants_path, expected_scope, instance, now_ms=None):
    now = int(time.time() * 1000) if now_ms is None else int(now_ms)
    grant = read_grant(grants_path, expected_scope, instance, now_ms=now)
    path = grants_path.parent / instance / "display.json"
    envelope = _read_bounded_json(path)
    if not isinstance(envelope, dict):
        raise RuntimeError("invalid display envelope")
    payload_text = envelope.get("payload")
    mac = envelope.get("mac")
    if not isinstance(payload_text, str) or not isinstance(mac, str) or not HEX64_RE.fullmatch(mac):
        raise RuntimeError("invalid display signature fields")
    expected_mac = hmac.new(
        bytes.fromhex(grant["secret"]), payload_text.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    if not hmac.compare_digest(expected_mac, mac):
        raise RuntimeError("private display signature mismatch")
    frame = json.loads(payload_text)
    if not isinstance(frame, dict):
        raise RuntimeError("invalid display payload")
    if "controls" in frame:
        raise RuntimeError("controls must not appear in signed frame")
    if frame.get("version") != 1 or frame.get("provider") != "dcc-cua":
        raise RuntimeError("invalid display protocol header")
    if frame.get("owner") not in ALLOWED_OWNERS:
        raise RuntimeError("private display is closed or invalid owner")
    if "scope" in frame and not _is_exact_scope(frame["scope"], expected_scope):
        raise RuntimeError("private display scope mismatch")
    if (
        frame.get("instance") != instance
        or frame.get("application") != grant["application"]
        or frame.get("runtime") != grant["runtime"]
        or not _is_int(frame.get("pid"))
        or frame["pid"] != grant["pid"]
        or not _is_int(frame.get("hwnd"))
        or frame["hwnd"] != grant["hwnd"]
        or frame.get("display") != grant["display"]
    ):
        raise RuntimeError("private display identity mismatch")
    if not _is_int(frame.get("seq")) or frame["seq"] <= 0:
        raise RuntimeError("invalid display sequence")
    if not _is_int(frame.get("epoch")) or frame["epoch"] <= 0:
        raise RuntimeError("invalid display epoch")
    sent_ms = frame.get("sentMs")
    if not _is_int(sent_ms) or sent_ms < now - FRAME_TTL_MS or sent_ms > now + CLOCK_SKEW_MS:
        raise RuntimeError("private display frame expired")
    return frame, grant


def make_handler(root, grants_path, expected_scope, instance, clock_ms=None):
    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(root), **kwargs)

        def log_message(self, *_args):
            return

        def _now_ms(self):
            return int(time.time() * 1000) if clock_ms is None else int(clock_ms())

        def send_json(self, data, status=200):
            raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _read_json_body(self):
            raw_length = self.headers.get("Content-Length")
            if raw_length is None:
                return None, ({"error": "content-length required"}, 400)
            try:
                length = int(raw_length)
            except ValueError:
                return None, ({"error": "invalid content-length"}, 400)
            if length < 0:
                return None, ({"error": "invalid content-length"}, 400)
            if length > MAX_BODY_BYTES:
                return None, ({"error": "request body too large"}, 413)
            raw = self.rfile.read(length) if length > 0 else b"{}"
            if len(raw) != length and length > 0:
                return None, ({"error": "incomplete request body"}, 400)
            try:
                body = json.loads(raw or b"{}")
            except (UnicodeDecodeError, json.JSONDecodeError):
                return None, ({"error": "invalid json"}, 400)
            if not isinstance(body, dict):
                return None, ({"error": "json object required"}, 400)
            return body, None

        def do_GET(self):
            route = urlsplit(self.path).path
            if route.startswith(PREFIX):
                self.send_json({"error": "method not allowed"}, 405)
                return
            super().do_GET()

        def do_POST(self):
            if not _is_loopback_origin(self.headers.get("Origin", "")):
                self.send_json({"error": "forbidden"}, 403)
                return
            route = urlsplit(self.path).path
            if route not in ALLOWED_ROUTES:
                self.send_json({"error": "not found"}, 404)
                return
            body, err = self._read_json_body()
            if err is not None:
                self.send_json(err[0], err[1])
                return
            if route == f"{PREFIX}control":
                self.send_json({"error": "controls stay disabled in X11 showcase"}, 403)
                return
            now = self._now_ms()
            if route == f"{PREFIX}list":
                if not _is_exact_scope(body.get("scope"), expected_scope):
                    self.send_json([])
                    return
                try:
                    frame, grant = read_frame(grants_path, expected_scope, instance, now_ms=now)
                except Exception:
                    self.send_json([])
                    return
                info = {k: frame[k] for k in INFO_FIELDS} | {"controls": grant["controls"]}
                self.send_json([info])
                return
            if route == f"{PREFIX}frame":
                if not _is_exact_scope(body.get("scope"), expected_scope) or body.get("instance") != instance:
                    self.send_json({"error": "unavailable"}, 503)
                    return
                after = body.get("after", 0)
                if not _is_int(after) or after < 0:
                    self.send_json({"error": "invalid after"}, 400)
                    return
                try:
                    frame, grant = read_frame(grants_path, expected_scope, instance, now_ms=now)
                except Exception:
                    self.send_json({"error": "unavailable"}, 503)
                    return
                data = dict(frame)
                data["controls"] = grant["controls"]
                if after == frame["seq"]:
                    data["jpeg"] = None
                self.send_json(data)
                return
            # /scopes
            try:
                read_frame(grants_path, expected_scope, instance, now_ms=now)
            except Exception:
                self.send_json([])
                return
            self.send_json([expected_scope])

    return Handler


def create_server(host, port, root, grants_path, expected_scope, instance, clock_ms=None):
    handler = make_handler(root, grants_path, expected_scope, instance, clock_ms=clock_ms)
    return ThreadingHTTPServer((host, port), handler)


def main():
    root = Path(os.environ["DCC_BUDDY_X11_WEB_ROOT"]).resolve()
    grants = Path(os.environ["DCC_BUDDY_X11_GRANTS"]).resolve()
    expected_scope = json.loads(os.environ["DCC_BUDDY_X11_SCOPE"])
    instance = os.environ["DCC_BUDDY_X11_INSTANCE"]
    port = int(os.environ.get("DCC_BUDDY_X11_PORT", "8765"))
    create_server("127.0.0.1", port, root, grants, expected_scope, instance).serve_forever()


if __name__ == "__main__":
    main()
