"""Container-only supervisor for the private X11 showcase capture.

Requires the showcase container environment with mounted paths (/exchange,
/monitor, /app, /showcase-scripts, /input/blender.tar.xz) and external runtime
modules `cua_private_display` and `private_display_channel` on PYTHONPATH=/app.
"""

import ctypes
import hashlib
import json
import os
import subprocess
import tempfile
import time
import uuid
from contextlib import ExitStack
from pathlib import Path

from PIL import Image


ROOT = Path("/exchange")
MONITOR = Path("/monitor")
APP = Path("/app")


def write_json_atomic(path, payload):
    """Write JSON atomically via a same-directory temporary file and os.replace."""
    target = Path(path)
    data = json.dumps(payload, indent=2).encode("utf-8")
    fd, tmp_name = tempfile.mkstemp(dir=target.parent, prefix=f".{target.name}.")
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, target)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _configure_x11_signatures(lib, c):
    """Declare complete 64-bit-safe ctypes signatures before calling libX11."""
    lib.XOpenDisplay.argtypes = [c.c_char_p]
    lib.XOpenDisplay.restype = c.c_void_p
    lib.XCloseDisplay.argtypes = [c.c_void_p]
    lib.XCloseDisplay.restype = c.c_int
    lib.XGetGeometry.argtypes = [
        c.c_void_p,
        c.c_ulong,
        c.POINTER(c.c_ulong),
        c.POINTER(c.c_int),
        c.POINTER(c.c_int),
        c.POINTER(c.c_uint),
        c.POINTER(c.c_uint),
        c.POINTER(c.c_uint),
        c.POINTER(c.c_uint),
    ]
    lib.XGetGeometry.restype = c.c_int
    lib.XGetImage.argtypes = [
        c.c_void_p,
        c.c_ulong,
        c.c_int,
        c.c_int,
        c.c_uint,
        c.c_uint,
        c.c_ulong,
        c.c_int,
    ]
    lib.XGetImage.restype = c.c_void_p
    lib.XDestroyImage.argtypes = [c.c_void_p]
    lib.XDestroyImage.restype = c.c_int


class XImageReader:
    """Read one exact X11 window image using XGetImage from libX11."""

    def __init__(self, display, window, _lib=None, _ctypes=None):
        c = ctypes if _ctypes is None else _ctypes
        self.ctypes = c
        self.lib = c.cdll.LoadLibrary("libX11.so.6") if _lib is None else _lib
        _configure_x11_signatures(self.lib, c)
        self.display = self.lib.XOpenDisplay(display.encode())
        if not self.display:
            raise RuntimeError("XOpenDisplay failed")
        self.window = window

    def close(self):
        if self.display:
            display = self.display
            self.display = None
            self.lib.XCloseDisplay(display)

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        self.close()

    def read(self):
        c = self.ctypes
        root = c.c_ulong()
        x = c.c_int()
        y = c.c_int()
        width = c.c_uint()
        height = c.c_uint()
        border = c.c_uint()
        depth = c.c_uint()
        if not self.lib.XGetGeometry(
            self.display,
            self.window,
            c.byref(root),
            c.byref(x),
            c.byref(y),
            c.byref(width),
            c.byref(height),
            c.byref(border),
            c.byref(depth),
        ):
            raise RuntimeError("XGetGeometry failed")
        image_ptr = self.lib.XGetImage(
            self.display,
            self.window,
            0,
            0,
            width.value,
            height.value,
            0xFFFFFFFF,
            2,
        )
        if not image_ptr:
            raise RuntimeError("XGetImage failed")

        class XImage(c.Structure):
            _fields_ = [
                ("width", c.c_int),
                ("height", c.c_int),
                ("xoffset", c.c_int),
                ("format", c.c_int),
                ("data", c.c_void_p),
                ("byte_order", c.c_int),
                ("bitmap_unit", c.c_int),
                ("bitmap_bit_order", c.c_int),
                ("bitmap_pad", c.c_int),
                ("depth", c.c_int),
                ("bytes_per_line", c.c_int),
                ("bits_per_pixel", c.c_int),
                ("red_mask", c.c_ulong),
                ("green_mask", c.c_ulong),
                ("blue_mask", c.c_ulong),
                ("obdata", c.c_void_p),
            ]

        try:
            xi = XImage.from_address(image_ptr)
            if xi.bits_per_pixel != 32 or xi.bytes_per_line <= 0:
                raise RuntimeError(f"unsupported XImage format {xi.bits_per_pixel}")
            raw = c.string_at(xi.data, xi.bytes_per_line * xi.height)
            # Xvfb's 32-bit ZPixmap is B,G,R,X on the tested x86_64 display.
            image = Image.frombuffer(
                "RGB", (xi.width, xi.height), raw, "raw", "BGRX", xi.bytes_per_line, 1
            )
            image.load()
            return image.copy()
        finally:
            self.lib.XDestroyImage(image_ptr)


