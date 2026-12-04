from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response

from .jobs import job_manager
from .optimize import TOPOLOGY_JSON, available as optimize_available
from . import model_store
from .models import (
    CleanMeshRequest,
    GenerateImageRequest,
    GenerateMeshRequest,
    JobResponse,
    JobStatus,
    RefineImageRequest,
    OptimizeMeshRequest,
    RefineMeshRequest,
    TextureMeshRequest,
    UnwrapMeshRequest,
)

app = FastAPI(title="3D Labs backend")

# The Electron renderer loads over file:// or a dev http://localhost:5173 origin;
# this is a purely local sidecar process, never exposed to the network.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

VALID_REMESH_OPTIONS = {"none", "triangle", "quad"}
MAX_UPLOAD_BYTES = 20 * 1024 * 1024


def _to_response(job) -> JobResponse:
    stage = job.stage
    ahead, running = 0, ""
    if job.status == JobStatus.QUEUED:
        ahead, running = job_manager.queue_info(job)
        if ahead:
            stage = f"waiting for GPU: {ahead} job{'s' if ahead > 1 else ''} ahead" + (f" ({running})" if running else "")
    with job.lock:
        return JobResponse(
            job_id=job.id,
            kind=job.kind,
            status=job.status,
            stage=stage,
            info=job.info,
            queue_ahead=ahead,
            queue_blocker=running or None,
            progress=job.progress,
            error=job.error,
            image_url=f"/api/jobs/{job.id}/image" if job.status == JobStatus.DONE and job.image_path else None,
            mesh_url=f"/api/jobs/{job.id}/mesh" if job.status == JobStatus.DONE and job.mesh_path else None,
            source_url=f"/api/jobs/{job.id}/source-image" if job.raw_path else None,
        )


@app.get("/api/capabilities")
def capabilities() -> dict:
    """What the active mesh backend can really do, so the UI can label its buttons honestly."""
    import os

    backend = os.environ.get("MESH_BACKEND", "placeholder").lower()
    shape_only = backend in ("hy21", "hunyuan")
    return {"backend": backend, "textured": not shape_only, "remesh": not shape_only, "texturing": shape_only, "optimize": optimize_available()}


@app.get("/api/models")
def models() -> dict:
    """Which model files were found and where, and the image model in use. Read-only on purpose: choosing a
    model happens in the desktop app, so a web page cannot change what this server loads."""
    backend_dir = Path(__file__).resolve().parent.parent
    return {**model_store.status(backend_dir), "image_model": model_store.image_model()}


@app.post("/api/jobs/{job_id}/cancel", response_model=JobResponse)
def cancel_job(job_id: str) -> JobResponse:
    job = job_manager.get(job_id)
    if job is None:
        raise HTTPException(404, "job not found")
    job_manager.cancel(job)
    return _to_response(job)


@app.post("/api/jobs/{job_id}/fasttrack", response_model=JobResponse)
def fasttrack_job(job_id: str) -> JobResponse:
    """Stop every job ahead of this one in the queue so it runs next."""
    job = job_manager.get(job_id)
    if job is None:
        raise HTTPException(404, "job not found")
    job_manager.fasttrack(job)
    return _to_response(job)


@app.get("/api/queue")
def queue() -> list[dict]:
    return job_manager.snapshot()


@app.get("/api/gpu")
def gpu_state() -> dict:
    from . import gpu

    return gpu.read() or {}


@app.get("/api/health")
def health() -> dict:
    return {"ok": True}


@app.post("/api/generate-image", response_model=JobResponse)
def generate_image(req: GenerateImageRequest) -> JobResponse:
    if not req.prompt.strip():
        raise HTTPException(400, "prompt must not be empty")
    job = job_manager.create_image(req.prompt.strip(), req.negative_prompt, req.seed)
    return _to_response(job)


@app.post("/api/upload-image", response_model=JobResponse)
async def upload_image(file: UploadFile = File(...)) -> JobResponse:
    if file.content_type is None or not file.content_type.startswith("image/"):
        raise HTTPException(400, "file must be an image")
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(400, "image too large (max 20MB)")
    if not data:
        raise HTTPException(400, "empty file")
    job = job_manager.create_upload(data)
    return _to_response(job)


@app.post("/api/save-image", response_model=JobResponse)
async def save_image(file: UploadFile = File(...), source_job_id: str | None = Form(None)) -> JobResponse:
    """Store an edited concept image (from the in-app editor) as a new, ready image job."""
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if not data or len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(400, "empty or too large")
    try:
        job = job_manager.create_saved_image(data, source_job_id)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, f"not a valid image: {exc}") from exc
    return _to_response(job)


