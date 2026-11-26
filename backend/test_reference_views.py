"""Synthetic test for reference-photo registration (no GPU). Run with .venv-hy21 python from backend/."""
import sys
sys.path.insert(0, "vendor/Hunyuan3D-2.1/hy3dpaint")
import numpy as np
from PIL import Image, ImageDraw

from utils.reference_views import apply_reference_views, silhouette

S = 256


def control(box, shape="rect"):
    img = Image.new("RGB", (S, S), (255, 255, 255))
    d = ImageDraw.Draw(img)
    (d.rectangle if shape == "rect" else d.ellipse)(box, fill=(128, 128, 255))
    return img


def photo(w, h, color, shape="rect", scale=3, offset=(40, 25)):
    """RGBA cut-out photo on a transparent canvas, arbitrary size/position (like a real upload)."""
    im = Image.new("RGBA", (w * scale + 120, h * scale + 80), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    box = (offset[0], offset[1], offset[0] + w * scale, offset[1] + h * scale)
    (d.rectangle if shape == "rect" else d.ellipse)(box, fill=color + (255,))
    return im


# views: 0 front (wide), 1 right (tall narrow), 2 back (wide), 3 left (narrow short), 4 top (wide oval), 5 bottom (wide oval)
masks = [control((30, 90, 226, 170)), control((100, 40, 150, 210)), control((30, 90, 226, 170)),
         control((110, 100, 145, 160)), control((30, 70, 226, 190), "ell"), control((30, 70, 226, 190), "ell")]
albedo = [Image.new("RGB", (S, S), (10, 10, 10)) for _ in range(6)]
weights = [1, 0.1, 0.5, 0.1, 0.05, 0.05]

# photos: front OK; 'left' and 'right' supplied swapped (right photo is the short narrow one); top photo rotated 90 deg
photos = {
    0: photo(196, 80, (200, 30, 30)),
    1: photo(35, 60, (30, 200, 30)),   # labelled right but looks like the left view
    3: photo(50, 170, (30, 30, 200)),  # labelled left but looks like the right view
    4: photo(120, 196, (220, 220, 30), "ell").rotate(90, expand=True),
    2: photo(90, 90, (255, 0, 255)),   # labelled back but square: should be rejected
}
rep = {}
apply_reference_views(albedo, masks, photos, weights, rep)
print(rep)
assert rep.get("used_front") and rep["iou_front"] > 0.9
assert rep.get("relabelled_right_as_left") and rep.get("relabelled_left_as_right"), "swapped photos should be re-matched"
assert rep.get("used_right") and rep.get("used_left")
assert rep.get("used_top") and rep["iou_top"] > 0.9, "rotated top photo should be re-oriented"
assert rep.get("rejected_photo4"), "a photo that does not fit the silhouette must be rejected"
# pixels: front view centre is now the photo colour, back view untouched
assert tuple(np.asarray(albedo[0])[130, 128]) == (200, 30, 30)
assert tuple(np.asarray(albedo[2])[130, 128]) == (10, 10, 10)
assert weights[0] == 1.0 and weights[1] == 1.0 and weights[2] == 0.5
print("PASS")
