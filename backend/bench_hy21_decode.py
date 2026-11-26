"""Bench: where do the 5-step shape generations spend time, and do chunk size / FlashVDM help on 8GB?
Run with .venv-hy21 (stop the app server first)."""
import os, sys, time
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "vendor", "Hunyuan3D-2.1", "hy3dshape"))
os.environ.setdefault("HY3DGEN_MODELS", os.path.join(os.path.dirname(__file__), ".hf_cache", "hy3dgen_models"))
import numpy as np, torch, trimesh
torch.backends.cuda.enable_flash_sdp(False); torch.backends.cuda.enable_mem_efficient_sdp(True); torch.backends.cuda.enable_math_sdp(True)
from PIL import Image
from hy3dshape.pipelines import Hunyuan3DDiTFlowMatchingPipeline, export_to_trimesh
from hy3dshape.rembg import BackgroundRemover

img = BackgroundRemover()(Image.open("vendor/Hunyuan3D-2.1/assets/example_images/004.png").convert("RGB"))
pipe = Hunyuan3DDiTFlowMatchingPipeline.from_pretrained("tencent/Hunyuan3D-2.1", subfolder="hunyuan3d-dit-v2-1", use_safetensors=False, device="cuda")
print("loaded, VRAM", torch.cuda.memory_allocated() / 1e9, flush=True)
ref = None

def run(tag, steps=5, **kw):
    torch.cuda.reset_peak_memory_stats(); torch.cuda.synchronize()
    t = time.time()
    out = pipe(image=img, num_inference_steps=steps, guidance_scale=5.0, generator=torch.Generator().manual_seed(1234), output_type="mesh", enable_pbar=False, **kw)
    torch.cuda.synchronize(); dt = time.time() - t
    m = export_to_trimesh(out)[0]
    m.export(f"outputs/bench_{tag.split()[0]}.glb")
    global ref
    dev = ""
    if ref is None:
        ref = m
    else:
        p, d, _ = trimesh.proximity.closest_point(ref, m.sample(5000))
        dev = f"mean dev vs baseline {d.mean()/ref.scale*100:.3f}% max {d.max()/ref.scale*100:.2f}%"
    print(f"[{tag}] {dt:.0f}s total, peak {torch.cuda.max_memory_allocated()/1e9:.2f}GB, faces {len(m.faces):,}, watertight {m.is_watertight} {dev}", flush=True)

from accelerate import cpu_offload_with_hook
hook = None
for name in ("conditioner", "model", "vae"):
    mod = getattr(pipe, name); mod.to("cpu")
    _, hook = cpu_offload_with_hook(mod, "cuda", prev_module_hook=hook)
torch.cuda.empty_cache()
print("offload on, VRAM", torch.cuda.memory_allocated()/1e9, flush=True)
print("offload enabled", flush=True)
pipe.enable_flashvdm(replace_vae=False)
for st in (15, 30):
    run(f"fvdm{st} steps{st}", steps=st, octree_resolution=256, num_chunks=2000)
run("fvdm30oct384 steps30", steps=30, octree_resolution=384, num_chunks=2000)
