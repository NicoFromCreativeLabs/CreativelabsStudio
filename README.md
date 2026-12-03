<p align="center"><img src="desktop/src/assets/logo.svg" alt="CreativelabsGTO" height="96"></p>

# CREATIVELABS STUDIO

**Image to 3D, locally.** A desktop app by [CreativeLabsGTO](https://creativelabsgto.com) that turns product photos and prompts into textured, game-ready 3D assets on your own NVIDIA GPU. Nothing is uploaded and there are no credits.

Built for product assets (footwear and apparel first), tuned to run on an **8 GB** laptop GPU.

> **Territory.** The shape and texture model (Hunyuan3D-2.1, Tencent) is licensed **only for use outside the European Union, the United Kingdom and South Korea**, and that includes the assets it generates. Do not install or use this software if you are in one of those territories. See [Licenses](#licenses-read-this).

## What it does

| Step | What you get |
| --- | --- |
| **Concept** | Text to image (SDXL Turbo), art-direction passes, or upload your own product photo. Built-in image editor: erase/restore pen, curves, feather. |
| **Shape** | Hunyuan3D-2.1 single-image to 3D, about 2 min (fast) or 5 min (finer). Floor plates and floating debris are removed automatically. |
| **Texture** | Hunyuan3D-2.1 PBR paint (base color, roughness, metallic), about 7 min on a cool, plugged-in GPU. |
| **More photos** | Add other angles of the same product, in any order. Each photo is matched to the side it shows, aligned to the shape (tilt, perspective and outline are corrected) and used as real texture instead of invented pixels. |
| **Optimize** | Blender pipeline: quad retopology at three detail levels (6.5K, 15K or 30K triangles), few UV islands, baked normal / base color / roughness / metallic / AO maps, GLB + FBX package. Two remeshes are tried (free flow and sharp-edge) and the one that keeps more of the original's detail wins. |
| **Versions** | Every finished step (shape, floor removed, textured, optimized) is kept. Switch between them in the bar above the model, or step back with **Ctrl+Z**, so a bad optimization never replaces your mesh. |
| **Viewer** | Solid, material, wireframe and normal views. Press **Z** for the Blender-style pie menu. |

A Blender add-on with the same optimization pipeline (**AI Asset Finisher**) lives in `blender_addon/`; `python blender_addon/build_zip.py` builds an installable zip. It is also published on its own, with releases, at [ai-asset-finisher](https://github.com/NicoFromCreativeLabs/ai-asset-finisher).

<p align="center"><img src="blender_addon/docs/retopo-wireframe-sneaker-chair.png" alt="Quad retopology (top) of an AI-generated sneaker and chair versus the original triangle mesh (bottom)" width="560"></p>

## Install (Windows 10/11)

You need an NVIDIA GPU with **8 GB or more**, about **45 GB of free disk** and an internet connection.

1. Download or clone this repository.
2. Double-click **`Install CreativelabsStudio.bat`**. It installs Node.js if needed and opens the **setup wizard**.
3. The wizard checks your PC, installs what is missing (Python 3.10, Git, Visual Studio C++ Build Tools, Blender) with Windows' package manager, lets you read the model licenses, then installs everything and downloads the models (about 20 GB).
4. Start the app from the desktop shortcut or **`CreativelabsStudio.bat`**.

The wizard cannot install **CUDA Toolkit 11.8** for you (NVIDIA does not offer it through winget); it links to the download. Only the *Development* components are needed, and only once, to compile the CUDA rasterizer.

To repair or update an install, run `Install CreativelabsStudio.bat` again. Every step is safe to repeat.

Manual install, for the curious: `installer/setup.ps1 -Step all` runs the same steps without the wizard. See `installer/` and `backend/patches/README.md`.

## Tips for an 8 GB laptop

- **Plug in, and keep the vents clear.** A hot laptop GPU throttles hard (930 MHz instead of 2100) and a 7 minute texture becomes 30 or more. The app now waits for a hot GPU to cool before heavy jobs, pauses mid-job before the thermal limit, and shows the real temperature and speed in the progress panel.
- A cooling pad, Windows "Best performance" mode and a clock cap (`nvidia-smi -lgc 300,1500` in an administrator shell, `-rgc` to undo) all help.
- Do not queue several big jobs back to back.

## Licenses (read this)

The code in this repository is MIT licensed (see `LICENSE`); the Blender add-on in `blender_addon/` is GPL-3.0-or-later. **The AI models are not ours and are not included**; the wizard downloads them from their authors, and their licenses apply to your use:

- **Hunyuan3D-2.1** (Tencent) is under the Tencent Hunyuan 3D 2.1 Community License. It is **only licensed for use outside the European Union, the United Kingdom and South Korea**, and that covers the generated *output* as well. Companies with more than 1 million monthly active users need a separate license. If you are in the EU, UK or South Korea, you are not licensed to use this model. Read it: <https://github.com/Tencent-Hunyuan/Hunyuan3D-2.1/blob/main/LICENSE>
- **SDXL Turbo** (Stability AI) is under the Stability AI Non-Commercial Research Community License. Commercial use needs a Stability AI membership: <https://huggingface.co/stabilityai/sdxl-turbo/blob/main/LICENSE.md>
- DINOv2 (Meta), Real-ESRGAN, U²-Net (rembg): permissive open licenses.

`backend/patches/` contains our modifications to Hunyuan3D-2.1 as a patch against a pinned upstream revision (every modified file carries a notice saying so) together with a copy of Tencent's license; the upstream source is cloned by the installer. You must not use Hunyuan3D-2.1 or its output to train or improve other AI models. See `NOTICE`.

**Provider and affiliation.** CreativelabsStudio is provided by CreativeLabsGTO. Tencent is not affiliated with, associated with, sponsoring or endorsing CreativelabsStudio or CreativeLabsGTO.

## Development

```bash
cd desktop && npm install
npm run dev            # Vite + Electron; Electron starts the backend (backend/.venv-hy21)
npm run build          # production build, used by "CreativelabsStudio.bat"
```

- `?setup=demo` on the dev URL previews the setup wizard with a simulated installer.
- `MESH_BACKEND=placeholder npm run dev` runs the app shell without a GPU.
- Backend: FastAPI on `localhost:8791` (`backend/app`), single GPU worker queue with cancel and fast-track. Tests: `backend/test_*.py` (run with the backend venv).
- Pipelines: `backend/app/pipeline.py`; texture-photo registration: `backend/vendor/.../hy3dpaint/utils/reference_views.py` (shipped through the patch).
- Older experimental backends (`sf3d`, `triposr`) remain selectable with `MESH_BACKEND`, but need their own environment (see the git history of this README).

## Contributing, security, support

Issues and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md). Questions and bug reports go to the [issue tracker](https://github.com/NicoFromCreativeLabs/CreativelabsStudio/issues).

---

CREATIVELABSGTO · MEXICO, PARIS · EST. 2024 · <https://creativelabsgto.com>
