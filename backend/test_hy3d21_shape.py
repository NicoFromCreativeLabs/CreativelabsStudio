"""One-off script: confirm Hunyuan3D-2.1 shape generation works on this GPU.
Run with .venv-hy21. Not part of the app - throwaway diagnostic."""
import faulthandler
faulthandler.enable()

import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "vendor", "Hunyuan3D-2.1", "hy3dshape"))
os.environ.setdefault("HY3DGEN_MODELS", os.path.join(os.path.dirname(__file__), ".hf_cache", "hy3dgen_models"))

import torch

torch.backends.cuda.enable_flash_sdp(False)
torch.backends.cuda.enable_mem_efficient_sdp(True)
torch.backends.cuda.enable_math_sdp(True)

from PIL import Image
from hy3dshape.pipelines import Hunyuan3DDiTFlowMatchingPipeline, export_to_trimesh
from hy3dshape.rembg import BackgroundRemover

print(f"torch {torch.__version__}, cuda available: {torch.cuda.is_available()}")
print(f"VRAM before load: {torch.cuda.memory_allocated() / 1e9:.2f} GB")

image_path = os.path.join(
    os.path.dirname(__file__), "vendor", "Hunyuan3D-2.1", "assets", "example_images", "004.png"
)
image = Image.open(image_path)
if image.mode != "RGBA" or True:
    rmbg = BackgroundRemover()
    image = rmbg(image.convert("RGB"))
print("Image loaded and background-removed:", image_path)

t0 = time.time()
pipeline = Hunyuan3DDiTFlowMatchingPipeline.from_pretrained(
    "tencent/Hunyuan3D-2.1",
    subfolder="hunyuan3d-dit-v2-1",
    use_safetensors=False,
    device="cuda",
)
t1 = time.time()
print(f"Pipeline loaded in {t1 - t0:.1f}s. VRAM after load: {torch.cuda.memory_allocated() / 1e9:.2f} GB")

generator = torch.Generator().manual_seed(1234)
t2 = time.time()
outputs = pipeline(
    image=image,
    num_inference_steps=5,
    guidance_scale=5.0,
    generator=generator,
    octree_resolution=256,
    num_chunks=2000,
    output_type="mesh",
)
t3 = time.time()
peak_vram = torch.cuda.max_memory_allocated() / 1e9
print(f"Shape generation took {t3 - t2:.1f}s. Peak VRAM: {peak_vram:.2f} GB")

mesh = export_to_trimesh(outputs)[0]
print(f"Mesh: {mesh.vertices.shape[0]} vertices, {mesh.faces.shape[0]} faces")

out_path = os.path.join(os.path.dirname(__file__), "outputs", "hy3d21_shape_test_turbo.glb")
os.makedirs(os.path.dirname(out_path), exist_ok=True)
mesh.export(out_path)
print("Saved:", out_path)
