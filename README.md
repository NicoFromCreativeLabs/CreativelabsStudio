<p align="center"><img src="desktop/src/assets/logo.svg" alt="CreativelabsGTO" height="96"></p>

# CREATIVELABS STUDIO

**Image to 3D, locally.** A desktop app by [CreativeLabsGTO](https://creativelabsgto.com) that turns product photos and prompts into textured, game-ready 3D assets on your own NVIDIA GPU. Nothing is uploaded and there are no credits.

Built for product assets (footwear and apparel first), tuned to run on an **8 GB** laptop GPU.

> **Free project.** CreativelabsStudio is shared free of charge. CreativeLabsGTO does not sell it or make money from it. The licenses of the AI models still apply to everyone who uses it, including the territory limit below.

> **Territory.** The shape and texture model (Hunyuan3D-2.1, Tencent) is licensed **only for use outside the European Union, the United Kingdom and South Korea**, and that includes the assets it generates. Do not install or use this software if you are in one of those territories. See [Licenses](#licenses-read-this).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/textured-dark.png">
  <img src="docs/images/textured-light.png" alt="CreativelabsStudio showing a textured 3D chair, with the version bar above the model">
</picture>

## How it works

You start with a prompt or a photo and end with a game-ready asset. Every step runs on your own computer.

```mermaid
flowchart LR
    A["Prompt or photo"] --> B["Concept image<br/>background removed"]
    B --> C["3D shape<br/>Hunyuan3D-2.1"]
    C --> D["PBR texture<br/>Hunyuan3D-2.1 paint"]
    P["More photos<br/>(optional)"] --> D
    D --> E["Optimize<br/>Blender"]
    E --> F["GLB + FBX<br/>+ PNG maps"]
```

### 1. Make the concept

Type what you want and press **Generate Concept** (SDXL Turbo), or press **Upload Image** to use your own product photo. The background is removed and the object is centred. You can refine the picture with an art-direction sentence, or open the built-in editor to erase or restore pixels, feather the mask and adjust curves.

![The built-in image editor with a chair concept, mask tools and curves](docs/images/image-editor.png)

### 2. Sculpt the shape

**Make 3D** turns that single image into a mesh: about 2 minutes, or about 5 with **Finer Shape**. The progress panel shows the current phase and warns you when GPU heat is slowing things down. Floating debris and the floor plate the model sometimes invents are removed.

| While it works | The untextured shape |
| --- | --- |
| ![Progress panel and animated logo while the shape is generated](docs/images/progress.png) | ![Untextured 3D chair in the viewer](docs/images/shape.png) |

### 3. Paint it

**Add Texture** paints PBR materials (base color, roughness, metallic) onto the shape, about 7 minutes on a cool, plugged-in GPU. If you have photos of other sides of the same product, drop them into **More Photos**: each one is matched to the side it shows, aligned to the shape (tilt, perspective and outline are corrected) and used as real texture instead of invented pixels.

![Textured chair in the light theme](docs/images/textured-light.png)

### 4. Optimize for games and AR

**Optimize** sends the mesh to Blender in the background: quad retopology under the triangle budget you choose (6.5K, 15K or 30K), seams and UVs, then normal, base color, roughness, metallic and AO maps baked from the detailed mesh into the new UVs. Two remeshes are tried (free flow and sharp edge) and the one that keeps more of the original detail wins.

![Optimization in progress: import, retopology, UV layout, bake, export](docs/images/optimizing.png)

For the chair in these pictures, 23,438 triangles became 11,550 (5,775 quads), with 16 UV islands and 2048 px maps:

| Result | Wireframe |
| --- | --- |
| ![Optimized textured chair with its triangle count and UV report](docs/images/optimized.png) | ![Wireframe view of the optimized chair](docs/images/wireframe.png) |

### 5. Compare versions and export

Every finished step (shape, floor removed, textured, optimized) is kept in the bar above the model. Click one to switch, or press **Ctrl+Z** to step back, so a bad optimization never replaces your mesh. **Save As** exports the current mesh. **Download Package** gives you a zip with GLB, FBX and the PNG maps, ready for a game engine, Blender or Substance 3D Painter.

The viewer has solid, material, wireframe and normal views; press **Z** for a Blender-style pie menu. The interface follows your system's light or dark theme, or the one you pick with the button at the top right.

### Under the hood

| Part | Role |
| --- | --- |
| Desktop app | Electron + React + three.js: the interface and the 3D viewer. |
| Local server | FastAPI on `localhost`, with a queue that runs one GPU job at a time. You can cancel a job or let one skip ahead. |
| AI models | SDXL Turbo for concepts, Hunyuan3D-2.1 for shape and paint. They take turns on the GPU and wait in system RAM, which is how they fit in 8 GB. |
| Optimizer | Blender run headless with the [AI Asset Finisher](https://github.com/NicoFromCreativeLabs/ai-asset-finisher) pipeline. |
| Heat guard | Waits for a hot GPU to cool before heavy jobs and pauses before the thermal limit. |

Your prompts, photos and models are processed locally and are not uploaded anywhere. The internet is needed to install and to download the models.

A Blender add-on with the same optimization pipeline lives in `blender_addon/`; `python blender_addon/build_zip.py` builds an installable zip. It is also published on its own, with releases, at [ai-asset-finisher](https://github.com/NicoFromCreativeLabs/ai-asset-finisher).

<sub>The screenshots show the app with real results from it (concept, shape, texture and a live Blender optimization). The generation steps were replayed from saved results while capturing, so the timers in the pictures are not real generation times.</sub>

## Install (Windows 10/11)

You need an NVIDIA GPU with **8 GB or more**, about **45 GB of free disk** and an internet connection.

1. Download or clone this repository.
2. Double-click **`Install CreativelabsStudio.bat`**. It installs Node.js if needed and opens the **setup wizard**.
3. The wizard checks your PC, installs what is missing (Python 3.10, Git, Visual Studio C++ Build Tools, Blender) with Windows' package manager, lets you read the model licenses, then installs everything and downloads the models (about 20 GB). The models are downloaded once and reused every time you open the app.
4. Start the app from the desktop shortcut or **`CreativelabsStudio.bat`**.

The wizard cannot install **CUDA Toolkit 11.8** for you (NVIDIA does not offer it through winget); it links to the download. Only the *Development* components are needed, and only once, to compile the CUDA rasterizer.

<img src="docs/images/setup-licenses.png" alt="Setup wizard: models and licenses step" width="720">

To repair or update an install, run `Install CreativelabsStudio.bat` again. Every step is safe to repeat.

Manual install, for the curious: `installer/setup.ps1 -Step all` runs the same steps without the wizard. See `installer/` and `backend/patches/README.md`.

## Install messages

Lines such as `npm warn deprecated …` or a count of vulnerabilities are npm notices about third-party packages, not a failed install. The installer now hides most of them. The install has failed only if the window says `Setup could not prepare the app`; in that case, please [open an issue](https://github.com/NicoFromCreativeLabs/CreativelabsStudio/issues) with the lines above that message.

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
