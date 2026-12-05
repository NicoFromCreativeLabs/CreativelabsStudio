"""Download the model weights CreativelabsStudio needs (run with the backend venv).

  python installer/download_models.py <backend_dir>

Models already on this PC are reused, not downloaded again (see backend/app/model_store.py). Everything is
resumable. Weights are NOT part of this repository: they are fetched from their publishers (Tencent, Meta,
Stability AI, the rembg project) and stay subject to their licenses.
"""
import os
import shutil
import sys
import urllib.request
from pathlib import Path

backend = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(backend / "app"))
import model_store  # noqa: E402

os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
from huggingface_hub import snapshot_download  # noqa: E402

folder, _ = model_store.models_dir(backend)
state = {m["key"]: m for m in model_store.status(backend)["models"]}
hub = model_store.paint_hub(folder)
print(f"Models folder: {folder}", flush=True)


def shape():
    snapshot_download(
        "tencent/Hunyuan3D-2.1",
        allow_patterns=["hunyuan3d-dit-v2-1/*"],
        local_dir=str(folder / "hy3dgen_models" / "tencent" / "Hunyuan3D-2.1"),
    )


def paint():
    snapshot_download("tencent/Hunyuan3D-2.1", allow_patterns=["hunyuan3d-paintpbr-v2-1/*"], cache_dir=str(hub))


def dino():
    snapshot_download("facebook/dinov2-giant", cache_dir=str(folder / "hub"), allow_patterns=["*.json", "*.safetensors", "*.txt"])


def sdxl():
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


def esrgan():
    kept = folder / "realesrgan" / model_store.ESRGAN_NAME
    if not kept.is_file() or kept.stat().st_size < 60_000_000:
        kept.parent.mkdir(parents=True, exist_ok=True)
        part = kept.with_suffix(".part")
        url = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth"
        urllib.request.urlretrieve(url, part)
        os.replace(part, kept)


def u2net():
    from rembg import new_session

    new_session("u2net")


STEPS = [
    ("shape", "Hunyuan3D-2.1 shape model (about 7 GB)", shape),
    ("paint", "Hunyuan3D-2.1 texture model (about 6.5 GB)", paint),
    ("dino", "DINOv2 image encoder (about 4.5 GB)", dino),
    ("sdxl", "SDXL Turbo, text to image (about 6.5 GB, fp16 files only)", sdxl),
    ("esrgan", "Real-ESRGAN upscaler (64 MB)", esrgan),
    ("u2net", "Background remover (170 MB)", u2net),
]

for n, (key, text, fetch) in enumerate(STEPS):
    print(f"##PROGRESS {n / len(STEPS):.2f}", flush=True)
    if state[key]["found"]:
        print(f"== {state[key]['label']}: already on this PC, skipped ({state[key]['path']})", flush=True)
    else:
        print(f"== {text}", flush=True)
        fetch()

# The upscaler is read from inside this copy's Hunyuan source, so each copy gets its own small file.
target = model_store.esrgan_path(backend)
kept = folder / "realesrgan" / model_store.ESRGAN_NAME
if not target.is_file() and kept.is_file():
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(kept, target)
elif target.is_file() and not kept.is_file():
    kept.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(target, kept)

model_store.remember(backend)
print("##PROGRESS 1.00", flush=True)
print("All models are in place.", flush=True)
