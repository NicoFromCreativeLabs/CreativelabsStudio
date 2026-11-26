"""Download the model weights CreativelabsStudio needs (run with the backend venv).

  python installer/download_models.py <backend_dir>

Everything is resumable. Weights are NOT part of this repository: they are fetched from their publishers
(Tencent, Meta, Stability AI, the rembg project) and stay subject to their licenses.
"""
import os
import sys
import urllib.request
from pathlib import Path

backend = Path(sys.argv[1]).resolve()
cache = backend / ".hf_cache"
hub = cache / "hub"
hy_models = cache / "hy3dgen_models"
hub.mkdir(parents=True, exist_ok=True)

os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
from huggingface_hub import snapshot_download  # noqa: E402


def step(n, total, text):
    print(f"== {text}", flush=True)
    print(f"##PROGRESS {n / total:.2f}", flush=True)


TOTAL = 6

step(0, TOTAL, "Hunyuan3D-2.1 shape model (about 7 GB)")
snapshot_download(
    "tencent/Hunyuan3D-2.1",
    allow_patterns=["hunyuan3d-dit-v2-1/*"],
    local_dir=str(hy_models / "tencent" / "Hunyuan3D-2.1"),
)

step(1, TOTAL, "Hunyuan3D-2.1 texture model (about 6 GB)")
snapshot_download("tencent/Hunyuan3D-2.1", allow_patterns=["hunyuan3d-paintpbr-v2-1/*"], cache_dir=str(hub))

step(2, TOTAL, "DINOv2 image encoder (about 4 GB)")
snapshot_download("facebook/dinov2-giant", cache_dir=str(hub), allow_patterns=["*.json", "*.safetensors", "*.txt"])

step(3, TOTAL, "SDXL Turbo, text to image (about 7 GB, fp16 files only)")
snapshot_download(
    "stabilityai/sdxl-turbo",
    allow_patterns=[
        "model_index.json",
        "*/config.json",
        "scheduler/*.json",
        "tokenizer*/*",
        "text_encoder*/*.fp16.safetensors",
        "unet/*.fp16.safetensors",
        "vae/*.fp16.safetensors",
    ],
)

step(4, TOTAL, "Real-ESRGAN upscaler (64 MB)")
ckpt = backend / "vendor" / "Hunyuan3D-2.1" / "hy3dpaint" / "ckpt" / "RealESRGAN_x4plus.pth"
ckpt.parent.mkdir(parents=True, exist_ok=True)
if not ckpt.exists() or ckpt.stat().st_size < 60_000_000:
    url = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth"
    urllib.request.urlretrieve(url, ckpt)

step(5, TOTAL, "Background remover (170 MB)")
from rembg import new_session  # noqa: E402

new_session("u2net")

print("##PROGRESS 1.00", flush=True)
print("All models are in place.", flush=True)
