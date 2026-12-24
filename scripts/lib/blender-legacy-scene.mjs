import { blenderReference } from './blender-outliner.mjs';

// Only for hosts already exposing the legacy Python route. Never promote a
// refused typed request to script execution.
function scriptOutput(reply) {
  if (!reply?.result || reply.error || reply.result.isError) throw new Error('Blender operation failed');
  let data = reply.result.structuredContent ?? JSON.parse(reply.result.content?.[0]?.text ?? 'null');
  if (data?.status === 'completed') data = data.result;
  if (data?.success === false || data?.isError || data?.error) throw new Error('Blender operation failed');
  const stdout = data?.context?.stdout ?? data?.stdout;
  return typeof stdout === 'string' ? JSON.parse(stdout) : data;
}

export function blenderScriptRows(reply, instanceId) {
  const rows = scriptOutput(reply);
  if (!Array.isArray(rows) || rows.length > 80) throw new Error('Invalid Blender scene list');
  for (const row of rows) {
    const url = new URL(row.uri);
    const ref = blenderReference(url.searchParams);
    if (url.protocol !== 'dcc:' || url.host !== 'blender' || url.username || url.password
        || !url.pathname.startsWith('/select/') || !ref.scope || ref.instanceId !== instanceId
        || typeof row.name !== 'string' || !row.name || row.name !== row.path
        || decodeURIComponent(url.pathname.slice('/select/'.length)) !== row.name
        || typeof row.selected !== 'boolean' || typeof row.type !== 'string') {
      throw new Error('Blender scene row does not match the requested instance');
    }
  }
  return rows;
}

export function blenderScriptSelection(reply, target) {
  const data = scriptOutput(reply);
  if (data?.dcc === 'blender' && Array.isArray(data.selected)) {
    if (data.ok === false && data.staleScene === true && data.selected.length === 0) return data;
    if (data.ok === true && data.selected.length === 1 && data.selected[0] === target) return data;
  }
  throw new Error('Blender did not confirm the selected object');
}

export function blenderFrameStatus(reply, host, target) {
  const data = scriptOutput(reply);
  if (data?.instanceId !== host.id || data.target !== target) return 'stale';
  if (data.staleScene === true) return 'stale';
  return data.framed === true ? 'framed' : 'unavailable';
}

// Bind new links to the same process, scene, layer and object. Avoid exposing
// local file paths or process identifiers in the object URL.
function sceneProgram(instanceId, body) {
  // Keep imports and helpers local even when the host uses separate globals
  // and locals for its Python execution context.
  return `
def read_scene_target():
    import bpy, hashlib, json, os
    instance = ${JSON.stringify(instanceId)}
    def object_scope(obj):
        scene, layer = bpy.context.scene, bpy.context.view_layer
        values = [instance, os.getpid(), scene.name, scene.session_uid, layer.name,
                  layer.as_pointer(), obj.name, obj.session_uid]
        return hashlib.sha256(json.dumps(values).encode()).hexdigest()
${body.trim().split('\n').map(line => '    ' + line).join('\n')}
read_scene_target()
`;
}

export function blenderSceneProgram(instanceId) {
  return sceneProgram(instanceId, `
from itertools import islice
from urllib.parse import quote, urlencode
def scene_row(obj):
    query = urlencode({"instance": instance, "scope": object_scope(obj)})
    return {"name": obj.name, "shortName": obj.name, "path": obj.name, "type": obj.type,
            "selected": obj in selected,
            "uri": "dcc://blender/select/" + quote(obj.name, safe="") + "?" + query}
selected = set(bpy.context.selected_objects or [])
print(json.dumps([scene_row(o) for o in islice(bpy.context.scene.objects, 80)]))
`);
}

