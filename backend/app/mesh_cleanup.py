"""Post-processing for generated shapes."""
from __future__ import annotations

import numpy as np
import trimesh


def _drop_separate_plate(mesh: trimesh.Trimesh, report: dict | None) -> trimesh.Trimesh:
    """A ground plate can be its own floating piece: a thin, wide slab at the very bottom."""
    ymin, ymax = float(mesh.bounds[0][1]), float(mesh.bounds[1][1])
    height = ymax - ymin
    parts = mesh.split(only_watertight=False)
    if len(parts) < 2 or height <= 1e-9:
        return mesh
    keep = []
    for part in parts:
        ext = part.extents
        thin = ext[1] < 0.05 * height
        wide = max(ext[0], ext[2]) > 0.25 * max(mesh.extents[0], mesh.extents[2])
        at_bottom = part.bounds[0][1] < ymin + 0.06 * height
        if thin and wide and at_bottom and len(parts) > 1:
            continue  # the plate
        keep.append(part)
    if len(keep) == len(parts) or not keep:
        return mesh
    if report is not None:
        report["separate_plate_removed"] = len(parts) - len(keep)
    return trimesh.util.concatenate(keep)


def remove_base_plate(mesh: trimesh.Trimesh, min_ratio: float = 1.8, report: dict | None = None) -> trimesh.Trimesh:
    """Cut away the thin ground plate Hunyuan sometimes grows under objects (shoes, chairs...).

    Two cases are handled:
    - the plate is a separate floating piece -> that piece is dropped;
    - the plate is fused to the object: a flat slab at the very bottom whose footprint is much larger
      than the object just above it (a real flat sole is about as wide as the shoe above it). The mesh
      is clipped just above the plate's top face and the cut is capped, so the object keeps a flat base.
    Returns the mesh unchanged when no plate is detected.
    """
    mesh = _drop_separate_plate(mesh, report)
    ymin, ymax = float(mesh.bounds[0][1]), float(mesh.bounds[1][1])
    height = ymax - ymin
    if height <= 1e-9:
        return mesh
    c = mesh.triangles_center

    def band(lo: float, hi: float):
        sel = (c[:, 1] >= ymin + lo * height) & (c[:, 1] < ymin + hi * height)
        return c[sel] if sel.sum() >= 50 else None

    area = lambda p: float(np.ptp(p[:, 0]) * np.ptp(p[:, 2]))  # noqa: E731
    flat = np.abs(mesh.face_normals[:, 1]) > 0.9
    areas = mesh.area_faces

    # Where is the plate? A plate is the single y-level holding most of the mesh's horizontal surface. It does
    # not have to be the lowest thing: chair legs often poke out below a plate that fused to them.
    nb = 200
    bin_of = np.clip(((c[:, 1] - ymin) / height * nb).astype(int), 0, nb - 1)
    flat_area = np.bincount(bin_of[flat], weights=areas[flat], minlength=nb)
    if flat_area.sum() <= 0:
        return mesh
    peak = int(flat_area.argmax())
    if flat_area[peak] < 0.35 * flat_area.sum() or peak > 0.30 * nb:
        return mesh
    # A plate has a bottom face and a top face (two flat levels, possibly a gap apart): take every large flat
    # level within a plate's plausible thickness of the peak.
    near = np.nonzero(flat_area > 0.25 * flat_area[peak])[0]
    near = near[(near >= peak - int(0.12 * nb)) & (near <= peak + int(0.12 * nb))]
    lo_b, hi_b = int(near.min()), int(near.max())
    sel_base = flat & (bin_of >= lo_b) & (bin_of <= hi_b)
    top = ymin + (hi_b + 1) / nb * height
    sel_ref = (c[:, 1] >= top + 0.02 * height) & (c[:, 1] < top + 0.17 * height)
    if sel_base.sum() < 50 or sel_ref.sum() < 50:
        return mesh
    base, ref = c[sel_base], c[sel_ref]
    ratio = area(base) / max(area(ref), 1e-12)
    if report is not None:
        report["plate_ratio"] = ratio
        report["plate_band"] = [float(ymin + lo_b / nb * height), float(top)]
    if ratio < min_ratio:
        return mesh
    y_cut = top + 0.004 * height
    try:
        cut = mesh.slice_plane([0, y_cut, 0], [0, 1, 0], cap=True)
    except Exception:  # capping needs a triangulation backend; fall back to an open cut
        cut = mesh.slice_plane([0, y_cut, 0], [0, 1, 0], cap=False)
        trimesh.repair.fill_holes(cut)
    if report is not None:
        report["plate_cut_y"] = y_cut
        report["faces_before"], report["faces_after"] = len(mesh.faces), len(cut.faces)
    # Sanity: the object must survive. Judge by size, not face count: a plate can hold most of the
    # triangles (a chair's thin legs have far fewer than a finely tessellated flat slab).
    if len(cut.faces) < 200 or cut.extents[1] < 0.7 * height:
        return mesh
    return cut
