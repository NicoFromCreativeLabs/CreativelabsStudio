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
# an older version that never recorded its folder is still found when it sits next to the new copy
assert ms.models_dir(second) == ((first / ".hf_cache").resolve(), "another copy")
assert found(second) == {"shape", "paint", "dino"}
far = tmp / "elsewhere" / "deeper" / "still deeper" / "copy" / "backend"
far.mkdir(parents=True)
assert found(far) == set(), "too far away to be noticed, and nothing recorded yet"
ms.remember(first)
assert found(far) == {"shape", "paint", "dino"}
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

# models that another tool put in the normal Hugging Face cache, in the layout huggingface_hub uses
os.remove(ms.settings_path())
snap = lambda repo: ms.default_hf_hub() / repo / "snapshots" / "def"
make(snap(ms.HY_REPO), [f"hunyuan3d-dit-v2-1/{f}" for f in ms.SHAPE_FILES])
empty = tmp / "empty"
assert ms.shape_source(empty) == str(snap(ms.HY_REPO))
assert ms.find_shape(empty) == snap(ms.HY_REPO) / "hunyuan3d-dit-v2-1"
assert "shape" in found(far)
# paint and DINOv2 may live in different caches; neither is downloaded again
make(empty / "hub" / ms.HY_REPO / "snapshots" / "abc", ms.PAINT_FILES)
make(snap(ms.DINO_REPO), ms.DINO_FILES)
assert ms.paint_hub(empty) == empty / "hub"
assert ms.dino_source(empty) == str(snap(ms.DINO_REPO))
assert ms.paint_hub(tmp / "nothing") == tmp / "nothing" / "hub"

# the desktop shortcut of an earlier install leads to its models, however deep it is (Windows shortcuts)
if os.name == "nt":
    old = tmp / "x" / "y" / "z" / "old app"
    install_large_models(old / "backend" / ".hf_cache")
    link = tmp / "home" / "Desktop" / "CreativelabsStudio.lnk"
    link.parent.mkdir(parents=True, exist_ok=True)
    target = str(old.resolve() / "CreativelabsStudio.bat")
    for encoding in ("latin-1", "utf-16-le"):
        link.write_bytes(b"L\0\0\0" + b"\1" * 72 + target.encode(encoding) + b"\0\0")
        assert old.resolve() / "backend" / ".hf_cache" in ms.other_copies(far), encoding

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