// Selection and framing are separate calls. Verify the exact active object
// again inside Blender before touching the viewport, without changing selection.
export function blenderFrameProgram({ instanceId, target, ref, scope }) {
  return sceneProgram(instanceId, `
def frame_active():
    import math
    from mathutils import Vector
    context = bpy.context
    layer = context.view_layer
    obj = layer.objects.active
    if (context.mode != "OBJECT" or obj is None or obj.name != ${JSON.stringify(target)}
            or list(context.selected_objects) != [obj]):
        return None
    expected = ${JSON.stringify(ref || scope)}
    if ${ref ? 'True' : 'False'}:
        from dcc_mcp_blender._guarded_selection import outliner_rows
        rows = [r for r in outliner_rows(bpy, None) if r["name"] == obj.name and r["selected"]]
        if len(rows) != 1 or rows[0]["selection_ref"] != expected:
            return None
    elif object_scope(obj) != expected:
        return None
    window = context.window
    if window is None or window.scene != context.scene or window.view_layer != layer:
        return False
    areas = [area for area in window.screen.areas if area.type == "VIEW_3D"]
    if len(areas) != 1:
        return False
    area = areas[0]
    space = area.spaces.active
    view = space.region_3d
    region = next((item for item in area.regions if item.type == "WINDOW"), None)
    if (region is None or view is None or space.region_quadviews or space.lock_object
            or space.lock_cursor or view.view_perspective == "CAMERA"
            or not obj.visible_get(view_layer=layer, viewport=space)):
        return False
    points = [obj.matrix_world @ Vector(p) for p in obj.bound_box]
    center = sum(points, Vector()) / len(points)
    radius = max((point - center).length for point in points)
    if not radius:
        center = obj.matrix_world.translation
    aspect = max(region.width, region.height) / max(1, min(region.width, region.height))
    distance = max(0.01, radius * 1.15 * math.hypot(1, aspect * space.lens / 18)) if radius else view.view_distance
    if not all(math.isfinite(value) for value in (*center, distance)):
        return False
    previous = view.view_location.copy(), view.view_distance
    try:
        view.view_location = center
        view.view_distance = distance
        if ((view.view_location - center).length > max(1e-5, radius * 1e-4)
                or not math.isclose(view.view_distance, distance, rel_tol=1e-4)):
            raise RuntimeError("Viewport did not confirm framing")
        region.tag_redraw()
        return True
    except Exception:
        view.view_location, view.view_distance = previous
        return False
framed = frame_active()
print(json.dumps({"framed": framed is True, "staleScene": framed is None,
                  "instanceId": instance, "target": ${JSON.stringify(target)}}))
`);
}

export function blenderSelectionProgram(instanceId, name, scope) {
  return sceneProgram(instanceId, `
def select_in_layer():
    target = ${JSON.stringify(name)}
    expected = ${JSON.stringify(scope || '')}
    layer = bpy.context.view_layer
    stale = {"ok": False, "dcc": "blender", "staleScene": True, "selected": [],
             "detail": "The Blender object is not available in the current view layer."}
    matches = [o for o in layer.objects if o.name == target]
    if bpy.context.mode != "OBJECT" or len(matches) != 1:
        return stale
    obj = matches[0]
    if expected and object_scope(obj) != expected:
        return stale
    if obj.hide_select or not obj.visible_get(view_layer=layer) or obj not in bpy.context.selectable_objects:
        return stale
    previous = tuple(bpy.context.selected_objects or [])
    active = layer.objects.active
    try:
        obj.select_set(True, view_layer=layer)
        if not obj.select_get(view_layer=layer):
            raise RuntimeError("cannot select target")
        for item in previous:
            if item != obj:
                item.select_set(False, view_layer=layer)
        layer.objects.active = obj
        if layer.objects.active != obj or set(bpy.context.selected_objects) != {obj}:
            raise RuntimeError("selection was not confirmed")
    except RuntimeError:
        obj.select_set(obj in previous, view_layer=layer)
        for item in previous:
            item.select_set(True, view_layer=layer)
        layer.objects.active = active
        return stale
    return {"ok": True, "dcc": "blender", "selected": [obj.name], "nodeType": obj.type, "detail": obj.name}
print(json.dumps(select_in_layer()))
`);
}
