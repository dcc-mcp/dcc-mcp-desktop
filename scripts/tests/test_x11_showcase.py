"""Unit tests for private X11 showcase bridge and supervisor safety checks."""

import ctypes
import hashlib
import hmac
import importlib.util
import json
import sys
import tempfile
import threading
import types
import unittest
from pathlib import Path
from urllib import error, request


SCRIPTS_DIR = Path(__file__).resolve().parent.parent


def _load_module(name, filename):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS_DIR / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


bridge = _load_module("x11_showcase_bridge", "x11-showcase-bridge.py")


def _sign_frame(secret_hex, frame):
    payload = json.dumps(frame, separators=(",", ":"))
    mac = hmac.new(bytes.fromhex(secret_hex), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return {"payload": payload, "mac": mac}


class X11ShowcaseBridgeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.web_root = self.root / "web"
        self.web_root.mkdir()
        self.grants_dir = self.root / "monitor"
        self.grants_dir.mkdir()
        self.instance = "a" * 32
        self.secret = "b" * 64
        self.scope = {"account": "local", "workspace": "/wt/a", "session": "s-1"}
        self.other_scope = {"account": "local", "workspace": "/wt/b", "session": "s-2"}
        self.now_ms = 1_700_000_000_000
        self.grants_path = self.grants_dir / "grants.json"
        self.instance_dir = self.grants_dir / self.instance
        self.instance_dir.mkdir()
        self._write_grant()
        self._write_frame()
        self.server = bridge.create_server(
            "127.0.0.1",
            0,
            self.web_root,
            self.grants_path,
            self.scope,
            self.instance,
            clock_ms=lambda: self.now_ms,
        )
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.tmp.cleanup()

    def _base_grant(self, **overrides):
        grant = {
            "scope": self.scope,
            "instance": self.instance,
            "secret": self.secret,
            "expiresMs": self.now_ms + 60_000,
            "application": "Blender",
            "runtime": "1.33.0",
            "pid": 1234,
            "hwnd": 5678,
            "display": ":99",
            "controls": False,
        }
        grant.update(overrides)
        return grant

    def _write_grant(self, grants=None, version=1):
        doc = {"version": version, "grants": [self._base_grant()] if grants is None else grants}
        self.grants_path.write_text(json.dumps(doc), encoding="utf-8")

    def _base_frame(self, **overrides):
        frame = {
            "version": 1,
            "provider": "dcc-cua",
            "runtime": "1.33.0",
            "application": "Blender",
            "instance": self.instance,
            "pid": 1234,
            "hwnd": 5678,
            "display": ":99",
            "seq": 5,
            "epoch": 1,
            "owner": "agent",
            "recording": True,
            "sentMs": self.now_ms,
            "width": 320,
            "height": 240,
            "stage": "running",
            "progress": 50,
            "ack": None,
            "jpeg": "/9j/synthetic",
        }
        frame.update(overrides)
        return frame

    def _write_frame(self, **overrides):
        envelope = _sign_frame(self.secret, self._base_frame(**overrides))
        (self.instance_dir / "display.json").write_text(json.dumps(envelope), encoding="utf-8")

    def _request(self, method, path, body=None, headers=None):
        data = None if body is None else (body if isinstance(body, bytes) else json.dumps(body).encode("utf-8"))
        req_headers = dict(headers or {})
        if data is not None and "Content-Type" not in req_headers:
            req_headers["Content-Type"] = "application/json"
        req = request.Request(
            f"http://127.0.0.1:{self.port}{path}",
            data=data,
            headers=req_headers,
            method=method,
        )
        try:
            with request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8"))

    def test_rejects_unauthenticated_get_endpoints(self):
        for route in ("/__dcc_buddy_x11/scopes", "/__dcc_buddy_x11/list"):
            status, _ = self._request("GET", route)
            self.assertEqual(status, 405)

    def test_enforces_scope_and_instance_isolation(self):
        status, rows = self._request("POST", "/__dcc_buddy_x11/list", {"scope": self.other_scope})
        self.assertEqual(status, 200)
        self.assertEqual(rows, [])

        status, body = self._request(
            "POST", "/__dcc_buddy_x11/frame", {"scope": self.other_scope, "instance": self.instance, "after": 0}
        )
        self.assertEqual(status, 503)
        self.assertEqual(body["error"], "unavailable")

        status, body = self._request(
            "POST", "/__dcc_buddy_x11/frame", {"scope": self.scope, "instance": "c" * 32, "after": 0}
        )
        self.assertEqual(status, 503)
        self.assertEqual(body["error"], "unavailable")

    def test_returns_valid_frame_and_omits_jpeg_on_same_seq(self):
        status, frame = self._request(
            "POST", "/__dcc_buddy_x11/frame", {"scope": self.scope, "instance": self.instance, "after": 0}
        )
        self.assertEqual(status, 200)
        self.assertEqual(frame["jpeg"], "/9j/synthetic")
        self.assertFalse(frame["controls"])

        status, same = self._request(
            "POST", "/__dcc_buddy_x11/frame", {"scope": self.scope, "instance": self.instance, "after": 5}
        )
        self.assertEqual(status, 200)
        self.assertIsNone(same["jpeg"])

        status, _ = self._request("POST", "/__dcc_buddy_x11/control", {"scope": self.scope})
        self.assertEqual(status, 403)

    def test_rejects_expired_grant_closed_frame_binding_mismatch_and_future_skew(self):
        # Expired grant
        self._write_grant([self._base_grant(expiresMs=self.now_ms)])
        status, body = self._request(
            "POST", "/__dcc_buddy_x11/frame", {"scope": self.scope, "instance": self.instance, "after": 0}
        )
        self.assertEqual(status, 503)
        self.assertEqual(body["error"], "unavailable")

        # Grant TTL beyond max
        self._write_grant([self._base_grant(expiresMs=self.now_ms + bridge.GRANT_TTL_MS + 1)])
        status, _ = self._request(
            "POST", "/__dcc_buddy_x11/frame", {"scope": self.scope, "instance": self.instance, "after": 0}
        )
        self.assertEqual(status, 503)

        # Restore valid grant
        self._write_grant()

        # Terminal closed frame
        self._write_frame(owner="closed")
        status, _ = self._request(
            "POST", "/__dcc_buddy_x11/frame", {"scope": self.scope, "instance": self.instance, "after": 0}
        )
        self.assertEqual(status, 503)

        # Binding mismatch
        self._write_frame(pid=9999)
        status, _ = self._request(
            "POST", "/__dcc_buddy_x11/frame", {"scope": self.scope, "instance": self.instance, "after": 0}
        )
        self.assertEqual(status, 503)

        # Asymmetric future skew (+1500ms rejected even though abs() < 3500)
        self._write_frame(sentMs=self.now_ms + 1500)
        status, _ = self._request(
            "POST", "/__dcc_buddy_x11/frame", {"scope": self.scope, "instance": self.instance, "after": 0}
        )
        self.assertEqual(status, 503)

        # controls key forbidden inside signed frame
        self._write_frame(controls=True)
        status, _ = self._request(
            "POST", "/__dcc_buddy_x11/frame", {"scope": self.scope, "instance": self.instance, "after": 0}
        )
        self.assertEqual(status, 503)

    def test_rejects_oversized_or_malformed_requests_and_foreign_origin(self):
        status, _ = self._request(
            "POST",
            "/__dcc_buddy_x11/frame",
            b"{" + b" " * (bridge.MAX_BODY_BYTES + 1) + b"}",
        )
        self.assertEqual(status, 413)

        status, _ = self._request("POST", "/__dcc_buddy_x11/frame", b"not-json")
        self.assertEqual(status, 400)

        status, _ = self._request(
            "POST",
            "/__dcc_buddy_x11/list",
            {"scope": self.scope},
            headers={"Origin": "https://evil.example"},
        )
        self.assertEqual(status, 403)


class X11ShowcaseSupervisorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Provide a lightweight PIL stub if Pillow is not installed in the test Python.
        if "PIL" not in sys.modules:
            pil = types.ModuleType("PIL")
            pil.Image = types.SimpleNamespace(frombuffer=lambda *a, **kw: None)
            cls._pil_stub = True
            sys.modules["PIL"] = pil
        else:
            cls._pil_stub = False
        cls.supervisor = _load_module("x11_showcase_supervisor", "x11-showcase-supervisor.py")

    @classmethod
    def tearDownClass(cls):
        if cls._pil_stub:
            sys.modules.pop("PIL", None)

    def test_x_image_reader_declares_64bit_signatures_and_closes_display(self):
        closed = []

        class FakeFunc:
            def __init__(self, handler=None):
                self.argtypes = None
                self.restype = None
                self._handler = handler

            def __call__(self, *args):
                if self._handler:
                    return self._handler(*args)
                return 0

        class FakeLib:
            def __init__(self):
                self.XOpenDisplay = FakeFunc(lambda _name: 0x1_0000_0000)
                self.XCloseDisplay = FakeFunc(lambda display: closed.append(display) or 0)
                self.XGetGeometry = FakeFunc()
                self.XGetImage = FakeFunc()
                self.XDestroyImage = FakeFunc()

        fake_lib = FakeLib()
        with self.supervisor.XImageReader(":99", 123, _lib=fake_lib, _ctypes=ctypes) as reader:
            self.assertIs(fake_lib.XOpenDisplay.restype, ctypes.c_void_p)
            self.assertEqual(fake_lib.XOpenDisplay.argtypes, [ctypes.c_char_p])
            self.assertEqual(fake_lib.XCloseDisplay.argtypes, [ctypes.c_void_p])
            self.assertIs(fake_lib.XGetImage.restype, ctypes.c_void_p)
            self.assertEqual(fake_lib.XGetImage.argtypes[0], ctypes.c_void_p)
            self.assertEqual(fake_lib.XGetImage.argtypes[6], ctypes.c_ulong)
            self.assertEqual(fake_lib.XDestroyImage.argtypes, [ctypes.c_void_p])
            self.assertEqual(reader.display, 0x1_0000_0000)
        self.assertEqual(closed, [0x1_0000_0000])

    def test_write_json_atomic_replaces_without_leftover_temp_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "binding.json"
            self.supervisor.write_json_atomic(target, {"instance": "abc", "challenge": "def"})
            self.assertEqual(json.loads(target.read_text(encoding="utf-8")), {"instance": "abc", "challenge": "def"})
            self.assertEqual([p.name for p in Path(tmp).iterdir()], ["binding.json"])


class X11BlenderShowcaseTests(unittest.TestCase):
    """Regression coverage for animation start retries and handler registration."""

    def _load_blender_script(self, tmp, animation_play):
        class FakeMesh:
            def __init__(self):
                self.vertices = [object()] * 8
                self.edges = [object()] * 12
                self.polygons = [types.SimpleNamespace(vertices=(0, 1, 2))] * 6

        class FakeObject:
            def __init__(self):
                self.name = "DCC_Buddy_Result"
                self.data = FakeMesh()
                self.modifiers = types.SimpleNamespace(new=lambda **kw: types.SimpleNamespace())
                self.rotation_euler = (0.0, 0.0, 0.0)
                self.scale = (1.0, 1.0, 1.0)
                self.location = types.SimpleNamespace(x=0.0)
                self.insert_calls = 0
                self.cleared = 0

            def animation_data_clear(self):
                self.cleared += 1

            def keyframe_insert(self, data_path, frame):
                self.insert_calls += 1

            def select_get(self):
                return False

        class FakeScene:
            def __init__(self):
                self.render = types.SimpleNamespace(fps=0)
                self.frame_start = 0
                self.frame_end = 0
                self.frame_current = 1
                self.objects = [object()]
                self.cube = None

            def frame_set(self, frame):
                self.frame_current = frame

        class FakeCollection(list):
            def remove(self, value, do_unlink=False):
                self[:] = [item for item in self if item is not value]

        scene = FakeScene()
        handlers = types.SimpleNamespace(frame_change_post=[])
        play = types.SimpleNamespace(calls=0)

        def animation_play_fn(*_args, **_kwargs):
            play.calls += 1
            if animation_play:
                animation_play()
            return {"FINISHED"}

        bpy = types.ModuleType("bpy")
        bpy.context = types.SimpleNamespace(
            preferences=types.SimpleNamespace(view=types.SimpleNamespace(show_splash=True)),
            scene=scene,
            object=None,
            view_layer=types.SimpleNamespace(update=lambda: None),
        )
        bpy.app = types.SimpleNamespace(
            handlers=handlers,
            timers=types.SimpleNamespace(register=lambda *_a, **_kw: None),
        )
        bpy.ops = types.SimpleNamespace(
            mesh=types.SimpleNamespace(primitive_cube_add=lambda **_kw: None),
            screen=types.SimpleNamespace(
                animation_play=animation_play_fn,
                animation_cancel=lambda **_kw: None,
            ),
            wm=types.SimpleNamespace(save_as_mainfile=lambda **_kw: None),
        )
        bpy.data = types.SimpleNamespace(
            objects=[],
            remove=lambda *_a, **_kw: None,
        )
        bpy.data.objects = FakeCollection()

        root = Path(tmp)
        (root / "status.json").write_text("{}", encoding="utf-8")
        # The script reads/writes ROOT at import time (publish("ready", 0)), so
        # point ROOT at the temp dir before executing it.
        source = (SCRIPTS_DIR / "x11-blender-showcase.py").read_text(encoding="utf-8")
        source = source.replace('ROOT = Path("/exchange")', f"ROOT = Path({str(root)!r})", 1)
        prev_bpy = sys.modules.get("bpy")
        sys.modules["bpy"] = bpy
        try:
            module = types.ModuleType("x11_blender_showcase")
            exec(compile(source, "x11-blender-showcase.py", "exec"), module.__dict__)
            module.ROOT = root
            cube = FakeObject()
            bpy.context.object = cube
            scene.cube = cube
            module.begin_build()
            return module, scene, handlers, cube, play
        finally:
            if prev_bpy is None:
                sys.modules.pop("bpy", None)
            else:
                sys.modules["bpy"] = prev_bpy

    def test_animation_failure_registers_handler_once_and_keys_once(self):
        def always_fail():
            raise RuntimeError("playback unavailable")

        with tempfile.TemporaryDirectory() as tmp:
            module, scene, handlers, cube, play = self._load_blender_script(tmp, always_fail)
            for _ in range(module.MAX_ANIMATION_ATTEMPTS + 5):
                module.start_animation()

            self.assertEqual(len(handlers.frame_change_post), 1)
            self.assertEqual(handlers.frame_change_post[0], module.publish_animation_frame)
            self.assertEqual(cube.insert_calls, 300)  # 100 frames x 3 paths, inserted once
            self.assertEqual(cube.cleared, 1)
            self.assertEqual(play.calls, module.MAX_ANIMATION_ATTEMPTS)
            self.assertFalse(module.animation_started)
            self.assertEqual(scene.frame_current, 1)
            self.assertFalse((Path(tmp) / "result.json").exists())

    def test_manual_advance_completes_when_playback_fails(self):
        def always_fail():
            raise RuntimeError("playback unavailable")

        with tempfile.TemporaryDirectory() as tmp:
            module, scene, handlers, cube, play = self._load_blender_script(tmp, always_fail)
            for _ in range(module.MAX_ANIMATION_ATTEMPTS):
                module.start_animation()
            for _ in range(scene.frame_end + 1):
                if not module.animation_started:
                    module.advance_manually()

            self.assertEqual(scene.frame_current, scene.frame_end)
            self.assertEqual(len(handlers.frame_change_post), 1)
            self.assertEqual(cube.insert_calls, 300)

    def test_successful_playback_skips_manual_advance_and_retries(self):
        with tempfile.TemporaryDirectory() as tmp:
            module, scene, handlers, cube, play = self._load_blender_script(tmp, None)
            for _ in range(module.MAX_ANIMATION_ATTEMPTS + 5):
                module.start_animation()

            self.assertTrue(module.animation_started)
            self.assertEqual(play.calls, 1)
            self.assertEqual(len(handlers.frame_change_post), 1)
            self.assertEqual(cube.insert_calls, 300)

    def test_final_frame_callback_latches_completion_and_build_resets_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            module, scene, handlers, cube, play = self._load_blender_script(tmp, None)
            self.assertFalse(module.animation_complete)

            # The frame-change callback latches the final frame so tick() cannot
            # miss the ~40ms window during looped playback.
            scene.frame_set(scene.frame_end)
            module.publish_animation_frame(scene)
            self.assertTrue(module.animation_complete)

            # A fresh build resets the latch for the next showcase run.
            module.begin_build()
            self.assertFalse(module.animation_complete)

    def test_manual_advance_latches_completion_when_playback_fails(self):
        def always_fail():
            raise RuntimeError("playback unavailable")

        with tempfile.TemporaryDirectory() as tmp:
            module, scene, handlers, cube, play = self._load_blender_script(tmp, always_fail)
            for _ in range(module.MAX_ANIMATION_ATTEMPTS):
                module.start_animation()
            for _ in range(scene.frame_end + 1):
                if not module.animation_started:
                    module.advance_manually()

            self.assertEqual(scene.frame_current, scene.frame_end)
            self.assertTrue(module.animation_complete)

    def test_tick_starts_animation_and_saves_result_without_unbound_local(self):
        """tick() reads and reassigns animation_started; it must be declared global.

        A missing global declaration made every post-build tick() raise
        UnboundLocalError at the `if not animation_started` read, so playback
        never started and result.json was never written. None of the existing
        tests called tick(), so the crash went undetected.
        """
        with tempfile.TemporaryDirectory() as tmp:
            module, scene, handlers, cube, play = self._load_blender_script(tmp, None)

            # First tick starts playback (exercises the `if not animation_started`
            # read that used to raise UnboundLocalError).
            self.assertEqual(module.tick(), 0.05)
            self.assertTrue(module.animation_started)
            self.assertEqual(play.calls, 1)
            self.assertFalse((Path(tmp) / "result.json").exists())

            # Latch completion on the final frame, then tick() stops playback,
            # reassigns animation_started and writes the result.
            scene.frame_set(scene.frame_end)
            module.publish_animation_frame(scene)
            self.assertEqual(module.tick(), 0.05)
            self.assertFalse(module.animation_started)
            result = json.loads((Path(tmp) / "result.json").read_text(encoding="utf-8"))
            self.assertEqual(result["name"], "DCC_Buddy_Result")
            self.assertEqual(result["modifier"], "Result bevel")


if __name__ == "__main__":
    unittest.main()
