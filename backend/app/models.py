from enum import Enum

from pydantic import BaseModel


class JobStatus(str, Enum):
    QUEUED = "queued"
    RUNNING = "running"
    DONE = "done"
    FAILED = "failed"
    CANCELLED = "cancelled"


class GenerateImageRequest(BaseModel):
    prompt: str
    negative_prompt: str | None = None
    seed: int | None = None


class RefineImageRequest(BaseModel):
    image_job_id: str
    prompt: str
    negative_prompt: str | None = None
    strength: float = 0.6  # 0-1: how much the image changes vs. stays
    seed: int | None = None


class GenerateMeshRequest(BaseModel):
    image_job_id: str
    resolution: int = 1024
    remesh: str = "triangle"  # "none" | "triangle" | "quad" (sf3d only; other backends ignore)
    vertex_count: int = -1  # -1 = no target/reduction


class RefineMeshRequest(BaseModel):
    mesh_job_id: str
    resolution: int = 1536
    remesh: str = "quad"
    vertex_count: int = -1


class OptimizeMeshRequest(BaseModel):
    mesh_job_id: str
    target_tris: int = 12000  # aim; the hard cap below is never exceeded
    max_tris: int = 15000
    resolution: int = 2048  # baked texture size


class CleanMeshRequest(BaseModel):
    mesh_job_id: str


class TextureMeshRequest(BaseModel):
    mesh_job_id: str
    # extra photos of the same product: {"right"|"back"|"left"|"top"|"bottom": image_job_id}
    views: dict[str, str] = {}


class JobResponse(BaseModel):
    job_id: str
    kind: str
    status: JobStatus
    stage: str = ""
    progress: float = 0.0
    error: str | None = None
    image_url: str | None = None
    mesh_url: str | None = None
    info: str | None = None  # short result summary (e.g. optimisation stats)
    queue_ahead: int = 0  # jobs that must finish before this one starts
    queue_blocker: str | None = None  # what the running job ahead is doing
    source_url: str | None = None  # un-masked photo aligned to image_url (for the image editor)
