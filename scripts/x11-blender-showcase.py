import bpy
import json
import os
import time
from pathlib import Path


ROOT = Path("/exchange")

try:
    bpy.context.preferences.view.show_splash = False
except Exception:
    pass


def publish(stage, progress=0, detail=None):
    instance_file = ROOT / "instance.json"
    instance = (json.loads(instance_file.read_text())["instance"]
                if instance_file.exists() else "pending")
    payload = {
        "instance": instance,
        "stage": stage,
        "progress": progress,
        "detail": detail or "",
    }
    (ROOT / "status.json").write_text(json.dumps(payload, ensure_ascii=False))


publish("ready", 0)

started_at = None
cube = None
animation_started = False
animation_built = False
animation_attempts = 0
last_published_frame = -1
animation_complete = False
MAX_ANIMATION_ATTEMPTS = 3


def publish_animation_frame(scene):
    global last_published_frame, animation_complete
    frame = int(scene.frame_current)
    if frame == last_published_frame or (ROOT / "result.json").exists():
        return
    last_published_frame = frame
    # Latch completion from the frame-change callback. Native playback loops by
    # default and tick() samples every 50ms, so polling frame_current alone can
    # miss the ~40ms final-frame window and wait a whole extra loop (~4s).
    if frame >= int(scene.frame_end):
        animation_complete = True
    publish("building", min(99, 10 + int(frame * 1.1)), f"Blender frame {frame:02d}")


def build_animation():
    """Insert keyframes exactly once; retrying playback must not rebuild them."""
    global animation_built
    if animation_built:
        return
    scene = bpy.context.scene
    scene.render.fps = 25
    scene.frame_start = 1
    scene.frame_end = 100
    cube.animation_data_clear()
    for frame in range(1, 101):
        phase = (frame - 1) / 99
        cube.rotation_euler = (phase * 0.55, phase * 0.35, phase * 6.2)
        scale = 1.0 + phase * 0.35
        cube.scale = (scale, scale, scale)
        cube.location.x = (phase - 0.5) * 1.4
        cube.keyframe_insert(data_path="rotation_euler", frame=frame)
        cube.keyframe_insert(data_path="scale", frame=frame)
        cube.keyframe_insert(data_path="location", frame=frame)
    scene.frame_set(1)
    animation_built = True


def register_frame_handler():
    """Register the publish callback at most once, even across retries."""
    handlers = bpy.app.handlers.frame_change_post
    if publish_animation_frame not in handlers:
        handlers.append(publish_animation_frame)


def start_animation():
    """Build the scene once, then try playback a bounded number of times."""
    global animation_started, animation_attempts
    build_animation()
    register_frame_handler()
    if animation_started or animation_attempts >= MAX_ANIMATION_ATTEMPTS:
        return
    animation_attempts += 1
    try:
        bpy.ops.screen.animation_play()
        animation_started = True
        print("x11_showcase_animation_started", flush=True)
    except Exception as error:
        print(f"x11_showcase_animation_start_failed {error}", flush=True)


def advance_manually():
    """Step one frame when playback is unavailable so the showcase still finishes."""
    scene = bpy.context.scene
    frame = int(scene.frame_current)
    if frame < scene.frame_end:
        scene.frame_set(frame + 1)
        publish_animation_frame(scene)


def begin_build():
    global started_at, cube, animation_started, animation_built, animation_attempts, last_published_frame, animation_complete
    publish("building", 10, "Creating an isolated cube")
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    bpy.ops.mesh.primitive_cube_add(size=3.2, location=(0, 0, 0))
    cube = bpy.context.object
    cube.name = "DCC_Buddy_Result"
    cube.data.name = "DCC_Buddy_Result"
    bevel = cube.modifiers.new(name="Result bevel", type="BEVEL")
    bevel.width = 0.12
    bevel.segments = 3
    started_at = time.monotonic()
    animation_started = False
    animation_built = False
    animation_attempts = 0
    last_published_frame = -1
    animation_complete = False


def tick():
    # animation_started is read below and reassigned on completion; without the
    # global declaration that assignment makes it a local, so the read raises
    # UnboundLocalError on every build.
    global started_at, cube, animation_started, animation_complete
    trigger = ROOT / "trigger"
    if trigger.exists() and started_at is None:
        begin_build()

    if cube is not None and not (ROOT / "result.json").exists():
        scene = bpy.context.scene
        if not animation_started:
            start_animation()
            # Playback exhausted its bounded retries: step frames ourselves so
            # the showcase still reaches the final frame and saves the result.
            if not animation_started:
                advance_manually()
        # The frame-change callback latches completion so tick() cannot miss the
        # short final-frame window during looped native playback. Stop playback
        # and pin the final frame before saving, otherwise a wrapped loop could
        # overwrite it with a frame from the next pass.
        if animation_complete or scene.frame_current >= scene.frame_end:
            if animation_started:
                try:
                    bpy.ops.screen.animation_cancel(restore_frame=False)
                except Exception:
                    pass
                animation_started = False
            scene.frame_set(scene.frame_end)
            animation_complete = True
            bpy.context.view_layer.update()
            bpy.ops.wm.save_as_mainfile(filepath=str(ROOT / "result.blend"))
            result = {
                "name": cube.name,
                "vertices": len(cube.data.vertices),
                "edges": len(cube.data.edges),
                "faces": len(cube.data.polygons),
                "triangles": sum(len(p.vertices) - 2 for p in cube.data.polygons),
                "objects": len(bpy.context.scene.objects),
                "selected": cube.select_get(),
                "modifier": "Result bevel",
            }
            (ROOT / "result.json").write_text(json.dumps(result, ensure_ascii=False))
            publish("verified", 100, "Isolated cube verified")
    return 0.05


bpy.app.timers.register(tick, first_interval=0.25)
