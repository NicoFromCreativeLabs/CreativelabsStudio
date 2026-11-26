"""Ground-plate removal on synthetic chairs (plate dominating the triangle count, separate plate)
and a real mesh. Run with the .venv-hy21 python from backend/."""
import os

import numpy as np
import trimesh

from app.mesh_cleanup import remove_base_plate


def chair() -> trimesh.Trimesh:
    parts = [trimesh.creation.box((0.6, 0.05, 0.6), transform=trimesh.transformations.translation_matrix((0, 0.45, 0)))]
    for x in (-0.25, 0.25):
        for z in (-0.25, 0.25):
            parts.append(trimesh.creation.box((0.05, 0.45, 0.05), transform=trimesh.transformations.translation_matrix((x, 0.225, z))))
    parts.append(trimesh.creation.box((0.6, 0.5, 0.05), transform=trimesh.transformations.translation_matrix((0, 0.75, -0.28))))
    m = trimesh.util.concatenate(parts)
    m.apply_translation([0, 0.02, 0])  # sits just above a plate whose top is y=0.02
    return m


def plate(subdiv: int) -> trimesh.Trimesh:
    p = trimesh.creation.box((1.6, 0.02, 1.6))
    p.apply_translation([0, 0.01, 0])
    for _ in range(subdiv):
        p = p.subdivide()
    return p


def check(name, mesh, expect_cut):
    r = {}
    out = remove_base_plate(mesh, report=r)
    cut = len(out.faces) < len(mesh.faces)
    print(f"{name}: faces {len(mesh.faces):,} -> {len(out.faces):,}, height {mesh.extents[1]:.2f} -> {out.extents[1]:.2f}, "
          f"footprint {mesh.extents[0]:.2f}x{mesh.extents[2]:.2f} -> {out.extents[0]:.2f}x{out.extents[2]:.2f}  {r}")
    assert cut == expect_cut, f"{name}: expected cut={expect_cut}"
    if expect_cut:
        assert out.extents[0] < 0.9 and out.extents[2] < 0.9, "plate footprint still present"


# 1. plate holding >90% of the triangles (its own piece here; a really fused one is the real chair below)
fused = trimesh.util.concatenate([chair(), plate(5)])
share = len(plate(5).faces) / len(fused.faces)
print(f"plate share of triangles: {share:.0%}")
assert share > 0.9
check("chair + dominant fused plate", fused, True)

# 2. plate as a separate, floating piece (small gap)
sep_plate = plate(2)
sep_plate.apply_translation([0, -0.03, 0])
check("chair + separate plate", trimesh.util.concatenate([chair(), sep_plate]), True)

# 2b. plate fused ABOVE the leg tips (legs poke out below it), as in a real chair generation
poked = chair()
poked.apply_translation([0, -0.02, 0])  # legs now start at y=0
fat = plate(5)
fat.apply_translation([0, 0.04, 0])  # plate spans y=0.03..0.05, legs stick out underneath
check("chair with legs poking below a plate", trimesh.util.concatenate([poked, fat]), True)

# 3. no plate: untouched
check("chair alone", chair(), False)

# 4. real meshes: shoe with plate is cut, plate-free figurine is untouched
for f, expect in (("outputs/2890dcb3-e77b-44c2-81ff-da53fc9cd09c.glb", True), ("outputs/e2e_shape.glb", False), ("outputs/hy21_e2e.glb", False)):
    if os.path.exists(f):
        check(os.path.basename(f), trimesh.load(f, force="mesh"), expect)
print("PASS")