def find_window(pid, env):
    raw = subprocess.check_output(
        ["dccmcp", "--no-auto-gateway", "--no-update-maintenance", "cua", "--", "list", "--on-screen"],
        text=True,
        env=env,
    )
    rows = json.loads(raw)
    write_json_atomic(ROOT / "window-list.json", rows)
    matches = [row for row in rows if "Blender" in str(row.get("title", ""))]
    if not matches:
        raise RuntimeError("Blender X11 window was not discovered")
    matches.sort(
        key=lambda row: int(row.get("bounds", {}).get("width", 0))
        * int(row.get("bounds", {}).get("height", 0)),
        reverse=True,
    )
    return matches[0]


def find_title_window(title, env, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        raw = subprocess.check_output(
            ["dccmcp", "--no-auto-gateway", "--no-update-maintenance", "cua", "--", "list", "--on-screen"],
            text=True,
            env=env,
        )
        rows = json.loads(raw)
        matches = [row for row in rows if row.get("title") == title]
        if len(matches) == 1:
            return matches[0]
        time.sleep(0.1)
    raise RuntimeError(f"X11 window was not discovered: {title}")


def place_window(window_id, x, y, width, height, env):
    subprocess.run(
        ["wmctrl", "-i", "-r", str(window_id), "-e", f"0,{x},{y},{width},{height}"],
        env=env,
        check=True,
    )


def read_status():
    try:
        return json.loads((ROOT / "status.json").read_text()) if (ROOT / "status.json").exists() else {}
    except (OSError, json.JSONDecodeError):
        return {}


def main():
    from cua_private_display import start_server, owned_process
    from private_display_channel import PrivateDisplayChannel

    with ExitStack() as stack:
        home = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="x11-main-")))
        env, server = start_server(stack, home)
        env.update(
            XDG_RUNTIME_DIR=str(home),
            GDK_BACKEND="x11",
            QT_QPA_PLATFORM="xcb",
            LIBGL_ALWAYS_SOFTWARE="1",
            MESA_LOADER_DRIVER_OVERRIDE="llvmpipe",
            GALLIUM_DRIVER="llvmpipe",
        )
        env.pop("WAYLAND_DISPLAY", None)
        os.environ.update(env)
        manager = owned_process(stack, ["openbox", "--sm-disable"], env, home / "openbox.log")
        blender = Path("/tmp/blender-5.1.1-linux-x64/blender")
        app = owned_process(
            stack,
            [
                str(blender),
                "--offline-mode",
                "--factory-startup",
                "--disable-autoexec",
                "-noaudio",
                "--gpu-backend",
                "opengl",
                "--gpu-vsync",
                "off",
                "-t",
                "4",
                "--window-geometry",
                "0",
                "0",
                "640",
                "1000",
                "--python",
                "/showcase-scripts/x11-blender-showcase.py",
            ],
            env,
            ROOT / "blender.log",
        )
        time.sleep(1.5)
        window = find_window(app.pid, env)
        instance = {
            "instance": uuid.uuid4().hex,
            "pid": window["pid"],
            "version": "5.1.1",
            "start": time.time(),
        }
        write_json_atomic(ROOT / "instance.json", instance)
        binding = {
            "provider": "dcc-cua",
            "runtime": "1.33.0",
            "pid": window["pid"],
            "hwnd": window["window_id"],
            "display": env["DISPLAY"],
            "instance": instance["instance"],
            "blender_pid": app.pid,
            "challenge": os.urandom(16).hex(),
        }
        write_json_atomic(ROOT / "binding.json", binding)
        while not (ROOT / "continue").exists():
            if app.poll() is not None:
                raise RuntimeError("Blender exited before the X11 binding was acknowledged")
            time.sleep(0.1)

        grant_file = MONITOR / "grants.json"
        while not grant_file.exists():
            time.sleep(0.1)
        grant = json.loads(grant_file.read_text())["grants"][0]
        web_env = dict(os.environ)
        web_env.update(
            DISPLAY=env["DISPLAY"],
            XAUTHORITY=env["XAUTHORITY"],
            DCC_BUDDY_X11_WEB_ROOT="/app/web",
            DCC_BUDDY_X11_GRANTS="/monitor/grants.json",
            DCC_BUDDY_X11_SCOPE=json.dumps(grant["scope"], separators=(",", ":")),
            DCC_BUDDY_X11_INSTANCE=grant["instance"],
            DCC_BUDDY_X11_URL="http://127.0.0.1:8765/?dcc_buddy_x11=1",
            HOME="/tmp/dcc-home",
            USER="ubuntu",
        )
        bridge = owned_process(
            stack, ["python3", "/showcase-scripts/x11-showcase-bridge.py"], web_env, ROOT / "bridge.log"
        )
        client = owned_process(
            stack, ["python3", "/showcase-scripts/x11-showcase-client.py"], web_env, ROOT / "client.log"
        )
        time.sleep(2)
        # Keep the source and client side by side. An occluded OpenGL window
        # can reduce its own redraw rate even when XGetImage is sampled at 20Hz.
        client_window = find_title_window("DCC Buddy", env)
        place_window(int(binding["hwnd"]), 0, 0, 640, 1000, env)
        place_window(int(client_window["window_id"]), 640, 0, 960, 1100, env)
        subprocess.run(["wmctrl", "-i", "-a", str(client_window["window_id"])], env=env, check=False)
        capture = owned_process(
            stack,
            ["python3", "/showcase-scripts/x11-showcase-capture.py", "/exchange", "60000"],
            web_env,
            ROOT / "capture.log",
        )
        channel = PrivateDisplayChannel(MONITOR, binding, grant)
        metrics = (ROOT / "x11-frame-metrics.jsonl").open("w", encoding="utf-8")
        next_frame_due = channel.clock()
        with XImageReader(env["DISPLAY"], int(binding["hwnd"])) as reader:
            try:
                while app.poll() is None and channel.active():
                    if not channel.ready():
                        time.sleep(0.001)
                        continue
                    started = time.perf_counter_ns()
                    image = reader.read()
                    image_bytes = image.tobytes()
                    image_hash = hashlib.sha256(image_bytes).hexdigest()
                    stage_data = read_status()
                    channel.frame(
                        {"backend": "x11-get-image-exact", "rgb_sha256": image_hash},
                        image,
                        stage=stage_data.get("stage", "running"),
                        progress=int(stage_data.get("progress", 0)),
                        recording=True,
                    )
                    metrics.write(json.dumps({
                        "seq": channel.seq,
                        "sentMs": channel.clock(),
                        "rgb_sha256": image_hash,
                        "changed": image_hash != getattr(channel, "last_metric_hash", None),
                        "captureAndPublishMs": (time.perf_counter_ns() - started) / 1_000_000,
                        "stage": stage_data.get("stage", "running"),
                    }, separators=(",", ":")) + "\n")
                    metrics.flush()
                    channel.last_metric_hash = image_hash
                    # Schedule against an absolute deadline. Setting the next
                    # frame to now + 35ms after a 33ms encode adds the encode
                    # time to the period and caps the stream below the target rate.
                    next_frame_due += 35
                    now = channel.clock()
                    if next_frame_due < now:
                        next_frame_due = now
                    channel.next_frame = next_frame_due
            finally:
                metrics.close()
        channel.close()


if __name__ == "__main__":
    main()
