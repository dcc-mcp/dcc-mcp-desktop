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

export function blenderSelectionProgram(instanceId, name, scope, frame = true) {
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
        if ${frame ? 'True' : 'False'} and obj.type == 'MESH':
            for area in bpy.context.screen.areas if bpy.context.screen else []:
                if area.type == 'VIEW_3D':
                    for region in area.regions:
                        if region.type == 'WINDOW':
                            with bpy.context.temp_override(area=area, region=region):
                                bpy.ops.view3d.view_selected(use_all_regions=False)
                            break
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
