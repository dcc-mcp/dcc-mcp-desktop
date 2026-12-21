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
last_published_frame = -1


def publish_animation_frame(scene):
    global last_published_frame
    frame = int(scene.frame_current)
    if frame == last_published_frame or (ROOT / "result.json").exists():
        return
    last_published_frame = frame
    publish("building", min(99, 10 + int(frame * 1.1)), f"Blender frame {frame:02d}")


def start_animation():
    global animation_started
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
    bpy.app.handlers.frame_change_post.append(publish_animation_frame)
    try:
        bpy.ops.screen.animation_play()
        animation_started = True
        print("x11_showcase_animation_started", flush=True)
    except Exception as error:
        print(f"x11_showcase_animation_start_failed {error}", flush=True)


def begin_build():
    global started_at, cube, animation_started, last_published_frame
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
    last_published_frame = -1


def tick():
    global started_at, cube
    trigger = ROOT / "trigger"
    if trigger.exists() and started_at is None:
        begin_build()

    if cube is not None and not (ROOT / "result.json").exists():
        if not animation_started:
            start_animation()
        if bpy.context.scene.frame_current >= bpy.context.scene.frame_end:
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
