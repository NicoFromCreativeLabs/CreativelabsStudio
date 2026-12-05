"""Pluggable mesh-generation backends.

`get_pipeline()` picks an implementation based on the MESH_BACKEND env var so the
rest of the app never cares which one is active:

- "placeholder" (default): no ML deps, no GPU, no weights. Turns a prompt into a
  deterministic procedural shape so the whole app (queue, IPC, viewer) can be
  built and tested before any multi-GB model download happens.
- "triposr": real image-to-3D generation via TripoSR (MIT). Requires the
  `gpu` extra requirements and downloaded weights (see backend/README.md).
- "hy21": Hunyuan3D-2.1 shape (geometry only, much cleaner meshes than sf3d);
  must run from backend/.venv-hy21. See Hunyuan21Pipeline.
- "sf3d": real image-to-3D generation via Stable Fast 3D, TripoSR's own
  successor from Stability AI — native UV texture + PBR materials + real
  remeshing instead of TripoSR's vertex colors and raw marching-cubes soup.
  Gated on Hugging Face (Stability AI Community License); requires
  `huggingface-cli login` with an account that has requested access.

Generation is split into three stages so the app can offer creative direction
and a refine pass instead of one opaque prompt-to-mesh call:

1. generate_image  — fast, rerollable, takes a negative prompt. This is where
   the user steers the result before paying the cost of 3D reconstruction.
2. image_to_mesh   — the expensive step. Also returns an opaque `latent`
   object that step 3 can reuse.
3. refine_mesh      — re-runs surface extraction at a higher resolution from
   the *same* latent, without repeating the encoder pass.
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
from abc import ABC, abstractmethod
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np
import trimesh
from PIL import Image

from . import model_store

VENDOR_DIR = Path(__file__).resolve().parent.parent / "vendor" / "TripoSR"
SF3D_VENDOR_DIR = Path(__file__).resolve().parent.parent / "vendor" / "stable-fast-3d"
HY21_VENDOR_DIR = Path(__file__).resolve().parent.parent / "vendor" / "Hunyuan3D-2.1" / "hy3dshape"
BACKEND_DIR = Path(__file__).resolve().parent.parent


def normalize_mesh(mesh: trimesh.Trimesh, target_size: float = 1.6) -> trimesh.Trimesh:
    """Scale to a consistent size and rest it on the ground plane (y=0), centered
    in x/z. Every backend's raw output uses whatever scale/origin its own model
    space happens to produce; the viewer and export should look consistent
    regardless of which backend or prompt produced the mesh.
    """
    bounds = mesh.bounds
    extent = bounds[1] - bounds[0]
    largest = max(float(extent.max()), 1e-6)
    mesh.apply_scale(target_size / largest)

    bounds = mesh.bounds
    center_x = (bounds[0][0] + bounds[1][0]) / 2
    center_z = (bounds[0][2] + bounds[1][2]) / 2
    mesh.apply_translation([-center_x, -bounds[0][1], -center_z])
    return mesh


def remove_floating_debris(mesh: trimesh.Trimesh, min_component_ratio: float = 0.05) -> trimesh.Trimesh:
    """Drop small disconnected geometry islands.

    Marching cubes over a NeRF density field routinely produces small floating
    blobs in areas the model was uncertain about (e.g. a stretcher bar the
    input photo never showed clearly) — disconnected from the object's main
    surface entirely. Keep the largest component plus anything at least
    `min_component_ratio` of its size (to avoid discarding legitimately
    separate parts like wheels), and drop the rest.
    """
    components = mesh.split(only_watertight=False)
    if len(components) <= 1:
        return mesh
    components = sorted(components, key=lambda c: len(c.faces), reverse=True)
    threshold = len(components[0].faces) * min_component_ratio
    keep = [c for c in components if len(c.faces) >= threshold]
    return trimesh.util.concatenate(keep)


def simplify_mesh(mesh: trimesh.Trimesh, target_ratio: float = 0.5, min_faces: int = 4000) -> trimesh.Trimesh:
    """Quadric edge-collapse decimation.

    Marching cubes emits a dense, uniform triangle soup with far more faces
    than the shape needs — nowhere near clean retopology (that's quad-based
    and a much bigger undertaking), but this trims redundant density into a
    lighter mesh that isn't wasteful to export/import downstream.
    """
    target = max(min_faces, int(len(mesh.faces) * target_ratio))
    if target >= len(mesh.faces):
        return mesh
    try:
        return mesh.simplify_quadric_decimation(face_count=target)
    except Exception:
        return mesh


class MeshPipeline(ABC):
    @abstractmethod
    def generate_image(
        self,
        prompt: str,
        negative_prompt: str | None,
        seed: int | None,
        on_progress: Callable[[str, float], None],
    ) -> Image.Image: ...

    @abstractmethod
    def preprocess_image(
        self,
        image: Image.Image,
        on_progress: Callable[[str, float], None],
    ) -> Image.Image:
        """Background removal / framing for a user-supplied image, matching
        whatever generate_image does to its own SDXL output before handing it
        to image_to_mesh. Used by the "upload your own photo" path so it gets
        the same treatment as an AI-generated concept image."""
        ...

    @abstractmethod
    def refine_image(
        self,
        image: Image.Image,
        prompt: str,
        negative_prompt: str | None,
        strength: float,
        seed: int | None,
        on_progress: Callable[[str, float], None],
    ) -> Image.Image:
        """Iterative art-direction pass: img2img on the *current* concept
        image (not from scratch) using `prompt` as follow-up direction and
        `strength` (0-1) controlling how much changes vs. stays. Lets the
        user steer/improve one concept across several passes before paying
        for 3D reconstruction, instead of only being able to reroll from
        scratch each time."""
        ...

    @abstractmethod
    def image_to_mesh(
        self,
        image: Image.Image,
        resolution: int,
        on_progress: Callable[[str, float], None],
        remesh: str = "none",
        vertex_count: int = -1,
    ) -> tuple[trimesh.Trimesh, Any]:
        """Returns (mesh, latent). `latent` is opaque and only meaningful to
        this same pipeline's refine_mesh. `remesh`/`vertex_count` are
        sf3d-specific (triangle/quad remeshing); other backends accept and
        ignore them."""
        ...

    @abstractmethod
    def refine_mesh(
        self,
        latent: Any,
        resolution: int,
        on_progress: Callable[[str, float], None],
        remesh: str = "none",
        vertex_count: int = -1,
    ) -> trimesh.Trimesh: ...


    def texture_mesh(
        self,
        mesh_path: Path,
        image_path: Path,
        work_dir: Path,
        on_progress: Callable[[str, float], None],
        reference_views: dict[int, Path] | None = None,
    ) -> trimesh.Trimesh:
        """Paint PBR textures onto an existing untextured mesh from the concept image."""
        raise NotImplementedError("this backend does not support a separate texturing step")


class PlaceholderPipeline(MeshPipeline):
    """Deterministic procedural mesh so the pipeline is testable with zero ML deps."""

    def generate_image(
        self,
        prompt: str,
        negative_prompt: str | None,
        seed: int | None,
        on_progress: Callable[[str, float], None],
    ) -> Image.Image:
        on_progress("seeding", 0.2)
        digest = hashlib.sha256(f"{prompt}:{negative_prompt or ''}:{seed or 0}".encode()).digest()
        rng = np.random.default_rng(int.from_bytes(digest[:8], "little"))

        on_progress("rendering placeholder image", 0.6)
        color = rng.integers(60, 255, size=3)
        arr = np.tile(color, (512, 512, 1)).astype(np.uint8)
        return Image.fromarray(arr)

    def refine_image(
        self,
        image: Image.Image,
        prompt: str,
        negative_prompt: str | None,
        strength: float,
        seed: int | None,
        on_progress: Callable[[str, float], None],
    ) -> Image.Image:
        on_progress("refining placeholder image", 0.5)
        digest = hashlib.sha256(f"{prompt}:{negative_prompt or ''}:{strength}:{seed or 0}".encode()).digest()
        rng = np.random.default_rng(int.from_bytes(digest[:8], "little"))
        color = rng.integers(60, 255, size=3)
        arr = np.tile(color, (512, 512, 1)).astype(np.uint8)
        return Image.fromarray(arr)

    def preprocess_image(
        self,
        image: Image.Image,
        on_progress: Callable[[str, float], None],
    ) -> Image.Image:
        on_progress("preprocessing", 0.5)
        return image

    def image_to_mesh(
        self,
        image: Image.Image,
        resolution: int,
        on_progress: Callable[[str, float], None],
        remesh: str = "none",
        vertex_count: int = -1,
    ) -> tuple[trimesh.Trimesh, Any]:
        digest = hashlib.sha256(np.array(image).tobytes()).digest()
        mesh = self._shape_from_digest(digest, resolution, on_progress)
        return mesh, digest

    def refine_mesh(
        self,
        latent: Any,
        resolution: int,
        on_progress: Callable[[str, float], None],
        remesh: str = "none",
        vertex_count: int = -1,
    ) -> trimesh.Trimesh:
        return self._shape_from_digest(latent, resolution, on_progress)

    @staticmethod
    def _simulate(on_progress, steps) -> None:
        """PLACEHOLDER_SLOW=1: replay a realistic stage timeline so the progress UI can be tested without a GPU."""
        import time

        for label, frac, secs in steps:
            on_progress(label, frac)
            time.sleep(secs)

    def _shape_from_digest(self, digest: bytes, resolution: int, on_progress) -> trimesh.Trimesh:
        rng = np.random.default_rng(int.from_bytes(digest[:8], "little"))
        if os.environ.get("PLACEHOLDER_SLOW"):
            self._simulate(
                on_progress,
                [("loading shape model (first run takes a minute)", 0.1, 3)]
                + [(f"denoising {i}/15", 0.2 + 0.5 * i / 15, 1.2) for i in range(1, 15)]
                + [("extracting surface (can take a minute)", 0.72, 7), ("cleaning geometry", 0.88, 2), ("finalizing", 0.95, 1)],
            )

        on_progress("shaping", 0.4)
        subdivisions = 2 if resolution < 300 else 4
        base = trimesh.creation.icosphere(subdivisions=subdivisions, radius=1.0)
        noise = rng.normal(0, 0.08, size=base.vertices.shape[0])
        direction = base.vertices / np.linalg.norm(base.vertices, axis=1, keepdims=True)
        base.vertices += direction * noise[:, None]

        on_progress("coloring", 0.8)
        color = rng.integers(60, 255, size=3)
        base.visual.vertex_colors = np.tile([*color, 255], (base.vertices.shape[0], 1))

        on_progress("finalizing", 0.95)
        return base


class TripoSRPipeline(MeshPipeline):
    """Text -> image (SDXL Turbo) -> mesh (TripoSR), both running locally.

    Both model handles are cached at class level so repeated jobs reuse the
    already-loaded weights instead of reloading them from disk each time.
    SDXL Turbo uses model-CPU-offload since running both models resident at
    full VRAM would exceed an 8GB card; TripoSR's weights are small enough
    (~1.5GB) to stay resident on the GPU across jobs.
    """

    _sdxl = None
    _sdxl_img2img = None
    _tsr = None
    _rembg_session = None

    def __init__(self) -> None:
        import torch

        if not VENDOR_DIR.exists():
            raise RuntimeError(
                f"TripoSR source not found at {VENDOR_DIR}. Clone it with:\n"
                "  git clone https://github.com/VAST-AI-Research/TripoSR vendor/TripoSR"
            )
        if str(VENDOR_DIR) not in sys.path:
            sys.path.insert(0, str(VENDOR_DIR))

        self.device = "cuda" if torch.cuda.is_available() else "cpu"

    def _load_sdxl(self):
        if TripoSRPipeline._sdxl is None:
            import torch
            from diffusers import AutoPipelineForText2Image

            pipe = AutoPipelineForText2Image.from_pretrained(
                "stabilityai/sdxl-turbo",
                torch_dtype=torch.float16 if self.device == "cuda" else torch.float32,
                variant="fp16" if self.device == "cuda" else None,
            )
            if self.device == "cuda":
                pipe.enable_model_cpu_offload()
            else:
                pipe.to(self.device)
            TripoSRPipeline._sdxl = pipe
        return TripoSRPipeline._sdxl

    def _load_sdxl_img2img(self):
        # Wraps the already-loaded text2img weights in the img2img pipeline
        # class — from_pipe() shares the UNet/VAE/text-encoders in memory, so
        # this costs no extra download or VRAM beyond the text2img pipe.
        if TripoSRPipeline._sdxl_img2img is None:
            from diffusers import AutoPipelineForImage2Image

            TripoSRPipeline._sdxl_img2img = AutoPipelineForImage2Image.from_pipe(self._load_sdxl())
        return TripoSRPipeline._sdxl_img2img

    def _load_tsr(self):
        if TripoSRPipeline._tsr is None:
            from tsr.system import TSR

            model = TSR.from_pretrained(
                "stabilityai/TripoSR",
                config_name="config.yaml",
                weight_name="model.ckpt",
            )
            model.renderer.set_chunk_size(8192)
            model.to(self.device)
            TripoSRPipeline._tsr = model
        return TripoSRPipeline._tsr

    def generate_image(
        self,
        prompt: str,
        negative_prompt: str | None,
        seed: int | None,
        on_progress: Callable[[str, float], None],
    ) -> Image.Image:
        import torch

        on_progress("loading text-to-image model", 0.1)
        sdxl = self._load_sdxl()

        on_progress("generating image", 0.3)
        generator = torch.Generator(device=self.device)
        if seed is not None:
            generator = generator.manual_seed(seed)

        # SDXL Turbo is distilled for CFG-free 1-4 step sampling: guidance_scale
        # must stay at 0 for the fast/no-negative-prompt path. A negative prompt
        # only has an effect once some classifier-free guidance is enabled, which
        # costs a couple of extra steps.
        has_negative = bool(negative_prompt and negative_prompt.strip())
        kwargs: dict[str, Any] = dict(
            prompt=prompt,
            num_inference_steps=4 if has_negative else 2,
            guidance_scale=1.5 if has_negative else 0.0,
            generator=generator,
        )
        if has_negative:
            kwargs["negative_prompt"] = negative_prompt
        image = sdxl(**kwargs).images[0]

        return self.preprocess_image(image, on_progress)

    def refine_image(
        self,
        image: Image.Image,
        prompt: str,
        negative_prompt: str | None,
        strength: float,
        seed: int | None,
        on_progress: Callable[[str, float], None],
    ) -> Image.Image:
        import torch

        on_progress("loading image editor", 0.1)
        pipe = self._load_sdxl_img2img()

        on_progress("applying direction", 0.3)
        generator = torch.Generator(device=self.device)
        if seed is not None:
            generator = generator.manual_seed(seed)

        # img2img on a flattened RGB frame of the current (already background-
        # removed) concept image — the alpha channel isn't meaningful input to
        # the UNet, and background removal is re-applied below regardless.
        base = image.convert("RGB")

        has_negative = bool(negative_prompt and negative_prompt.strip())
        steps = 4
        kwargs: dict[str, Any] = dict(
            prompt=prompt,
            image=base,
            strength=strength,
            num_inference_steps=steps,
            guidance_scale=1.5 if has_negative else 0.0,
            generator=generator,
        )
        if has_negative:
            kwargs["negative_prompt"] = negative_prompt
        result = pipe(**kwargs).images[0]

        return self.preprocess_image(result, on_progress)

    def preprocess_image(
        self,
        image: Image.Image,
        on_progress: Callable[[str, float], None],
    ) -> Image.Image:
        import rembg
        from tsr.utils import remove_background, resize_foreground

        on_progress("removing background", 0.75)
        if TripoSRPipeline._rembg_session is None:
            TripoSRPipeline._rembg_session = rembg.new_session()
        image = remove_background(image.convert("RGB"), TripoSRPipeline._rembg_session)
        image = resize_foreground(image, 0.85)
        image_arr = np.array(image).astype(np.float32) / 255.0
        image_arr = image_arr[:, :, :3] * image_arr[:, :, 3:4] + (1 - image_arr[:, :, 3:4]) * 0.5
        image = Image.fromarray((image_arr * 255.0).astype(np.uint8))

        on_progress("finalizing image", 0.95)
        return image

    def image_to_mesh(
        self,
        image: Image.Image,
        resolution: int,
        on_progress: Callable[[str, float], None],
        remesh: str = "none",
        vertex_count: int = -1,
    ) -> tuple[trimesh.Trimesh, Any]:
        import torch

        on_progress("loading mesh model", 0.1)
        model = self._load_tsr()

        on_progress("encoding image", 0.3)
        with torch.no_grad():
            scene_codes = model([image], device=self.device)

        mesh = self._extract(model, scene_codes, resolution, on_progress, vertex_count)
        return mesh, scene_codes

    def refine_mesh(
        self,
        latent: Any,
        resolution: int,
        on_progress: Callable[[str, float], None],
        remesh: str = "none",
        vertex_count: int = -1,
    ) -> trimesh.Trimesh:
        model = self._load_tsr()
        return self._extract(model, latent, resolution, on_progress, vertex_count)

    def _extract(self, model, scene_codes, resolution: int, on_progress, vertex_count: int = -1) -> trimesh.Trimesh:
        on_progress("extracting mesh", 0.5)
        # has_vertex_color=False: we bake a real UV texture below instead. Vertex
        # colors interpolate per-triangle, which looks visibly smeared/streaky on
        # anything with large flat faces (e.g. car body panels) since a marching
        # cubes mesh doesn't have nearly enough vertices to carry that detail.
        meshes = model.extract_mesh(scene_codes, has_vertex_color=False, resolution=resolution)
        mesh = meshes[0]

        on_progress("cleaning geometry", 0.55)
        mesh = remove_floating_debris(mesh)
        # TripoSR has no real remeshing (that's what pushed sf3d ahead); a
        # user-requested vertex_count just tightens the decimation target
        # instead of the default ~50% reduction.
        if vertex_count > 0:
            mesh = simplify_mesh(mesh, target_ratio=0.0, min_faces=vertex_count)
        else:
            mesh = simplify_mesh(mesh)

        on_progress("baking texture", 0.7)
        # Texture resolution scales with mesh resolution so a refine pass sharpens
        # both geometry and texture together.
        texture_resolution = min(2048, resolution * 4)
        mesh = self._bake_texture(model, mesh, scene_codes, texture_resolution)

        on_progress("fixing orientation", 0.9)
        # TripoSR's native frame is right-handed with x=back, y=right, z=up
        # (see tsr/utils.py:to_gradio_3d_orientation, which its own CLI export
        # path never calls). Rotate into the Y-up, -Z-forward convention every
        # glTF viewer (including our three.js one) expects. This must happen
        # *after* baking: the bake queries the NeRF color field using raw vertex
        # positions, which only line up with the model's native (pre-rotation)
        # coordinate frame.
        mesh.apply_transform(trimesh.transformations.rotation_matrix(-np.pi / 2, [1, 0, 0]))
        mesh.apply_transform(trimesh.transformations.rotation_matrix(np.pi / 2, [0, 1, 0]))

        on_progress("finalizing", 0.95)
        return mesh

    def _bake_texture(self, model, mesh: trimesh.Trimesh, scene_codes, texture_resolution: int) -> trimesh.Trimesh:
        import torch
        from tsr.bake_texture import make_atlas, rasterize_position_atlas

        texture_padding = round(max(2, texture_resolution / 256))
        atlas = make_atlas(mesh, texture_resolution, texture_padding)
        positions_texture = rasterize_position_atlas(
            mesh, atlas["vmapping"], atlas["indices"], atlas["uvs"], texture_resolution, texture_padding
        )

        # tsr/bake_texture.py's own positions_to_colors assumes a CPU model; ours
        # runs on CUDA, so query_triplane needs positions on the same device.
        device = next(model.parameters()).device
        positions = torch.tensor(positions_texture.reshape(-1, 4)[:, :-1], dtype=torch.float32, device=device)
        with torch.no_grad():
            queried = model.renderer.query_triplane(model.decoder, positions, scene_codes[0])
        rgb = queried["color"].detach().cpu().numpy().reshape(-1, 3)
        alpha = positions_texture.reshape(-1, 4)[:, -1]
        rgba = np.concatenate([rgb, alpha[:, None]], axis=1)
        rgba[alpha == 0.0] = 0.0
        colors_texture = rgba.reshape(texture_resolution, texture_resolution, 4)

        texture_image = Image.fromarray(
            (np.clip(colors_texture[:, :, :3], 0, 1) * 255).astype(np.uint8)
        ).transpose(Image.FLIP_TOP_BOTTOM)

        material = trimesh.visual.material.PBRMaterial(
            baseColorTexture=texture_image,
            metallicFactor=0.0,
            roughnessFactor=1.0,
        )
        visual = trimesh.visual.TextureVisuals(uv=atlas["uvs"], material=material)
        # process=False: xatlas already emitted one vertex per UV-chart corner
        # (vmapping duplicates shared positions across seams), so trimesh must
        # not merge "duplicate" vertices back together or the UVs break.
        return trimesh.Trimesh(
            vertices=mesh.vertices[atlas["vmapping"]],
            faces=atlas["indices"].reshape(-1, 3),
            visual=visual,
            process=False,
        )


class SF3DPipeline(MeshPipeline):
    """Text -> image (SDXL Turbo) -> mesh (Stable Fast 3D), both running locally.

    SF3D is Stability AI's own successor to TripoSR: similar ~6GB VRAM budget
    and single-image feed-forward speed, but with native UV texture baking
    and PBR material prediction (metallic/roughness) instead of vertex
    colors, plus a real remeshing step (triangle/quad, via
    `pynanoinstantmeshes`) instead of raw marching-cubes triangle soup. Gated
    on Hugging Face under the Stability AI Community License (free under
    $1M/year revenue) — requires `huggingface-cli login` with an account
    that has requested access.

    Unlike TripoSR, `run_image()` doesn't expose a separate
    encode/decode split, so refine here just re-runs the (fast, by design)
    full call on the same preprocessed image at a higher bake resolution
    with quad remeshing, rather than reusing a cached latent.
    """

    _sdxl = None
    _sdxl_img2img = None
    _sf3d = None
    _rembg_session = None

    def __init__(self) -> None:
        import torch

        if not SF3D_VENDOR_DIR.exists():
            raise RuntimeError(
                f"Stable Fast 3D source not found at {SF3D_VENDOR_DIR}. Clone it with:\n"
                "  git clone https://github.com/Stability-AI/stable-fast-3d vendor/stable-fast-3d"
            )
        if str(SF3D_VENDOR_DIR) not in sys.path:
            sys.path.insert(0, str(SF3D_VENDOR_DIR))

        self.device = "cuda" if torch.cuda.is_available() else "cpu"

    def _load_sdxl(self):
        if SF3DPipeline._sdxl is None:
            import torch
            from diffusers import AutoPipelineForText2Image

            pipe = AutoPipelineForText2Image.from_pretrained(
                "stabilityai/sdxl-turbo",
                torch_dtype=torch.float16 if self.device == "cuda" else torch.float32,
                variant="fp16" if self.device == "cuda" else None,
            )
            if self.device == "cuda":
                pipe.enable_model_cpu_offload()
            else:
                pipe.to(self.device)
            SF3DPipeline._sdxl = pipe
        return SF3DPipeline._sdxl

    def _load_sdxl_img2img(self):
        # Wraps the already-loaded text2img weights in the img2img pipeline
        # class — from_pipe() shares the UNet/VAE/text-encoders in memory, so
        # this costs no extra download or VRAM beyond the text2img pipe.
        if SF3DPipeline._sdxl_img2img is None:
            from diffusers import AutoPipelineForImage2Image

            SF3DPipeline._sdxl_img2img = AutoPipelineForImage2Image.from_pipe(self._load_sdxl())
        return SF3DPipeline._sdxl_img2img

    def _load_sf3d(self):
        if SF3DPipeline._sf3d is None:
            from sf3d.system import SF3D

            model = SF3D.from_pretrained(
                "stabilityai/stable-fast-3d",
                config_name="config.yaml",
                weight_name="model.safetensors",
            )
            model.to(self.device)
            model.eval()
            SF3DPipeline._sf3d = model
        return SF3DPipeline._sf3d

    def generate_image(
        self,
        prompt: str,
        negative_prompt: str | None,
        seed: int | None,
        on_progress: Callable[[str, float], None],
    ) -> Image.Image:
        import rembg
        import torch
        from sf3d.utils import remove_background, resize_foreground

        on_progress("loading text-to-image model", 0.1)
        sdxl = self._load_sdxl()

        on_progress("generating image", 0.3)
        generator = torch.Generator(device=self.device)
        if seed is not None:
            generator = generator.manual_seed(seed)

        has_negative = bool(negative_prompt and negative_prompt.strip())
        kwargs: dict[str, Any] = dict(
            prompt=prompt,
            num_inference_steps=4 if has_negative else 2,
            guidance_scale=1.5 if has_negative else 0.0,
            generator=generator,
        )
        if has_negative:
            kwargs["negative_prompt"] = negative_prompt
        image = sdxl(**kwargs).images[0]

        return self.preprocess_image(image, on_progress)

    def refine_image(
        self,
        image: Image.Image,
        prompt: str,
        negative_prompt: str | None,
        strength: float,
        seed: int | None,
        on_progress: Callable[[str, float], None],
    ) -> Image.Image:
        import torch

        on_progress("loading image editor", 0.1)
        pipe = self._load_sdxl_img2img()

        on_progress("applying direction", 0.3)
        generator = torch.Generator(device=self.device)
        if seed is not None:
            generator = generator.manual_seed(seed)

        # img2img on a flattened RGB frame of the current (already background-
        # removed) concept image — the alpha channel isn't meaningful input to
        # the UNet, and background removal is re-applied below regardless.
        base = image.convert("RGB")

        has_negative = bool(negative_prompt and negative_prompt.strip())
        kwargs: dict[str, Any] = dict(
            prompt=prompt,
            image=base,
            strength=strength,
            num_inference_steps=4,
            guidance_scale=1.5 if has_negative else 0.0,
            generator=generator,
        )
        if has_negative:
            kwargs["negative_prompt"] = negative_prompt
        result = pipe(**kwargs).images[0]

        return self.preprocess_image(result, on_progress)

    def preprocess_image(
        self,
        image: Image.Image,
        on_progress: Callable[[str, float], None],
    ) -> Image.Image:
        import rembg
        from sf3d.utils import remove_background, resize_foreground

        on_progress("removing background", 0.75)
        if SF3DPipeline._rembg_session is None:
            SF3DPipeline._rembg_session = rembg.new_session()
        # SF3D wants the raw RGBA cutout (it derives its own foreground mask
        # from the alpha channel) rather than composited onto a flat
        # background like TripoSR's preprocessing does.
        image = remove_background(image.convert("RGBA"), SF3DPipeline._rembg_session)
        image = resize_foreground(image, 0.85)

        on_progress("finalizing image", 0.95)
        return image

    def image_to_mesh(
        self,
        image: Image.Image,
        resolution: int,
        on_progress: Callable[[str, float], None],
        remesh: str = "triangle",
        vertex_count: int = -1,
    ) -> tuple[trimesh.Trimesh, Any]:
        mesh = self._run(image, resolution, remesh, vertex_count, on_progress)
        # The preprocessed image *is* the "latent" here — refine just re-runs
        # the (fast) full pipeline on it rather than resuming from a cached
        # intermediate tensor. See class docstring.
        return mesh, image

    def refine_mesh(
        self,
        latent: Any,
        resolution: int,
        on_progress: Callable[[str, float], None],
        remesh: str = "quad",
        vertex_count: int = -1,
    ) -> trimesh.Trimesh:
        image: Image.Image = latent
        return self._run(image, resolution, remesh, vertex_count, on_progress)

    # Empirically bisected on an 8GB card: remesh="none" leaves SF3D's raw,
    # unremeshed mesh (far more vertices than triangle/quad output) to go
    # through UV unwrapping + texture baking as-is. At bake_resolution=512
    # this is fine; at 1024 it silently kills the whole Python process (a
    # hard CUDA OOM, not a catchable exception — no traceback, VRAM just
    # drops to baseline). Clamping protects against a real crash rather than
    # a mere slowdown.
    NONE_REMESH_MAX_RESOLUTION = 512

    def _run(self, image: Image.Image, resolution: int, remesh: str, vertex_count: int, on_progress) -> trimesh.Trimesh:
        import torch
        from contextlib import nullcontext

        if remesh == "none" and resolution > self.NONE_REMESH_MAX_RESOLUTION:
            resolution = self.NONE_REMESH_MAX_RESOLUTION
            on_progress(f"capping texture resolution to {resolution} (no remesh = much denser mesh)", 0.15)

        on_progress("loading mesh model", 0.3)
        model = self._load_sf3d()

        on_progress("running mesh generation", 0.5)
        autocast = (
            torch.autocast(device_type=self.device, dtype=torch.bfloat16)
            if self.device == "cuda"
            else nullcontext()
        )
        with torch.no_grad(), autocast:
            mesh, _ = model.run_image(
                [image],
                bake_resolution=resolution,
                remesh=remesh,
                vertex_count=vertex_count,
            )
        mesh = mesh[0] if isinstance(mesh, list) else mesh

        on_progress("finalizing", 0.95)
        return mesh


def image_settings(has_negative: bool, default_steps: int) -> tuple[int, float]:
    """(steps, guidance) for the active image model. SDXL Turbo needs very few steps and almost no guidance."""
    custom = model_store.image_model()
    if custom:
        return custom["steps"], custom["guidance"]
    return default_steps, 1.5 if has_negative else 0.0


def load_image_model(source: str, device: str):
    """A diffusers text-to-image pipeline. "" is SDXL Turbo; otherwise the user's .safetensors checkpoint,
    diffusers folder or Hugging Face repo id. Only safetensors weights and stock pipeline code are loaded."""
    import torch
    from diffusers import AutoPipelineForText2Image

    dtype = torch.float16 if device == "cuda" else torch.float32
    if not source:
        return AutoPipelineForText2Image.from_pretrained(
            "stabilityai/sdxl-turbo", torch_dtype=dtype, variant="fp16" if device == "cuda" else None
        )
    kind = model_store.describe_source(source)
    if kind == "file":
        from diffusers import StableDiffusionPipeline, StableDiffusionXLPipeline

        family = model_store.checkpoint_family(Path(source))
        cls = StableDiffusionXLPipeline if family == "sdxl" else StableDiffusionPipeline
        extra = {} if family == "sdxl" else {"safety_checker": None, "requires_safety_checker": False}
        return cls.from_single_file(source, torch_dtype=dtype, use_safetensors=True, **extra)

    if kind == "folder":
        folder = Path(source)
    else:
        from huggingface_hub import hf_hub_download, snapshot_download

        index_file = Path(hf_hub_download(source, "model_index.json"))
        model_store.check_pipeline_index(json.loads(index_file.read_text(encoding="utf-8")))
        weights = ["*.json", "*.txt", "*/*.json", "*/*.txt", "*/*.model"]
        fp16 = snapshot_download(source, allow_patterns=weights + ["*/*.fp16.safetensors"])
        folder = Path(fp16)
        if not list(folder.glob("unet/*.fp16.safetensors")):
            folder = Path(snapshot_download(source, allow_patterns=weights + ["*/*.safetensors"]))
    index = json.loads((folder / "model_index.json").read_text(encoding="utf-8"))
    model_store.check_pipeline_index(index)
    extra = {}
    if "safety_checker" in index and not list((folder / "safety_checker").glob("*.safetensors")):
        extra = {"safety_checker": None, "requires_safety_checker": False}  # listed but not shipped
    variant = "fp16" if list(folder.glob("unet/*.fp16.safetensors")) else None
    return AutoPipelineForText2Image.from_pretrained(
        folder, torch_dtype=dtype, variant=variant, use_safetensors=True, **extra
    )


class Hunyuan21Pipeline(MeshPipeline):
    """Text -> image (SDXL Turbo) -> untextured shape (Hunyuan3D-2.1 DiT), all local.

    Geometry quality is far above SF3D/TripoSR (clean sharp detail), but this
    backend is SHAPE ONLY: Hunyuan's texture model needs ~14GB VRAM and ~1h per
    asset, so it is not offered on an 8GB card. Output is a neutral clay mesh;
    texturing is a separate step (bake/project onto the retopologized asset).

    VRAM: the 3B shape model is ~7.4GB resident, so it cannot share the GPU
    with SDXL. The two take turns: whichever is idle is parked in system RAM.
    The `resolution` argument is reinterpreted as quality tiers (it is a
    texture size in the SF3D UI): <=1024 -> 15-step pass (~2 min), higher ->
    30-step pass (~5 min) used by the refine button.
    """

    _sdxl = None
    _sdxl_source = ""
    _sdxl_img2img = None
    _hy = None
    _remover = None

    def __init__(self) -> None:
        import torch

        if not HY21_VENDOR_DIR.exists():
            raise RuntimeError(f"Hunyuan3D-2.1 not found at {HY21_VENDOR_DIR}")
        if str(HY21_VENDOR_DIR) not in sys.path:
            sys.path.insert(0, str(HY21_VENDOR_DIR))
        # models already on this PC are reused (see model_store); recorded so other copies find them too
        models_dir, _ = model_store.models_dir(BACKEND_DIR)
        os.environ.setdefault("HY3DGEN_MODELS", str(model_store.shape_root(models_dir)))
        os.environ.setdefault("HY_PAINT_HF_HUB", str(model_store.paint_hub(models_dir)))
        model_store.remember(BACKEND_DIR)
        # The default flash SDPA kernel isn't built for this setup; mem-efficient works.
        torch.backends.cuda.enable_flash_sdp(False)
        torch.backends.cuda.enable_mem_efficient_sdp(True)
        torch.backends.cuda.enable_math_sdp(True)
        self.device = "cuda" if torch.cuda.is_available() else "cpu"

    # ---- GPU sharing -------------------------------------------------------
    # accelerate hooks keep conditioner / DiT / VAE in system RAM and move each
    # onto the GPU only for its own forward pass (peak ~7GB instead of 8.2GB,
    # which on 8GB cards spilled into shared memory and ran 1.5-5x slower).
    # Between jobs nothing is resident, so SDXL gets the whole GPU.
    def _park_hy(self) -> None:
        import gc

        import torch

        gc.collect()
        if self.device == "cuda":
            torch.cuda.empty_cache()

    def _load_hy(self):
        import torch

        if Hunyuan21Pipeline._hy is None:
            from hy3dshape.pipelines import Hunyuan3DDiTFlowMatchingPipeline

            pipe = Hunyuan3DDiTFlowMatchingPipeline.from_pretrained(
                model_store.shape_source(model_store.models_dir(BACKEND_DIR)[0]),
                subfolder="hunyuan3d-dit-v2-1",
                use_safetensors=False,
                device=self.device,
            )
            # FlashVDM: hierarchical volume decoding, ~3x faster surface extraction.
            pipe.enable_flashvdm(replace_vae=False)
            if self.device == "cuda":
                from accelerate import cpu_offload_with_hook

                hook = None
                for name in ("conditioner", "model", "vae"):
                    module = getattr(pipe, name)
                    module.to("cpu")
                    _, hook = cpu_offload_with_hook(module, "cuda", prev_module_hook=hook)
                torch.cuda.empty_cache()
            Hunyuan21Pipeline._hy = pipe
        return Hunyuan21Pipeline._hy

    def _load_sdxl(self):
        """The text-to-image model: SDXL Turbo, or the one picked in the app's Models panel."""
        self._park_hy()
        custom = model_store.image_model()
        wanted = custom["source"] if custom else ""
        if Hunyuan21Pipeline._sdxl is not None and Hunyuan21Pipeline._sdxl_source != wanted:
            import gc

            import torch

            Hunyuan21Pipeline._sdxl = Hunyuan21Pipeline._sdxl_img2img = None
            gc.collect()
            if self.device == "cuda":
                torch.cuda.empty_cache()
        if Hunyuan21Pipeline._sdxl is None:
            pipe = load_image_model(wanted, self.device)
            if self.device == "cuda":
                pipe.enable_model_cpu_offload()
            else:
                pipe.to(self.device)
            Hunyuan21Pipeline._sdxl = pipe
            Hunyuan21Pipeline._sdxl_source = wanted
        return Hunyuan21Pipeline._sdxl

    def _load_sdxl_img2img(self):
        base = self._load_sdxl()  # also swaps models if the user picked another one
        if Hunyuan21Pipeline._sdxl_img2img is None:
            from diffusers import AutoPipelineForImage2Image

            Hunyuan21Pipeline._sdxl_img2img = AutoPipelineForImage2Image.from_pipe(base)
        return Hunyuan21Pipeline._sdxl_img2img

    # ---- image stages ------------------------------------------------------
    def generate_image(self, prompt, negative_prompt, seed, on_progress) -> Image.Image:
        import torch

        on_progress("loading text-to-image model", 0.1)
        sdxl = self._load_sdxl()
        on_progress("generating image", 0.3)
        generator = torch.Generator(device=self.device)
        if seed is not None:
            generator = generator.manual_seed(seed)
        has_negative = bool(negative_prompt and negative_prompt.strip())
        steps, guidance = image_settings(has_negative, default_steps=4 if has_negative else 2)
        kwargs: dict[str, Any] = dict(
            prompt=prompt,
            num_inference_steps=steps,
            guidance_scale=guidance,
            generator=generator,
        )
        if has_negative:
            kwargs["negative_prompt"] = negative_prompt
        return self.preprocess_image(sdxl(**kwargs).images[0], on_progress)

    def refine_image(self, image, prompt, negative_prompt, strength, seed, on_progress) -> Image.Image:
        import torch

        on_progress("loading image editor", 0.1)
        pipe = self._load_sdxl_img2img()
        on_progress("applying direction", 0.3)
        generator = torch.Generator(device=self.device)
        if seed is not None:
            generator = generator.manual_seed(seed)
        has_negative = bool(negative_prompt and negative_prompt.strip())
        steps, guidance = image_settings(has_negative, default_steps=4)
        kwargs: dict[str, Any] = dict(
            prompt=prompt,
            image=image.convert("RGB"),
            strength=strength,
            num_inference_steps=steps,
            guidance_scale=guidance,
            generator=generator,
        )
        if has_negative:
            kwargs["negative_prompt"] = negative_prompt
        return self.preprocess_image(pipe(**kwargs).images[0], on_progress)

    def preprocess_image(self, image, on_progress) -> Image.Image:
        from hy3dshape.rembg import BackgroundRemover

        on_progress("removing background", 0.75)
        if Hunyuan21Pipeline._remover is None:
            Hunyuan21Pipeline._remover = BackgroundRemover()
        raw_rgb = image.convert("RGB")
        rgba = Hunyuan21Pipeline._remover(raw_rgb).convert("RGBA")
        self.last_raw = None
        # Frame the subject: crop to its alpha bbox and pad to a square with a margin.
        # The same crop is applied to the un-masked photo so the image editor can
        # restore background pixels that the remover cut away.
        bbox = rgba.getchannel("A").point(lambda a: 255 if a > 16 else 0).getbbox()
        if bbox:
            rgba = rgba.crop(bbox)
            raw_crop = raw_rgb.crop(bbox)
            side = int(max(rgba.size) / 0.84)
            offset = ((side - rgba.width) // 2, (side - rgba.height) // 2)
            canvas = Image.new("RGBA", (side, side), (255, 255, 255, 0))
            canvas.paste(rgba, offset)
            raw_canvas = Image.new("RGB", (side, side), (255, 255, 255))
            raw_canvas.paste(raw_crop, offset)
            rgba = canvas.resize((1024, 1024), Image.LANCZOS)
            self.last_raw = raw_canvas.resize((1024, 1024), Image.LANCZOS)
        on_progress("finalizing image", 0.95)
        return rgba

    # ---- texture stage -----------------------------------------------------
    _paint = None

    # stage label (from textureGenPipeline checkpoints) -> (progress, message)
    _PAINT_STAGES = {
        "after remesh": (0.04, "simplifying mesh"),
        "after uv wrap": (0.07, "unwrapping UVs"),
        "after normal/position render": (0.10, "rendering guide views"),
        "after multiview diffusion": (0.72, "upscaling views"),
        "after super-res enhance": (0.88, "baking texture"),
        "after bake": (0.93, "filling gaps"),
        "after inpaint": (0.96, "saving"),
    }

    def _load_paint(self):
        if Hunyuan21Pipeline._paint is not None:
            return Hunyuan21Pipeline._paint
        backend_dir = HY21_VENDOR_DIR.parent.parent.parent
        root = HY21_VENDOR_DIR.parent
        paint_dir = root / "hy3dpaint"
        # Appended (not prepended) so generic module names like `utils` never shadow the app's.
        for extra in (backend_dir / "stubs", root, paint_dir):  # stubs: empty `bpy` the vendor imports
            if str(extra) not in sys.path:
                sys.path.append(str(extra))
        esrgan = model_store.esrgan_path(backend_dir)
        if not esrgan.is_file():  # setup can skip the model download; the other models fetch themselves
            import urllib.request

            esrgan.parent.mkdir(parents=True, exist_ok=True)
            part = esrgan.with_suffix(".part")
            urllib.request.urlretrieve(
                "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth", part
            )
            os.replace(part, esrgan)

        from torchvision_fix import apply_fix

        apply_fix()
        from textureGenPipeline import Hunyuan3DPaintConfig, Hunyuan3DPaintPipeline

        conf = Hunyuan3DPaintConfig(max_num_view=6, resolution=512)
        # Overridable for quality experiments: HY_RENDER_SIZE (per-view render, default 768), HY_TEXTURE_SIZE (baked map, default 2048).
        conf.render_size = int(os.environ.get("HY_RENDER_SIZE", "768"))
        conf.texture_size = int(os.environ.get("HY_TEXTURE_SIZE", "2048"))
        conf.realesrgan_ckpt_path = str(paint_dir / "ckpt" / "RealESRGAN_x4plus.pth")
        conf.multiview_cfg_path = str(paint_dir / "cfgs" / "hunyuan-paint-pbr.yaml")
        conf.dino_ckpt_path = model_store.dino_source(model_store.models_dir(backend_dir)[0])
        Hunyuan21Pipeline._paint = Hunyuan3DPaintPipeline(conf)
        return Hunyuan21Pipeline._paint

    def texture_mesh(self, mesh_path, image_path, work_dir, on_progress, reference_views=None) -> trimesh.Trimesh:
        """Hunyuan3D-2.1 PBR paint (multiview diffusion -> bake). ~7 min on an 8GB card:
        the model is run in a low-VRAM mode (reference UNet and DINOv2 parked in RAM)."""
        import gc
        import shutil

        import torch

        on_progress("loading texture model (first run takes a minute)", 0.01)
        # Shape model and SDXL idle in system RAM, so the GPU is free; clear the allocator anyway.
        # The shape model leaves its last module on the GPU after a job; send everything back to RAM so the
        # texture model (peak ~7GB) does not spill into shared memory.
        if Hunyuan21Pipeline._hy is not None and self.device == "cuda":
            for part in ("conditioner", "model", "vae"):
                getattr(Hunyuan21Pipeline._hy, part).to("cpu")
        gc.collect()
        if self.device == "cuda":
            torch.cuda.empty_cache()
        paint = self._load_paint()

        import textureGenPipeline as tgp

        work_dir.mkdir(parents=True, exist_ok=True)
        src = work_dir / "shape.glb"
        shutil.copyfile(mesh_path, src)
        out_obj = work_dir / "textured.obj"

        def on_stage(label: str) -> None:
            if label in self._PAINT_STAGES:
                frac, msg = self._PAINT_STAGES[label]
                on_progress(msg, frac)

        def on_step(i: int, total: int) -> None:
            on_progress(f"painting views {i + 1}/{total}", 0.10 + 0.62 * (i / max(total, 1)))

        multiview = paint.models["multiview_model"]
        tgp.PROGRESS[0] = on_stage
        multiview.pipeline.progress_cb = on_step
        try:
            if self.device == "cuda":
                multiview.unpark()
            main_photo = Image.open(image_path).convert("RGBA")
            # The main photo IS the front view: using it directly keeps logos and small print sharp.
            # Extra angles supplied by the user replace the generated pixels for their views too.
            refs: dict[int, Image.Image] = {0: main_photo}
            for view_idx, path in (reference_views or {}).items():
                refs[view_idx] = Image.open(path).convert("RGBA")
            paint(
                mesh_path=str(src),
                image_path=main_photo,
                output_mesh_path=str(out_obj),
                save_glb=False,
                reference_views=refs,
            )
            self.last_reference_report = getattr(paint, "last_reference_report", {})
        finally:
            tgp.PROGRESS[0] = None
            # Do not leave ~4GB of paint weights on the GPU: the shape model then no longer fits
            # beside them and spills into system RAM (jobs get several times slower).
            if self.device == "cuda":
                multiview.park()
                gc.collect()
                torch.cuda.empty_cache()

        on_progress("packaging glTF", 0.98)
        mesh = trimesh.load(out_obj, force="mesh", process=False)
        albedo = Image.open(work_dir / "textured.jpg").convert("RGB")
        metallic = Image.open(work_dir / "textured_metallic.jpg").convert("L").resize(albedo.size)
        rough = Image.open(work_dir / "textured_roughness.jpg").convert("L").resize(albedo.size)
        # glTF packs roughness in G and metallic in B of one texture.
        zero = Image.new("L", albedo.size, 0)
        mr = Image.merge("RGB", (zero, rough, metallic))
        mesh.visual = trimesh.visual.TextureVisuals(
            uv=mesh.visual.uv,
            material=trimesh.visual.material.PBRMaterial(
                baseColorTexture=albedo,
                metallicRoughnessTexture=mr,
                metallicFactor=1.0,
                roughnessFactor=1.0,
            ),
        )
        return mesh

    # ---- shape stage -------------------------------------------------------
    def image_to_mesh(self, image, resolution, on_progress, remesh="none", vertex_count=-1):
        mesh = self._run(image, resolution, vertex_count, on_progress)
        return mesh, image  # like SF3D: refine re-runs on the preprocessed image

    def refine_mesh(self, latent, resolution, on_progress, remesh="none", vertex_count=-1):
        return self._run(latent, max(resolution, 1280), vertex_count, on_progress)

    def _run(self, image: Image.Image, resolution: int, vertex_count: int, on_progress) -> trimesh.Trimesh:
        import torch
        from hy3dshape.pipelines import export_to_trimesh

        fine = resolution > 1024
        # Measured on an 8GB RTX 3080 laptop (offload + FlashVDM): 5 steps = 71s but the
        # surface comes out broken; 15 steps = ~2 min and clean; 30 steps = ~5 min, finest.
        steps, octree = (30, 256) if fine else (15, 256)

        on_progress("loading shape model (first run takes a minute)", 0.1)
        pipe = self._load_hy()

        def cb(step_idx, t, outputs):
            if step_idx + 1 >= steps:
                # the surface extraction that follows can take a minute or two with no further callbacks
                on_progress("extracting surface (can take a minute)", 0.72)
            else:
                on_progress(f"denoising {step_idx + 1}/{steps}", 0.2 + 0.5 * (step_idx + 1) / steps)

        generator = torch.Generator().manual_seed(1234)
        outputs = pipe(
            image=image,
            num_inference_steps=steps,
            guidance_scale=5.0,
            generator=generator,
            octree_resolution=octree,
            num_chunks=2000,
            output_type="mesh",
            enable_pbar=False,
            callback=cb,
            callback_steps=1,
        )
        on_progress("extracting surface", 0.8)
        mesh = export_to_trimesh(outputs)[0]
        if self.device == "cuda":
            torch.cuda.empty_cache()

        on_progress("cleaning geometry", 0.88)
        mesh = remove_floating_debris(mesh)
        # Hunyuan sometimes invents a ground plate under product-style objects (shoes).
        from .mesh_cleanup import remove_base_plate

        info: dict = {}
        mesh = remove_base_plate(mesh, report=info)
        if "plate_cut_y" in info:
            on_progress("removed ground plate", 0.9)
        # Raw marching cubes output is several hundred thousand faces: fine for the
        # Blender add-on (it retopologizes) but heavy for the in-app viewer.
        mesh = simplify_mesh(mesh, target_ratio=0.0, min_faces=vertex_count if vertex_count > 0 else 150_000)
        mesh.visual.vertex_colors = np.tile([190, 190, 195, 255], (len(mesh.vertices), 1))
        on_progress("finalizing", 0.95)
        return mesh


def get_pipeline() -> MeshPipeline:
    backend = os.environ.get("MESH_BACKEND", "placeholder").lower()
    if backend == "placeholder":
        return PlaceholderPipeline()
    if backend == "triposr":
        return TripoSRPipeline()
    if backend == "sf3d":
        return SF3DPipeline()
    if backend in ("hy21", "hunyuan"):
        return Hunyuan21Pipeline()
    raise ValueError(f"Unknown MESH_BACKEND: {backend}")
