# Hunyuan3D-2.1 patches (8GB GPU, Windows)

`backend/vendor/` is gitignored (it is a third-party clone), so the changes made to it live here.

Apply after cloning Tencent's Hunyuan3D-2.1 into `backend/vendor/Hunyuan3D-2.1`:

    cd backend/vendor/Hunyuan3D-2.1
    git apply ../../patches/hunyuan3d21-8gb-windows.patch
    copy ..\..\patches\setup_mesh_inpaint.py hy3dpaint\DifferentiableRenderer\

What they do:
- Windows/MSVC fixes for the CUDA rasterizer (64-bit index types; the `(long)` truncation bug caused "illegal memory access").
- Paint model low-VRAM mode: DINOv2 and the CLIP image encoder stay in system RAM, the reference-stream UNet is parked
  after step 1, VAE decodes one image at a time, tiled Real-ESRGAN. Texturing drops from 13.95GB / 73 min to 7.9GB peak / ~7 min.
- Progress hooks (`PROGRESS`, `progress_cb`) used by the app, `HY_PAINT_HF_HUB` cache override, per-stage timing logs.

Build the CUDA extensions with `backend/build_hunyuan3d21_extensions.bat`.
