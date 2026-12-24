"""Start an isolated Blender service with a uniquely identifiable test object."""
import bpy

from dcc_mcp_blender.blender_bootstrap import main

bpy.ops.object.empty_add()
bpy.context.object.name = "CueMeshBlenderReadOnlyProof"
main()
