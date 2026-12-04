"""Where the AI models live, which ones are already on this PC, and which image model the user picked.

One settings file per Windows user, so every copy of the app finds the same models instead of downloading
them again. Standard library only: the installer runs this before any package is installed.

  python model_store.py status <backend_dir>
  python model_store.py set-dir <backend_dir> <folder>
  python model_store.py set-image <source or ""> [steps] [guidance]
"""
from __future__ import annotations

import json
import os
import re
import shutil
import struct
import sys
from pathlib import Path

HY_REPO = "models--tencent--Hunyuan3D-2.1"
DINO_REPO = "models--facebook--dinov2-giant"
SDXL_REPO = "models--stabilityai--sdxl-turbo"
SHAPE_DIR = Path("tencent") / "Hunyuan3D-2.1" / "hunyuan3d-dit-v2-1"
ESRGAN_NAME = "RealESRGAN_x4plus.pth"

SHAPE_FILES = ("config.yaml", "model.fp16.ckpt")
PAINT_FILES = (
    "hunyuan3d-paintpbr-v2-1/model_index.json",
    "hunyuan3d-paintpbr-v2-1/unet/diffusion_pytorch_model.bin",
    "hunyuan3d-paintpbr-v2-1/vae/diffusion_pytorch_model.bin",
    "hunyuan3d-paintpbr-v2-1/text_encoder/pytorch_model.bin",
    "hunyuan3d-paintpbr-v2-1/image_encoder/model.safetensors",
)
DINO_FILES = ("config.json", "preprocessor_config.json", "model.safetensors")
SDXL_FILES = (
    "model_index.json",
    "unet/diffusion_pytorch_model.fp16.safetensors",
    "vae/diffusion_pytorch_model.fp16.safetensors",
    "text_encoder/model.fp16.safetensors",
    "text_encoder_2/model.fp16.safetensors",
)


# --------------------------------------------------------------------------------------------- settings
def user_data_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or os.path.join(os.path.expanduser("~"), ".local", "share")
    return Path(base) / "CreativelabsStudio"


def settings_path() -> Path:
    return Path(os.environ.get("CL_SETTINGS") or user_data_dir() / "settings.json")