@app.post("/api/refine-image", response_model=JobResponse)
def refine_image(req: RefineImageRequest) -> JobResponse:
    if not req.prompt.strip():
        raise HTTPException(400, "prompt must not be empty")
    if not 0.0 < req.strength <= 1.0:
        raise HTTPException(400, "strength must be between 0 and 1")
    try:
        job = job_manager.create_image_refine(
            req.image_job_id, req.prompt.strip(), req.negative_prompt, req.strength, req.seed
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return _to_response(job)


@app.post("/api/generate-mesh", response_model=JobResponse)
def generate_mesh(req: GenerateMeshRequest) -> JobResponse:
    if req.remesh not in VALID_REMESH_OPTIONS:
        raise HTTPException(400, f"remesh must be one of {sorted(VALID_REMESH_OPTIONS)}")
    try:
        job = job_manager.create_mesh(req.image_job_id, req.resolution, req.remesh, req.vertex_count)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return _to_response(job)


@app.post("/api/refine-mesh", response_model=JobResponse)
def refine_mesh(req: RefineMeshRequest) -> JobResponse:
    if req.remesh not in VALID_REMESH_OPTIONS:
        raise HTTPException(400, f"remesh must be one of {sorted(VALID_REMESH_OPTIONS)}")
    try:
        job = job_manager.create_refine(req.mesh_job_id, req.resolution, req.remesh, req.vertex_count)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return _to_response(job)


@app.post("/api/texture-mesh", response_model=JobResponse)
def texture_mesh(req: TextureMeshRequest) -> JobResponse:
    if not capabilities()["texturing"]:
        raise HTTPException(400, "the active backend has no separate texturing step")
    try:
        job = job_manager.create_texture(req.mesh_job_id, req.views)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc
    return _to_response(job)


@app.post("/api/clean-mesh", response_model=JobResponse)
def clean_mesh(req: CleanMeshRequest) -> JobResponse:
    """Cut the ground plate off an existing shape (instant, no GPU)."""
    try:
        job = job_manager.create_cleanup(req.mesh_job_id)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc
    return _to_response(job)


@app.post("/api/optimize-mesh", response_model=JobResponse)
def optimize_mesh(req: OptimizeMeshRequest) -> JobResponse:
    """Retopology + UVs + baking (Blender, headless) -> game-ready asset under the triangle cap."""
    if not optimize_available():
        raise HTTPException(400, "Blender was not found (install Blender 4.2+ or set BLENDER_EXE)")
    if not (200 <= req.max_tris <= 500_000) or not (200 <= req.target_tris <= req.max_tris):
        raise HTTPException(400, "invalid triangle budget")
    if req.resolution not in (1024, 2048, 4096):
        raise HTTPException(400, "resolution must be 1024, 2048 or 4096")
    try:
        cleanup = (int(req.shade_smooth), req.smooth_passes, req.subdivide)
        job = job_manager.create_optimize(req.mesh_job_id, req.target_tris, req.max_tris, req.resolution, cleanup)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc
    return _to_response(job)


@app.post("/api/unwrap-mesh", response_model=JobResponse)
def unwrap_mesh(req: UnwrapMeshRequest) -> JobResponse:
    """UV-unwrap an optimised asset along hand-edited seams (preview, or bake a new version)."""
    if not optimize_available():
        raise HTTPException(400, "Blender was not found (install Blender 4.2+ or set BLENDER_EXE)")
    try:
        job = job_manager.create_unwrap(req.mesh_job_id, req.seams, req.bake)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return _to_response(job)


def _asset_file(job_id: str, pattern: str) -> Path:
    job = job_manager.get(job_id)
    if job is not None and job.package_dir is not None:
        for f in job.package_dir.glob(pattern):
            return f
    raise HTTPException(404, "that file is not available for this job")


@app.get("/api/jobs/{job_id}/topology")
def get_topology(job_id: str) -> FileResponse:
    """The optimised mesh as real polygons with UVs and seams (the GLB only has triangles)."""
    return FileResponse(_asset_file(job_id, TOPOLOGY_JSON), media_type="application/json")


@app.get("/api/jobs/{job_id}/basecolor")
def get_basecolor(job_id: str) -> FileResponse:
    return FileResponse(_asset_file(job_id, "*_basecolor.png"), media_type="image/png")


@app.get("/api/jobs/{job_id}/fbx")
def get_fbx(job_id: str) -> FileResponse:
    """The quad mesh with its textures embedded."""
    return FileResponse(_asset_file(job_id, "*.fbx"), media_type="application/octet-stream", filename="creativelabsstudio-asset-quads.fbx")


@app.get("/api/jobs/{job_id}/package")
def get_package(job_id: str) -> Response:
    """Zip of the optimised asset: GLB (triangles) + FBX and OBJ (quads) + PNG maps."""
    import io
    import zipfile

    job = job_manager.get(job_id)
    if job is None or job.package_dir is None or not job.package_dir.exists():
        raise HTTPException(404, "no optimised package for this job")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted(job.package_dir.iterdir()):
            if f.is_file() and not f.name.startswith("_"):
                z.write(f, f.name)
    return Response(
        buf.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="creativelabsstudio-asset.zip"'},
    )


@app.get("/api/jobs/{job_id}", response_model=JobResponse)
def get_job(job_id: str) -> JobResponse:
    job = job_manager.get(job_id)
    if job is None:
        raise HTTPException(404, "job not found")
    return _to_response(job)


@app.get("/api/jobs/{job_id}/image")
def get_image(job_id: str) -> FileResponse:
    job = job_manager.get(job_id)
    if job is None or job.image_path is None:
        raise HTTPException(404, "image not ready")
    return FileResponse(job.image_path, media_type="image/png")


@app.get("/api/jobs/{job_id}/source-image")
def get_source_image(job_id: str) -> FileResponse:
    job = job_manager.get(job_id)
    if job is None or job.raw_path is None:
        raise HTTPException(404, "no un-masked source for this image")
    return FileResponse(job.raw_path, media_type="image/png")


@app.get("/api/jobs/{job_id}/mesh")
def get_mesh(job_id: str) -> FileResponse:
    job = job_manager.get(job_id)
    if job is None or job.mesh_path is None:
        raise HTTPException(404, "mesh not ready")
    return FileResponse(job.mesh_path, media_type="model/gltf-binary")
