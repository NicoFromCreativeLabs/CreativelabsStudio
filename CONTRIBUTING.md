# Contributing

Thanks for helping. This project turns photos and prompts into textured 3D assets on a local NVIDIA GPU (8 GB is the target).

## Before you start

- Open an issue first for anything bigger than a small fix, so we can agree on the approach.
- **Licenses.** Code in this repository is MIT, except `blender_addon/` which is GPL-3.0-or-later; by contributing you agree your contribution is under the license of the folder you change. Do **not** add model weights, checkpoints or third-party source. The Hunyuan3D-2.1 changes live as a patch in `backend/patches/` (see below).
- **Territory.** The shape/texture model is not licensed in the EU, UK and South Korea. Do not use it, or contribute test outputs made with it, from those territories.

## Setup

See the README ("Development"). In short:

```bash
cd desktop && npm install
npm run dev                          # Vite + Electron; Electron starts the backend
MESH_BACKEND=placeholder npm run dev # app shell without a GPU (no models needed)
```

Type-check and build before sending a pull request:

```bash
cd desktop && npx tsc --noEmit && npm run build
```

Backend tests are scripts in `backend/test_*.py`, run with the backend venv (`backend/.venv-hy21`). Most need the models and a GPU.

## Changing Hunyuan3D-2.1 files

Edit your local clone in `backend/vendor/Hunyuan3D-2.1` (gitignored), then regenerate the patch against the pinned revision in `installer/setup.ps1` and commit `backend/patches/hunyuan3d21-8gb-windows.patch`. Every file you change or add there must start with a one-line notice saying it was modified by CreativeLabsGTO (the Tencent license requires it). Check that the patch applies to a clean checkout with `git apply --check`.

## Style

- TypeScript: strict, no `any` unless unavoidable. Match the surrounding code.
- UI follows the CreativeLabsGTO brand tokens in `desktop/src/styles.css` (light and dark). Use the CSS variables, not hard-coded colors, so both themes keep working.
- Keep user-visible text short and plain.

## Pull requests

- One change per pull request, with a short description and, for UI changes, a screenshot in light and dark.
- Make sure `npx tsc --noEmit` and `npm run build` pass; CI runs them.
