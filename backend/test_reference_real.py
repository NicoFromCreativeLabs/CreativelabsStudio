"""Registration test on the user's real shoe photos + silhouettes rendered from the real mesh (no GPU).
Writes overlays to ../scratch_ref/ so alignment can be inspected by eye. Run with .venv-hy21 from backend/."""
import sys
import time
from pathlib import Path

sys.path.insert(0, "vendor/Hunyuan3D-2.1/hy3dpaint")
import numpy as np
import trimesh
from PIL import Image, ImageDraw

from utils.reference_views import apply_reference_views, silhouette

S = 768
OUT = Path("../scratch_ref")
OUT.mkdir(exist_ok=True)
mesh = trimesh.load("outputs/23227a7d-9a46-4716-88cf-8f15af9c9a7c_tex/white_mesh_remesh.obj", force="mesh")
V, F = mesh.vertices - mesh.bounds.mean(axis=0), mesh.faces


def render(ax, ay, flip_x=False):
    """Orthographic silhouette using vertex axes (ax, ay) -> image x, image y (y up)."""
    sc = 0.5 * S / 1.0
    px = V[:, ax] * (-1 if flip_x else 1) * sc + S / 2
    py = S / 2 - V[:, ay] * sc
    im = Image.new("L", (S, S), 0)
    d = ImageDraw.Draw(im)
    for f in F:
        d.polygon([(px[i], py[i]) for i in f], fill=255)
    return np.asarray(im) > 0


def control(mask):
    arr = np.full((S, S, 3), 255, np.uint8)
    arr[mask] = (128, 128, 255)
    return Image.fromarray(arr)


def load(i):
    return Image.open(f"outputs/{i}.png").convert("RGBA")


sole, top, flankA, flankB = (load(i) for i in ("03f5e30a-6307-4018-adbb-7e69f8b0afe8", "386a36f2-d4f7-4d14-a438-d4f27a1982fd", "0065ee27-9b9c-4e3c-930d-b0df1a3b9508", "4a858c64-f254-4906-a003-a27473f6be25"))
front_mask = render(0, 1)
flip = render(0, 1, True)
# the main photo (flankB) defines which way the toe points in the front view
pa = np.asarray(flankB.getchannel("A")) > 128
ys, xs = np.nonzero(pa)
toe_right_photo = xs[ys > np.median(ys)].mean() > xs.mean()  # heavier lower half on the right
masks = {0: front_mask, 2: front_mask[:, ::-1], 1: render(2, 1), 3: render(2, 1, True), 4: render(0, 2), 5: render(0, 2, True)}
control_maps = [control(masks[i]) for i in range(6)]
albedo = [Image.new("RGB", (S, S), (20, 20, 20)) for _ in range(6)]
weights = [1, 0.1, 0.5, 0.1, 0.05, 0.05]

# photos dropped in the "wrong" slots on purpose: the old labels would have rejected the flank
photos = {0: flankB, 1: flankA, 3: sole, 4: top}
rep = {}
t = time.time()
apply_reference_views(albedo, control_maps, photos, weights, rep)
print(f"{time.time() - t:.1f}s", rep)

for i, name in enumerate(["front", "right", "back", "left", "top", "bottom"]):
    ov = Image.blend(albedo[i].convert("RGB"), control_maps[i].convert("RGB"), 0.0)
    a = np.asarray(albedo[i]).astype(int)
    m = masks[i]
    edge = m ^ np.asarray(Image.fromarray((m * 255).astype(np.uint8)).filter(__import__("PIL.ImageFilter", fromlist=["x"]).MinFilter(5))) .astype(bool)
    a[edge] = (255, 0, 0)  # mesh silhouette outline over the photo composite
    Image.fromarray(a.astype(np.uint8)).save(OUT / f"{i}_{name}.png")

assert rep.get("used_front")
used = [k for k in rep if k.startswith("used_")]
print("used:", used)
assert "used_back" in used, "the other flank must land on the back view even from the 'right' slot"
assert "used_bottom" in used and "used_top" in used
print("PASS")
