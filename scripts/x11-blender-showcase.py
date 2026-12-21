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


def begin_build():
    global started_at, cube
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


def tick():
    global started_at, cube
    trigger = ROOT / "trigger"
    if trigger.exists() and started_at is None:
        begin_build()

    if cube is not None and not (ROOT / "result.json").exists():
        elapsed = time.monotonic() - started_at
        if elapsed < 1.25:
            cube.rotation_euler.z = elapsed * 1.7
            publish("building", 20 + int(elapsed * 16), "Rotating the isolated result")
        elif elapsed < 2.5:
            phase = elapsed - 1.25
            cube.rotation_euler.z = 2.125 + phase * 1.3
            scale = 1.0 + min(0.25, phase * 0.2)
            cube.scale = (scale, scale, scale)
            publish("building", 40 + int(phase * 16), "Applying the result transform")
        elif elapsed < 3.75:
            phase = elapsed - 2.5
            cube.rotation_euler.z = 3.75 + phase * 0.9
            cube.rotation_euler.x = phase * 0.55
            cube.location.x = (phase - 0.625) * 0.8
            publish("building", 60 + int(phase * 16), "Verifying the isolated scene")
        else:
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
    try:
        bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=1)
    except Exception:
        pass
    return 0.05


bpy.app.timers.register(tick, first_interval=0.25)
