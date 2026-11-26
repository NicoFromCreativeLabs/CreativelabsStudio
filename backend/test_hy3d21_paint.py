"""One-off script: confirm Hunyuan3D-2.1 texture-paint pipeline works on this GPU.
Run with .venv-hy21. Not part of the app - throwaway diagnostic."""
import faulthandler
faulthandler.enable()

import os
import sys
import time

BACKEND_DIR = os.path.dirname(__file__)
HY3D21_ROOT = os.path.join(BACKEND_DIR, "vendor", "Hunyuan3D-2.1")
HY3DPAINT_DIR = os.path.join(HY3D21_ROOT, "hy3dpaint")
sys.path.insert(0, os.path.join(BACKEND_DIR, "stubs"))
sys.path.insert(0, HY3D21_ROOT)
sys.path.insert(0, HY3DPAINT_DIR)
os.environ.setdefault("HF_HOME", os.path.join(BACKEND_DIR, ".hf_cache"))

import torch

torch.backends.cuda.enable_flash_sdp(False)
torch.backends.cuda.enable_mem_efficient_sdp(True)
torch.backends.cuda.enable_math_sdp(True)

print(f"torch {torch.__version__}, cuda available: {torch.cuda.is_available()}")
print(f"VRAM before load: {torch.cuda.memory_allocated() / 1e9:.2f} GB")

from torchvision_fix import apply_fix

apply_fix()

from textureGenPipeline import Hunyuan3DPaintPipeline, Hunyuan3DPaintConfig

conf = Hunyuan3DPaintConfig(max_num_view=6, resolution=512)
conf.render_size = 768
conf.texture_size = 2048
conf.realesrgan_ckpt_path = os.path.join(HY3DPAINT_DIR, "ckpt", "RealESRGAN_x4plus.pth")
conf.multiview_cfg_path = os.path.join(HY3DPAINT_DIR, "cfgs", "hunyuan-paint-pbr.yaml")
conf.dino_ckpt_path = "facebook/dinov2-giant"

t0 = time.time()
pipeline = Hunyuan3DPaintPipeline(conf)
t1 = time.time()
print(f"Paint pipeline loaded in {t1 - t0:.1f}s. VRAM after load: {torch.cuda.memory_allocated() / 1e9:.2f} GB")

mesh_path = os.path.join(BACKEND_DIR, "outputs", "hy3d21_shape_test_turbo.glb")
image_path = os.path.join(
    BACKEND_DIR, "vendor", "Hunyuan3D-2.1", "assets", "example_images", "004.png"
)
output_path = os.path.join(BACKEND_DIR, "outputs", "hy3d21_textured_test.obj")

torch.cuda.reset_peak_memory_stats()
t2 = time.time()
result_path = pipeline(
    mesh_path=mesh_path,
    image_path=image_path,
    output_mesh_path=output_path,
    save_glb=False,
)
t3 = time.time()
peak_vram = torch.cuda.max_memory_allocated() / 1e9
print(f"Texture generation took {t3 - t2:.1f}s. Peak VRAM: {peak_vram:.2f} GB")
print("Saved:", result_path)
