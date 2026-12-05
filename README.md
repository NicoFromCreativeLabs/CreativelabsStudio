<p align="center"><img src="desktop/src/assets/logo.svg" alt="CreativelabsGTO" height="96"></p>

# CREATIVELABS STUDIO

**Image to 3D, locally.** A desktop app by [CreativeLabsGTO](https://creativelabsgto.com) that turns product photos and prompts into textured, game-ready 3D assets on your own NVIDIA GPU. Nothing is uploaded and there are no credits.

Built for product assets (footwear and apparel first), tuned to run on an **8 GB** laptop GPU. Powered by Stability AI (concept images) and Tencent Hunyuan (shape and texture).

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
    E --> F["FBX + OBJ (quads)<br/>GLB + PNG maps"]
```

### 1. Make the concept

Type what you want and press **Enter** in the Concept workspace (SDXL Turbo), or **Ctrl+O** to use your own product photo. The background is removed and the object is centred. You can refine the picture with an art-direction sentence, or open the built-in editor to erase or restore pixels, feather the mask and adjust curves.

![The Concept workspace with a generated chair, ready to become 3D](docs/images/concept.png)

![The built-in image editor with a chair concept, mask tools and curves](docs/images/image-editor.png)

### 2. Sculpt the shape

**Make 3D** (**Ctrl+Enter**) turns that single image into a mesh: about 2 minutes, or about 5 with **Finer Shape**. The progress panel shows the current phase and warns you when GPU heat is slowing things down. Floating debris and the floor plate the model sometimes invents are removed.

| While it works | The untextured shape |
| --- | --- |
| ![Progress panel and animated logo while the shape is generated](docs/images/progress.png) | ![Untextured 3D chair in the viewer](docs/images/shape.png) |

### 3. Paint it

**Add Texture** paints PBR materials (base color, roughness, metallic) onto the shape, about 7 minutes on a cool, plugged-in GPU. If you have photos of other sides of the same product, drop them into **More Photos**: each one is matched to the side it shows, aligned to the shape (tilt, perspective and outline are corrected) and used as real texture instead of invented pixels.

![Textured chair in the light theme](docs/images/textured-light.png)

### 4. Optimize for games and AR

**Optimize** sends the mesh to Blender in the background: quad retopology under the triangle budget you choose (6.5K, 15K or 30K), seams and UVs, then normal, base color, roughness, metallic and AO maps baked from the detailed mesh into the new UVs. Two remeshes are tried (free flow and sharp edge) and the one that keeps more of the original detail wins. The Blender add-on runs the same steps, so both give the same kind of mesh. Start it from the Model workspace sidebar or **Object › Optimize**. On an optimized version, the Wireframe view shows the real quads.

**Source cleanup.** Normal maps record the detailed mesh exactly as it looks, and generated meshes arrive faceted and a little bumpy. Before remeshing and baking, Optimize can clean a copy of it (set in the sidebar or **Object › Source Cleanup**):

- **Shade smooth** (on by default) keeps the facet stripes out of the normal map.
- **Smooth surface** (Off, Light, Medium, Strong) removes ripples and dents without thinning the object. Higher settings also soften fine detail.
- **Pre-subdivide** (Off, ×1, ×2) rounds the surface further. It softens corners and makes Optimize much slower.

To try other settings, pick the version before the optimized one and run Optimize again.

![A stool optimized four ways, with its normal maps: without cleanup the facets are baked in; shade smooth, smoothing and subdivision progressively remove them](docs/images/source-cleanup.png)

> **Quads or triangles?** The GLB file is always triangles, because the format cannot store quads. For clean quads in Blender, Maya or Substance, use **Quads (FBX)**, or the FBX or OBJ in the package.

![Optimization in progress: import, retopology, UV layout, bake, export](docs/images/optimizing.png)

For the chair in these pictures, 23,438 triangles became 11,444 (5,722 quads), with 21 UV islands and 2048 px maps, using shade smooth and Medium smoothing:

| Result | Wireframe |
| --- | --- |
| ![Optimized textured chair with its triangle count and UV report](docs/images/optimized.png) | ![Wireframe view of the optimized chair](docs/images/wireframe.png) |

### 5. Compare versions and export

Every finished step (shape, floor removed, textured, optimized) is kept in the viewport header. Click one to switch, or press **Ctrl+Z** to step back, so a bad optimization never replaces your mesh. **File › Export** saves the current mesh as GLB (**Ctrl+S**). Its **Asset Package** gives you a zip with FBX and OBJ (quads), GLB (triangles) and the PNG maps, ready for a game engine, Blender or Substance 3D Painter.

### 6. UV islands and seams

The **UV Edit** workspace (**Tab**) shows the model beside its UV layout: islands, seam borders, the baked texture and a stretch view (blue gets fewer texture pixels than average, red more). Hover an island to find it on the model. Textured versions can be viewed; **optimized** versions open in edit mode and can be re-cut:

![The UV Edit workspace: seams and a selected edge loop on the model beside the UV islands](docs/images/uv-edit.png)

1. Select edges on the model or in the UV editor, then press **M** to mark them as seams (**Alt+M** clears). **Alt+click** takes the whole edge loop.
2. Press **U**, then **U** again, to preview the unwrap. **UV › Live Unwrap** redoes it as you work.
3. **Apply & bake** (**Ctrl+Enter**) bakes all the maps again from the detailed mesh into the new UVs, as a new version. The old one is kept.

### 7. Workspaces, menus and hotkeys

The interface is organised the way Blender is: **Concept**, **Model** and **UV Edit** workspaces, menus in each editor header, a status bar that shows what the keys do right now, **F3** to search every command and **F1** for the full shortcut list. The interface follows your system's light or dark theme, or the one you pick with the button at the top right.

| Keys | Action |
|---|---|
| Drag, Shift+drag, wheel | Orbit, pan, zoom |
| Z, Shift+Z | Shading pie, toggle wireframe |
| Numpad 1 / 3 / 7 (Ctrl for the opposite side), Home, Numpad . | Front / right / top view, frame all, frame selected |
| Tab | Object mode and edit mode |
| G, R, S (Alt to clear) | Move, rotate, scale the model |
| N | Sidebar |
| Click, Shift+click, Ctrl+click | Select an edge, add or remove, shortest path |
| Alt+click, Ctrl+Alt+click | Edge loop, edge ring |
| L, Shift+L | Select or deselect the region up to the seams |
| A, Alt+A, Ctrl+I, B | Select all, none, invert, box select |
| Ctrl + / Ctrl - | Grow or shrink the selection |
| M, Alt+M | Mark or clear seams |
| U, Ctrl+E, right click | UV mapping menu, edge menu, context menu |
| Ctrl+Z, Ctrl+Shift+Z | Undo and redo (previous and next version in object mode) |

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
2. Double-click **`Install CreativelabsStudio.bat`**. It installs Node.js (22.12 or newer) if needed and opens the **setup wizard**.
3. The wizard checks your PC, installs what is missing (Python 3.10, Git, Visual Studio C++ Build Tools, Blender) with Windows' package manager, lets you read the model licenses, then installs everything and downloads whichever models are not on your PC yet (up to about 25 GB).
4. Start the app from the desktop shortcut or **`CreativelabsStudio.bat`**.

The wizard cannot install **CUDA Toolkit 11.8** for you (NVIDIA does not offer it through winget); it links to the download. Only the *Development* components are needed, and only once, to compile the CUDA rasterizer.

<img src="docs/images/setup-licenses.png" alt="Setup wizard: models and licenses step" width="720">

To repair or update an install, run `Install CreativelabsStudio.bat` again. Every step is safe to repeat.

Manual install, for the curious: `installer/setup.ps1 -Step all` runs the same steps without the wizard. See `installer/` and `backend/patches/README.md`.

## Models

**Downloaded once, shared by every copy.** If the models are already on your PC, they are not downloaded again. Setup looks in this copy; in the shared folder `%LOCALAPPDATA%\CreativelabsStudio\models`, where new installs keep the large models; in another copy of the app that the desktop shortcut points to, or that sits next to the new one or in Downloads, Desktop or Documents; and in the normal Hugging Face and rembg caches. If it still misses yours, press **Use models from another folder** in the setup wizard and pick the old app folder. Keep that folder: the new copy reads the models from it. (The Python packages are still installed into each copy; updating a copy in place keeps those too.)

**Your own image model.** **Edit › AI Models** (**Ctrl+,**) lets you replace SDXL Turbo, which makes the concept pictures, with a Stable Diffusion 1.5/2.x or SDXL model: a `.safetensors` checkpoint (for example from your ComfyUI `models/checkpoints` folder), a diffusers model folder, or a Hugging Face `owner/name`. LoRA, VAE and FLUX files are not supported, and only safetensors weights are loaded. Your model's license applies to what you make with it.

The 3D shape and texture models (Hunyuan3D-2.1) cannot be swapped yet. You can also make a picture in any other tool and bring it in with **Upload Image**.

## Install messages

Lines such as `npm warn deprecated …` or a count of vulnerabilities are npm notices about third-party packages, not a failed install. The installer now hides most of them. The install has failed only if the window says `Setup could not prepare the app`; in that case, please [open an issue](https://github.com/NicoFromCreativeLabs/CreativelabsStudio/issues) with the lines above that message.

## Tips for an 8 GB laptop

- **Plug in, and keep the vents clear.** A hot laptop GPU throttles hard (930 MHz instead of 2100) and a 7 minute texture becomes 30 or more. The app now waits for a hot GPU to cool before heavy jobs, pauses mid-job before the thermal limit, and shows the real temperature and speed in the progress panel.
- A cooling pad, Windows "Best performance" mode and a clock cap (`nvidia-smi -lgc 300,1500` in an administrator shell, `-rgc` to undo) all help.
- Do not queue several big jobs back to back.

## Licenses (read this)

The code in this repository is MIT licensed (see `LICENSE`); the Blender add-on in `blender_addon/` is GPL-3.0-or-later. **The AI models are not ours and are not included**; the wizard downloads them from their authors, and their licenses apply to your use:

- **Hunyuan3D-2.1** (Tencent) is under the Tencent Hunyuan 3D 2.1 Community License. It is **only licensed for use outside the European Union, the United Kingdom and South Korea**, and that covers the generated *output* as well. Companies with more than 1 million monthly active users need a separate license. If you are in the EU, UK or South Korea, you are not licensed to use this model. Read it: <https://github.com/Tencent-Hunyuan/Hunyuan3D-2.1/blob/main/LICENSE>
- **SDXL Turbo** (Stability AI) is under the [Stability AI Community License](https://huggingface.co/stabilityai/sdxl-turbo/blob/main/LICENSE.md). It covers research and non-commercial use, and commercial use for those with less than US$1,000,000 annual revenue who [register with Stability AI](https://stability.ai/community-license); above that an enterprise license is needed. Its outputs must not be used to create or improve foundational generative AI models. **Powered by Stability AI.**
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

CREATIVELABSGTO · EST. 2024 · <https://creativelabsgto.com>
