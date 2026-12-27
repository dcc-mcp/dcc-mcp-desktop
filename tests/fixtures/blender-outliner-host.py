"""One disposable Blender process. Only the parent pipe can submit fixture operations."""

import json
import os
import runpy
import sys
from pathlib import Path
from uuid import uuid4

import bpy


def skills():
    import dcc_mcp_blender

    root = Path(dcc_mcp_blender.__file__).parent / "skills"
    return {
        name: runpy.run_path(str(root / group / "scripts" / (name + ".py")))["main"]
        for group, name in (("blender-scene", "list_objects"), ("blender-objects", "set_selection"))
    }


def prepare():
    if not bpy.app.background or bpy.data.filepath or not bpy.app.factory_startup:
        raise RuntimeError("Expected a fresh background factory scene")
    if bpy.context.preferences.filepaths.use_scripts_auto_execute:
        raise RuntimeError("Auto-execution must be disabled")
    cube = bpy.data.objects["Cube"]
    cube["fixture_id"] = uuid4().hex
    cube.select_set(False)
    bpy.context.view_layer.objects.active = None
    return cube


def state(cube):
    layer = bpy.context.view_layer
    active = layer.objects.active
    return {
        "pid": os.getpid(),
        "scene": bpy.context.scene.session_uid,
        "name": cube.name,
        "marker": cube["fixture_id"],
        "selected": sorted(
            obj.get("fixture_id", obj.name) for obj in layer.objects if obj.select_get()
        ),
        "active": active["fixture_id"] if active else None,
    }


def respond(value):
    print("OUTLINER " + json.dumps(value, ensure_ascii=True), flush=True)


def main():
    sys.dont_write_bytecode = True
    sys.path[:0] = os.environ["DCC_TEST_BLENDER_PYTHON"].split(os.pathsep)
    cube = prepare()
    tools = skills()
    respond(state(cube))
    for line in sys.stdin:
        request = json.loads(line)
        method = request["method"]
        if method == "state":
            respond(state(cube))
        elif method == "clear":
            cube.select_set(False)
            bpy.context.view_layer.objects.active = None
            respond(state(cube))
        elif method == "switchScene":
            scene = bpy.data.scenes.new("Second")
            scene.collection.objects.link(cube)
            bpy.context.window.scene = scene
            respond(state(cube))
        elif method == "tools/call":
            params = request["params"]
            result = tools[params["name"]](**params["arguments"])
            respond({"result": {"structuredContent": result}})
        else:
            raise ValueError("Unexpected fixture operation")


if __name__ == "__main__":
    main()
