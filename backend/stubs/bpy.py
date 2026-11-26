"""Stub for Blender's `bpy` module.

The real `bpy` (~1GB+, needs an exact-matched Python build) is only used by
vendor/Hunyuan3D-2.1's DifferentiableRenderer/mesh_utils.py for one function,
convert_obj_to_glb(), which we never call (we convert OBJ->GLB ourselves via
pygltflib, same as the rest of this app's pipelines). This stub exists purely
so that module's unconditional top-level `import bpy` doesn't crash - nothing
here needs real behavior. If convert_obj_to_glb() is ever actually invoked,
it will fail naturally with an AttributeError on first use of bpy.* (e.g.
'module has no attribute data'), which is the right signal that this stub
needs real Blender instead.
"""
