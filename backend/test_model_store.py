"""Model detection, shared-folder choice and image-model safety checks (no GPU, no downloads).
Run from backend/: python test_model_store.py"""
import json
import os
import struct
import tempfile
from pathlib import Path

tmp = Path(tempfile.mkdtemp(prefix="cl-models-"))
os.environ.update(
    CL_SETTINGS=str(tmp / "settings.json"),
    LOCALAPPDATA=str(tmp / "appdata"),
    HF_HUB_CACHE=str(tmp / "hfhub"),
    U2NET_HOME=str(tmp / "u2net"),
    USERPROFILE=str(tmp / "home"),
    HOME=str(tmp / "home"),
)

from app import model_store as ms  # noqa: E402


def make(root: Path, files) -> None:
    for f in files:
        p = root / f
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"x")


def install_large_models(folder: Path) -> None:
    make(folder / "hy3dgen_models" / ms.SHAPE_DIR, ms.SHAPE_FILES)
    make(folder / "hub" / ms.HY_REPO / "snapshots" / "abc", ms.PAINT_FILES)
    make(folder / "hub" / ms.DINO_REPO / "snapshots" / "abc", ms.DINO_FILES)


def found(backend: Path) -> set:
    return {m["key"] for m in ms.status(backend)["models"] if m["found"]}


first, second = tmp / "first copy" / "backend", tmp / "second copy" / "backend"
first.mkdir(parents=True)
second.mkdir(parents=True)

# a brand new PC: everything goes to the shared folder
assert ms.models_dir(second) == (ms.user_data_dir() / "models", "new")
assert found(second) == set()
assert ms.status(second)["missing_gb"] > 20

# a half-downloaded model does not count
make(first / ".hf_cache" / "hy3dgen_models" / ms.SHAPE_DIR, ["config.yaml"])
assert found(first) == set()

# one copy has the models; running it records the folder, and another copy then reuses them
install_large_models(first / ".hf_cache")
assert found(first) == {"shape", "paint", "dino"}
assert found(second) == set(), "nothing recorded yet"
ms.remember(first)
assert found(second) == {"shape", "paint", "dino"}
assert ms.models_dir(second) == ((first / ".hf_cache").resolve(), "saved")

# pointing at an older copy's folder by hand works from several starting points
os.remove(ms.settings_path())
for pick in (first.parent, first, first / ".hf_cache", first / ".hf_cache" / "hub"):
    assert ms.resolve_chosen(pick) == first / ".hf_cache", pick
assert ms.resolve_chosen(second.parent) is None
assert ms.main(["model_store.py", "set-dir", str(second), str(first.parent)]) == 0
assert found(second) == {"shape", "paint", "dino"}
assert ms.main(["model_store.py", "set-dir", str(second), str(tmp / "nowhere")]) == 1

# SDXL Turbo already in the normal Hugging Face cache is found too
make(ms.default_hf_hub() / ms.SDXL_REPO / "snapshots" / "abc", ms.SDXL_FILES)
assert "sdxl" in found(second)

# the user's own image model
assert ms.image_model() is None
ms.save_settings(image_model={"source": "  org/model ", "steps": 999, "guidance": "nonsense"})
assert ms.image_model() == {"source": "org/model", "steps": 100, "guidance": 6.0}
ms.save_settings(image_model={"source": ""})
assert ms.image_model() is None


def checkpoint(name: str, keys) -> Path:
    header = json.dumps({k: {} for k in keys}).encode()
    p = tmp / name
    p.write_bytes(struct.pack("<Q", len(header)) + header)
    return p


def rejected(fn, *args) -> bool:
    try:
        fn(*args)
    except ValueError:
        return True
    return False


assert ms.checkpoint_family(checkpoint("xl.safetensors", ["conditioner.embedders.1.model.x"])) == "sdxl"
assert ms.checkpoint_family(checkpoint("15.safetensors", ["cond_stage_model.a", "model.diffusion_model.b"])) == "sd"
assert rejected(ms.checkpoint_family, checkpoint("lora.safetensors", ["lora_unet_a"]))
(tmp / "old.ckpt").write_bytes(b"x")
assert rejected(ms.describe_source, str(tmp / "old.ckpt"))
assert rejected(ms.describe_source, str(tmp / "missing" / "model.safetensors"))
assert ms.describe_source("stabilityai/stable-diffusion-xl-base-1.0") == "repo"
ok = {"_class_name": "StableDiffusionXLPipeline", "unet": ["diffusers", "UNet2DConditionModel"], "feature_extractor": [None, None]}
ms.check_pipeline_index(ok)
assert rejected(ms.check_pipeline_index, {**ok, "unet": ["my_module", "Evil"]})
assert rejected(ms.check_pipeline_index, {**ok, "_class_name": "FluxPipeline"})

assert ms.main(["model_store.py", "set-image", str(tmp / "old.ckpt")]) == 1
assert ms.main(["model_store.py", "set-image", str(tmp / "xl.safetensors"), "30", "5.5"]) == 0
assert ms.image_model() == {"source": str(tmp / "xl.safetensors"), "steps": 30, "guidance": 5.5}
assert ms.main(["model_store.py", "set-image", ""]) == 0 and ms.image_model() is None

print("PASS")