def load_settings() -> dict:
    try:
        data = json.loads(settings_path().read_text(encoding="utf-8-sig"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_settings(**changes) -> None:
    data = {**load_settings(), **changes}
    path = settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    os.replace(tmp, path)


# ---------------------------------------------------------------------------------------------- lookup
def default_hf_hub() -> Path:
    if os.environ.get("HF_HUB_CACHE"):
        return Path(os.environ["HF_HUB_CACHE"])
    home = os.environ.get("HF_HOME") or os.path.join(os.path.expanduser("~"), ".cache", "huggingface")
    return Path(home) / "hub"


def _has_all(folder: Path, files) -> bool:
    return all((folder / f).is_file() for f in files)


def _snapshot(hub: Path, repo: str, files) -> Path | None:
    """The cached snapshot of a Hugging Face repo that holds every needed file, if any."""
    for snap in sorted((hub / repo / "snapshots").glob("*")):
        if _has_all(snap, files):
            return snap
    return None


def find_shape_root(models_dir: Path) -> Path | None:
    """The folder to hand to HY3DGEN_MODELS."""
    for root in (models_dir / "hy3dgen_models", Path(os.path.expanduser("~")) / ".cache" / "hy3dgen"):
        if _has_all(root / SHAPE_DIR, SHAPE_FILES):
            return root
    return None


def shape_root(models_dir: Path) -> Path:
    return find_shape_root(models_dir) or models_dir / "hy3dgen_models"


def paint_hub(models_dir: Path) -> Path:
    """Paint model and DINOv2 are loaded from one Hugging Face cache folder: pick the one that has most of them."""
    hubs = [models_dir / "hub", default_hf_hub()]
    score = lambda h: bool(_snapshot(h, HY_REPO, PAINT_FILES)) + bool(_snapshot(h, DINO_REPO, DINO_FILES))
    best = max(hubs, key=score)  # ties keep the models folder
    return best if score(best) else hubs[0]


def _count(models_dir: Path) -> int:
    return (
        bool(_has_all(models_dir / "hy3dgen_models" / SHAPE_DIR, SHAPE_FILES))
        + bool(_snapshot(models_dir / "hub", HY_REPO, PAINT_FILES))
        + bool(_snapshot(models_dir / "hub", DINO_REPO, DINO_FILES))
    )


def models_dir(backend_dir: Path) -> tuple[Path, str]:
    """(folder, why). A folder the user chose wins; else wherever models already are; else the shared folder."""
    chosen = load_settings().get("models_dir")
    if chosen and Path(chosen).is_dir():
        return Path(chosen), "saved"
    local, shared = Path(backend_dir) / ".hf_cache", user_data_dir() / "models"
    best = max((local, shared), key=_count)
    if _count(best):
        return best, "this copy" if best == local else "shared"
    return shared, "new"


def remember(backend_dir: Path) -> None:
    """Record a folder that holds all three large models, so other copies of the app can reuse it."""
    folder, why = models_dir(backend_dir)
    if _count(folder) != 3:
        return
    if why != "saved":
        save_settings(models_dir=str(folder.resolve()))
    # the small upscaler sits inside each copy's Hunyuan source: keep one next to the other models too
    source, kept = esrgan_path(backend_dir), folder / "realesrgan" / ESRGAN_NAME
    if _big_file(source, 60_000_000) and not kept.is_file():
        try:
            kept.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, kept)
        except OSError:
            pass  # a read-only models folder: that copy just downloads the 64 MB itself


def resolve_chosen(folder: Path) -> Path | None:
    """Accept what a person is likely to pick: the models folder, an app folder, its backend, or hub/ itself."""
    folder = Path(folder)
    candidates = [folder, folder / "backend" / ".hf_cache", folder / ".hf_cache", folder / "models"]
    if folder.name in ("hub", "hy3dgen_models"):
        candidates.append(folder.parent)
    best = max(candidates, key=_count)
    return best if _count(best) else None


def esrgan_path(backend_dir: Path) -> Path:
    return Path(backend_dir) / "vendor" / "Hunyuan3D-2.1" / "hy3dpaint" / "ckpt" / ESRGAN_NAME


def _big_file(path: Path, minimum: int) -> bool:
    return path.is_file() and path.stat().st_size >= minimum


def status(backend_dir: Path) -> dict:
    backend_dir = Path(backend_dir)
    folder, why = models_dir(backend_dir)
    hub = paint_hub(folder)
    u2net = Path(os.environ.get("U2NET_HOME") or Path(os.path.expanduser("~")) / ".u2net") / "u2net.onnx"
    esrgan = next(
        (p for p in (esrgan_path(backend_dir), folder / "realesrgan" / ESRGAN_NAME) if _big_file(p, 60_000_000)), None
    )
    shape = find_shape_root(folder)
    found = [
        ("shape", "Hunyuan3D-2.1 shape", 7.0, shape / SHAPE_DIR if shape else None),
        ("paint", "Hunyuan3D-2.1 texture", 6.5, _snapshot(hub, HY_REPO, PAINT_FILES)),
        ("dino", "DINOv2 image encoder", 4.5, _snapshot(hub, DINO_REPO, DINO_FILES)),
        ("sdxl", "SDXL Turbo (text to image)", 6.5, _snapshot(default_hf_hub(), SDXL_REPO, SDXL_FILES)),
        ("esrgan", "Real-ESRGAN upscaler", 0.1, esrgan),
        ("u2net", "Background remover", 0.2, u2net if _big_file(u2net, 100_000_000) else None),
    ]
    items = [
        {"key": k, "label": label, "size_gb": size, "found": path is not None, "path": str(path) if path else None}
        for k, label, size, path in found
    ]
    return {
        "models_dir": str(folder),
        "source": why,
        "models": items,
        "missing_gb": round(sum(i["size_gb"] for i in items if not i["found"]), 1),
    }


# ----------------------------------------------------------------------------- the user's own image model
REPO_ID = re.compile(r"^[A-Za-z0-9][\w.-]*/[A-Za-z0-9][\w.-]*$")
SAFE_LIBRARIES = {"diffusers", "transformers", "stable_diffusion"}
SAFE_PIPELINES = {"StableDiffusionPipeline", "StableDiffusionXLPipeline"}


def image_model() -> dict | None:
    """None means the default (SDXL Turbo). Otherwise {"source", "steps", "guidance"}."""
    cfg = load_settings().get("image_model")
    if not isinstance(cfg, dict) or not str(cfg.get("source") or "").strip():
        return None
    number = lambda v, default, low, high: min(high, max(low, v)) if isinstance(v, (int, float)) else default
    return {
        "source": str(cfg["source"]).strip(),
        "steps": int(number(cfg.get("steps"), 28, 1, 100)),
        "guidance": float(number(cfg.get("guidance"), 6.0, 0.0, 20.0)),
    }


def checkpoint_family(path: Path) -> str:
    """'sdxl' or 'sd' for a single-file checkpoint, read from the .safetensors header."""
    with open(path, "rb") as f:
        head = f.read(8)
        size = struct.unpack("<Q", head)[0] if len(head) == 8 else 0
        if not 0 < size < 100_000_000:
            raise ValueError("this is not a .safetensors file")
        keys = json.loads(f.read(size)).keys()
    if any(k.startswith("conditioner.embedders.1.") for k in keys):
        return "sdxl"
    if any(k.startswith("cond_stage_model.") for k in keys) and any(k.startswith("model.diffusion_model.") for k in keys):
        return "sd"
    raise ValueError("only Stable Diffusion 1.5/2.x and SDXL checkpoints are supported (not LoRA, VAE or FLUX files)")


def check_pipeline_index(index: dict) -> None:
    """Only stock Stable Diffusion pipelines: a model folder must not be able to bring its own code."""
    if index.get("_class_name") not in SAFE_PIPELINES:
        raise ValueError(f"unsupported pipeline '{index.get('_class_name')}': use a Stable Diffusion or SDXL model")
    for name, value in index.items():
        if not name.startswith("_") and isinstance(value, list) and value and value[0] is not None:
            if value[0] not in SAFE_LIBRARIES:
                raise ValueError(f"the model's '{name}' needs custom code, which is not allowed")


def describe_source(source: str) -> str:
    """'file', 'folder' or 'repo'; raises ValueError with a message the user can act on."""
    path = Path(source)
    if path.is_file():
        if path.suffix.lower() != ".safetensors":
            raise ValueError("pick a .safetensors checkpoint (.ckpt files can run code, so they are not loaded)")
        return "file"
    if path.is_dir():
        if not (path / "model_index.json").is_file():
            raise ValueError("this folder has no model_index.json (it is not a diffusers model folder)")
        return "folder"
    if REPO_ID.match(source):
        return "repo"
    raise ValueError(f"model not found: {source}")


def set_image_model(source: str, steps: float | None = None, guidance: float | None = None) -> None:
    """Validate and save the image model. An empty source goes back to SDXL Turbo."""
    source = source.strip().strip('"')
    if source:
        kind = describe_source(source)
        if kind == "file":
            checkpoint_family(Path(source))
        elif kind == "folder":
            check_pipeline_index(json.loads((Path(source) / "model_index.json").read_text(encoding="utf-8")))
    save_settings(image_model={"source": source, "steps": steps, "guidance": guidance})


def main(argv: list[str]) -> int:
    if len(argv) >= 3 and argv[1] == "set-image":
        try:
            numbers = [float(a) for a in argv[3:5]]
            set_image_model(argv[2], *numbers)
        except (ValueError, OSError) as exc:
            print(json.dumps({"ok": False, "error": str(exc)}))
            return 1
        print(json.dumps({"ok": True, "image_model": image_model()}))
        return 0
    if len(argv) >= 3 and argv[1] == "set-dir":
        chosen = resolve_chosen(Path(argv[3])) if len(argv) > 3 else None
        if chosen is None:
            print(json.dumps({"ok": False, "error": "No Hunyuan3D models were found in that folder."}))
            return 1
        save_settings(models_dir=str(chosen.resolve()))
    elif len(argv) < 3 or argv[1] != "status":
        print(__doc__)
        return 2
    print(json.dumps({"ok": True, **status(Path(argv[2]))}))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
