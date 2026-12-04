from __future__ import annotations

import io
import threading
import uuid
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from PIL import Image

from . import gpu
from .models import JobStatus
from .pipeline import get_pipeline, normalize_mesh

OUTPUT_DIR = Path(__file__).resolve().parent.parent / "outputs"
OUTPUT_DIR.mkdir(exist_ok=True)

# How many mesh jobs' latents to keep around for a possible refine. Each entry
# is small relative to VRAM/RAM, but there's no reason to keep them forever.
MAX_CACHED_LATENTS = 5

JobKind = Literal["image", "mesh"]


class JobCancelled(Exception):
    """Raised from a progress callback to stop a running job at its next checkpoint."""


@dataclass
class Job:
    id: str
    kind: JobKind
    status: JobStatus = JobStatus.QUEUED
    stage: str = ""
    progress: float = 0.0
    error: str | None = None

    # image jobs
    prompt: str | None = None
    negative_prompt: str | None = None
    seed: int | None = None
    strength: float = 0.6
    image_path: Path | None = None
    raw_path: Path | None = None  # un-masked photo aligned to image_path (optional)

    # mesh jobs (source_image_job_id is also reused by image-refine jobs, to
    # point at the concept image being iterated on)
    source_image_job_id: str | None = None
    resolution: int = 1024
    remesh: str = "none"
    vertex_count: int = -1
    mesh_path: Path | None = None

    info: str | None = None
    package_dir: Path | None = None
    source_mesh: Path | None = None  # the high-poly an optimised asset was baked from
    cancel_requested: bool = False
    lock: threading.Lock = field(default_factory=threading.Lock)


class JobManager:
    def __init__(self, max_workers: int = 1) -> None:
        # A single worker keeps GPU-bound generations from overlapping and
        # thrashing VRAM; the queue still accepts requests instantly.
        self._executor = ThreadPoolExecutor(max_workers=max_workers)
        self._jobs: dict[str, Job] = {}
        self._latents: OrderedDict[str, Any] = OrderedDict()

    def get(self, job_id: str) -> Job | None:
        return self._jobs.get(job_id)

    def _begin(self, job: Job, cool: bool = False) -> bool:
        """Mark a job running; False if it was cancelled while it waited in the queue.

        cool=True (heavy GPU jobs): wait for a hot, throttled GPU to cool down first."""
        with job.lock:
            if job.status == JobStatus.CANCELLED or job.cancel_requested:
                job.status = JobStatus.CANCELLED
                job.stage = "cancelled"
                return False
            job.status = JobStatus.RUNNING
        if cool:
            def set_stage(text: str) -> None:
                job.stage = text

            gpu.wait_until_cool(set_stage, lambda: job.cancel_requested)
            if job.cancel_requested:
                job.status = JobStatus.CANCELLED
                job.stage = "cancelled"
                return False
        return True

    def _finish_cancelled(self, job: Job) -> None:
        with job.lock:
            job.status = JobStatus.CANCELLED
            job.stage = "cancelled"
        try:  # release whatever the interrupted job still held on the GPU
            import gc

            import torch

            gc.collect()
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:  # noqa: BLE001
            pass

    def cancel(self, job: Job) -> None:
        """Queued jobs are dropped at once; a running job stops at its next progress checkpoint
        (every denoising step, so within seconds for shape/texture jobs)."""
        with job.lock:
            if job.status == JobStatus.QUEUED:
                job.status = JobStatus.CANCELLED
                job.stage = "cancelled"
            elif job.status == JobStatus.RUNNING:
                job.cancel_requested = True
                job.stage = "stopping…"

    def fasttrack(self, job: Job) -> int:
        """Cancel everything ahead of `job` so it starts as soon as the GPU frees up."""
        count = 0
        for other in list(self._jobs.values()):
            if other.id == job.id:
                break
            if other.status in (JobStatus.QUEUED, JobStatus.RUNNING):
                self.cancel(other)
                count += 1
        return count

    def queue_info(self, job: Job) -> tuple[int, str]:
        """How many jobs are ahead of `job` (running + queued earlier) and what the running one is doing."""
        ahead = 0
        running = ""
        for other in list(self._jobs.values()):
            if other.id == job.id:
                break
            if other.status == JobStatus.RUNNING:
                ahead += 1
                running = f"{other.kind} job: {other.stage or 'working'}"
            elif other.status == JobStatus.QUEUED:
                ahead += 1
        return ahead, running

    def snapshot(self) -> list[dict]:
        """Unfinished jobs, oldest first (for the queue endpoint)."""
        return [
            {"job_id": j.id, "kind": j.kind, "status": j.status.value, "stage": j.stage, "progress": round(j.progress, 2)}
            for j in list(self._jobs.values())
            if j.status in (JobStatus.QUEUED, JobStatus.RUNNING)
        ]

    def create_image(self, prompt: str, negative_prompt: str | None, seed: int | None) -> Job:
        job = Job(
            id=str(uuid.uuid4()),
            kind="image",
            prompt=prompt,
            negative_prompt=negative_prompt,
            seed=seed,
        )
        self._jobs[job.id] = job
        self._executor.submit(self._run_image, job)
        return job

    def create_upload(self, image_bytes: bytes) -> Job:
        """Skips SDXL entirely: the user supplied their own reference photo,
        which just needs the same background-removal/framing pass a
        generated concept image gets before going to image_to_mesh."""
        job = Job(id=str(uuid.uuid4()), kind="image")
        self._jobs[job.id] = job
        self._executor.submit(self._run_upload, job, image_bytes)
        return job

    def create_saved_image(self, image_bytes: bytes, source_job_id: str | None) -> Job:
        """An image edited in the app's image editor: already masked and colour
        corrected, so it is stored as-is (no background removal) and is
        immediately ready for mesh generation."""
        job = Job(id=str(uuid.uuid4()), kind="image")
        image = Image.open(io.BytesIO(image_bytes))
        image.load()
        out_path = OUTPUT_DIR / f"{job.id}.png"
        image.convert("RGBA").save(out_path)
        source = self.get(source_job_id) if source_job_id else None
        job.image_path = out_path
        job.raw_path = source.raw_path if source else None
        job.status = JobStatus.DONE
        job.stage = "done"
        job.progress = 1.0
        self._jobs[job.id] = job
        return job

    def _store_raw(self, job: Job, pipeline) -> None:
        raw = getattr(pipeline, "last_raw", None)
        if raw is not None:
            path = OUTPUT_DIR / f"{job.id}_raw.png"
            raw.save(path)
            job.raw_path = path

    def create_image_refine(
        self,
        image_job_id: str,
        prompt: str,
        negative_prompt: str | None,
        strength: float,
        seed: int | None,
    ) -> Job:
        source = self.get(image_job_id)
        if source is None or source.image_path is None:
            raise ValueError("source image job not found or not ready")
        job = Job(
            id=str(uuid.uuid4()),
            kind="image",
            source_image_job_id=image_job_id,
            prompt=prompt,
            negative_prompt=negative_prompt,
            strength=strength,
            seed=seed,
        )
        self._jobs[job.id] = job
        self._executor.submit(self._run_image_refine, job, source.image_path)
        return job

    def create_mesh(self, image_job_id: str, resolution: int, remesh: str = "none", vertex_count: int = -1) -> Job:
        source = self.get(image_job_id)
        if source is None or source.image_path is None:
            raise ValueError("source image job not found or not ready")
        job = Job(
            id=str(uuid.uuid4()),
            kind="mesh",
            source_image_job_id=image_job_id,
            resolution=resolution,
            remesh=remesh,
            vertex_count=vertex_count,
        )
        self._jobs[job.id] = job
        self._executor.submit(self._run_mesh_from_image, job, source.image_path)
        return job

    def create_refine(
        self, mesh_job_id: str, resolution: int, remesh: str = "none", vertex_count: int = -1
    ) -> Job:
        if mesh_job_id not in self._latents:
            raise ValueError("no cached latent for that mesh job (it may have been evicted)")
        origin = self.get(mesh_job_id)
        job = Job(
            id=str(uuid.uuid4()),
            kind="mesh",
            source_image_job_id=origin.source_image_job_id if origin else None,
            resolution=resolution,
            remesh=remesh,
            vertex_count=vertex_count,
        )
        self._jobs[job.id] = job
        self._executor.submit(self._run_refine, job, self._latents[mesh_job_id])
        return job

    VIEW_INDEX = {"right": 1, "back": 2, "left": 3, "top": 4, "bottom": 5}

    def create_texture(self, mesh_job_id: str, views: dict[str, str] | None = None) -> Job:
        """Paint PBR textures on a finished mesh using the image it was generated from."""
        mesh_job = self.get(mesh_job_id)
        if mesh_job is None or mesh_job.mesh_path is None:
            raise ValueError("mesh job not found or not ready")
        image_job = self.get(mesh_job.source_image_job_id) if mesh_job.source_image_job_id else None
        if image_job is None or image_job.image_path is None:
            raise ValueError("the image this mesh was generated from is no longer available")
        refs: dict[int, Path] = {}
        for name, image_job_id in (views or {}).items():
            idx = self.VIEW_INDEX.get(name)
            extra = self.get(image_job_id)
            if idx is None:
                raise ValueError(f"unknown view '{name}' (use right, back, left, top or bottom)")
            if extra is None or extra.image_path is None:
                raise ValueError(f"the photo for '{name}' is not ready")
            refs[idx] = extra.image_path
        job = Job(
            id=str(uuid.uuid4()),
            kind="mesh",
            source_image_job_id=image_job.id,
            resolution=mesh_job.resolution,
        )
        self._jobs[job.id] = job
        self._executor.submit(self._run_texture, job, mesh_job.mesh_path, image_job.image_path, refs)
        return job

    def _run_texture(self, job: Job, mesh_path: Path, image_path: Path, refs: dict[int, Path] | None = None) -> None:
        if not self._begin(job, cool=True):
            return
        try:
            pipeline = get_pipeline()
            mesh = pipeline.texture_mesh(
                mesh_path, image_path, OUTPUT_DIR / f"{job.id}_tex", self._progress_reporter(job), reference_views=refs or None
            )
            normalize_mesh(mesh)
            out_path = OUTPUT_DIR / f"{job.id}.glb"
            mesh.export(out_path)
            report = getattr(pipeline, "last_reference_report", {}) or {}
            used = [k[5:] for k, v in report.items() if k.startswith("used_") and v]
            rejected = [k for k, v in report.items() if k.startswith("rejected_") and v]
            note = ""
            if used:
                note = "Real photos matched to: " + ", ".join(used)
            if rejected:
                n = len(rejected)
                note += (" - " if note else "") + f"{n} photo{'s' if n > 1 else ''} did not match the shape and {'were' if n > 1 else 'was'} left out"
            with job.lock:
                job.info = note or None
                job.mesh_path = out_path
                job.progress = 1.0
                job.stage = "done"
                job.status = JobStatus.DONE
        except JobCancelled:
            self._finish_cancelled(job)
        except Exception as exc:  # noqa: BLE001
            with job.lock:
                job.status = JobStatus.FAILED
                job.error = str(exc)

    def create_cleanup(self, mesh_job_id: str) -> Job:
        """Remove a ground plate from an existing (untextured) shape. CPU only and fast, so it runs
        inline instead of waiting in the GPU queue. Uses a lower threshold than the automatic pass
        because the user asked for it explicitly."""
        import numpy as np
        import trimesh

        from .mesh_cleanup import remove_base_plate

        mesh_job = self.get(mesh_job_id)
        if mesh_job is None or mesh_job.mesh_path is None:
            raise ValueError("mesh job not found or not ready")
        mesh = trimesh.load(mesh_job.mesh_path, force="mesh")
        report: dict = {}
        cleaned = remove_base_plate(mesh, min_ratio=1.3, report=report)
        removed = len(cleaned.faces) != len(mesh.faces) or "separate_plate_removed" in report
        if removed:
            cleaned.visual.vertex_colors = np.tile([190, 190, 195, 255], (len(cleaned.vertices), 1))
            normalize_mesh(cleaned)
        job = Job(
            id=str(uuid.uuid4()),
            kind="mesh",
            source_image_job_id=mesh_job.source_image_job_id,
            resolution=mesh_job.resolution,
            remesh=mesh_job.remesh,
            vertex_count=mesh_job.vertex_count,
        )
        out_path = OUTPUT_DIR / f"{job.id}.glb"
        (cleaned if removed else mesh).export(out_path)
        job.mesh_path = out_path
        job.info = "Floor plate removed" if removed else "No floor plate found"
        job.progress, job.stage, job.status = 1.0, "done", JobStatus.DONE
        self._jobs[job.id] = job
        return job

    def create_optimize(
        self, mesh_job_id: str, target_tris: int, max_tris: int, resolution: int, cleanup: tuple[int, int, int] = (1, 0, 0)
    ) -> Job:
        mesh_job = self.get(mesh_job_id)
        if mesh_job is None or mesh_job.mesh_path is None:
            raise ValueError("mesh job not found or not ready")
        job = Job(id=str(uuid.uuid4()), kind="mesh", source_image_job_id=mesh_job.source_image_job_id, resolution=resolution)
        self._jobs[job.id] = job
        self._executor.submit(self._run_optimize, job, mesh_job.mesh_path, target_tris, max_tris, resolution, cleanup)
        return job

    def _run_optimize(
        self, job: Job, mesh_path: Path, target_tris: int, max_tris: int, resolution: int, cleanup: tuple[int, int, int]
    ) -> None:
        if not self._begin(job):
            return
        try:
            from .optimize import run_optimize

            out_dir = OUTPUT_DIR / f"{job.id}_opt"
            result = run_optimize(
                mesh_path, out_dir, target_tris, max_tris, resolution, self._progress_reporter(job), cleanup
            )
            self._finish_asset(job, out_dir, result, mesh_path)
        except JobCancelled:
            self._finish_cancelled(job)
        except Exception as exc:  # noqa: BLE001
            with job.lock:
                job.status = JobStatus.FAILED
                job.error = str(exc)

    def create_unwrap(self, mesh_job_id: str, seams: list[tuple[int, int]], bake: bool) -> Job:
        """Unwrap an optimised asset along edited seams: a quick UV preview, or (bake) a new textured version."""
        from .optimize import SOURCE_BLEND

        origin = self.get(mesh_job_id)
        if origin is None or origin.package_dir is None or origin.source_mesh is None:
            raise ValueError("optimise the mesh first: seams can only be edited on an optimised version")
        if not (origin.package_dir / SOURCE_BLEND).exists():
            raise ValueError("the files of that optimised version are gone; optimise it again")
        job = Job(id=str(uuid.uuid4()), kind="mesh", source_image_job_id=origin.source_image_job_id, resolution=origin.resolution)
        self._jobs[job.id] = job
        self._executor.submit(self._run_unwrap, job, origin.source_mesh, origin.package_dir, seams, bake)
        return job

    def _run_unwrap(self, job: Job, source_mesh: Path, previous_dir: Path, seams: list[tuple[int, int]], bake: bool) -> None:
        if not self._begin(job):
            return
        try:
            from .optimize import run_unwrap

            out_dir = OUTPUT_DIR / f"{job.id}_opt"
            result = run_unwrap(source_mesh, previous_dir, out_dir, seams, bake, job.resolution, self._progress_reporter(job))
            if bake:
                self._finish_asset(job, out_dir, result, source_mesh)
                return
            with job.lock:  # preview: only the new UV layout, no mesh version
                job.package_dir = out_dir
                job.info = self._asset_info(result, None)
                job.progress = 1.0
                job.stage = "done"
                job.status = JobStatus.DONE
        except JobCancelled:
            self._finish_cancelled(job)
        except Exception as exc:  # noqa: BLE001
            with job.lock:
                job.status = JobStatus.FAILED
                job.error = str(exc)

    @staticmethod
    def _asset_info(result: dict, resolution: int | None) -> str:
        uv = result.get("uv", {})
        info = (
            f"{result['tris']:,} tris, {result['quads']:,} quads - {uv.get('islands', '?')} UV islands, "
            f"{round(uv.get('coverage', 0) * 100)}% UV coverage"
        )
        if resolution:
            info = f"{info} - {resolution}px maps"
        source = result.get("source", {})
        cleaned = [
            text
            for text, used in (
                ("shade smooth", source.get("source_shade_smooth")),
                (f"{source.get('source_smooth_passes')} smoothing passes", source.get("source_smooth_passes")),
                (f"subdivided x{source.get('source_subdivide')}", source.get("source_subdivide")),
            )
            if used
        ]
        return f"{info} - source: {', '.join(cleaned)}" if cleaned and resolution else info

    def _finish_asset(self, job: Job, out_dir: Path, result: dict, source_mesh: Path) -> None:
        final = OUTPUT_DIR / f"{job.id}.glb"
        final.write_bytes((out_dir / result["glb"]).read_bytes())
        with job.lock:
            job.mesh_path = final
            job.package_dir = out_dir
            job.source_mesh = source_mesh
            job.info = self._asset_info(result, job.resolution)
            job.progress = 1.0
            job.stage = "done"
            job.status = JobStatus.DONE

    def _cache_latent(self, job_id: str, latent: Any) -> None:
        self._latents[job_id] = latent
        self._latents.move_to_end(job_id)
        while len(self._latents) > MAX_CACHED_LATENTS:
            self._latents.popitem(last=False)

    def _progress_reporter(self, job: Job):
        governor = gpu.Governor()

        def set_stage(text: str) -> None:
            job.stage = text

        def on_progress(stage: str, progress: float) -> None:
            with job.lock:
                if job.cancel_requested:
                    raise JobCancelled()
                job.stage = stage
                job.progress = progress
            governor.check(set_stage, lambda: job.cancel_requested)
            if job.cancel_requested:
                raise JobCancelled()

        return on_progress

    def _run_image(self, job: Job) -> None:
        if not self._begin(job):
            return
        try:
            pipeline = get_pipeline()
            image = pipeline.generate_image(
                job.prompt, job.negative_prompt, job.seed, self._progress_reporter(job)
            )
            out_path = OUTPUT_DIR / f"{job.id}.png"
            image.save(out_path)
            self._store_raw(job, pipeline)
            with job.lock:
                job.image_path = out_path
                job.progress = 1.0
                job.stage = "done"
                job.status = JobStatus.DONE
        except JobCancelled:
            self._finish_cancelled(job)
        except Exception as exc:  # noqa: BLE001 - surface any failure to the client
            with job.lock:
                job.status = JobStatus.FAILED
                job.error = str(exc)

    def _run_upload(self, job: Job, image_bytes: bytes) -> None:
        if not self._begin(job):
            return
        try:
            pipeline = get_pipeline()
            image = Image.open(io.BytesIO(image_bytes))
            image.load()  # force-decode while the BytesIO buffer is still alive
            processed = pipeline.preprocess_image(image, self._progress_reporter(job))
            out_path = OUTPUT_DIR / f"{job.id}.png"
            processed.save(out_path)
            self._store_raw(job, pipeline)
            with job.lock:
                job.image_path = out_path
                job.progress = 1.0
                job.stage = "done"
                job.status = JobStatus.DONE
        except JobCancelled:
            self._finish_cancelled(job)
        except Exception as exc:  # noqa: BLE001
            with job.lock:
                job.status = JobStatus.FAILED
                job.error = str(exc)

    def _run_image_refine(self, job: Job, source_image_path: Path) -> None:
        if not self._begin(job):
            return
        try:
            pipeline = get_pipeline()
            source_image = Image.open(source_image_path)
            image = pipeline.refine_image(
                source_image, job.prompt, job.negative_prompt, job.strength, job.seed, self._progress_reporter(job)
            )
            out_path = OUTPUT_DIR / f"{job.id}.png"
            image.save(out_path)
            self._store_raw(job, pipeline)
            with job.lock:
                job.image_path = out_path
                job.progress = 1.0
                job.stage = "done"
                job.status = JobStatus.DONE
        except JobCancelled:
            self._finish_cancelled(job)
        except Exception as exc:  # noqa: BLE001
            with job.lock:
                job.status = JobStatus.FAILED
                job.error = str(exc)

    def _run_mesh_from_image(self, job: Job, image_path: Path) -> None:
        if not self._begin(job, cool=True):
            return
        try:
            pipeline = get_pipeline()
            image = Image.open(image_path)
            mesh, latent = pipeline.image_to_mesh(
                image, job.resolution, self._progress_reporter(job), job.remesh, job.vertex_count
            )
            normalize_mesh(mesh)
            out_path = OUTPUT_DIR / f"{job.id}.glb"
            mesh.export(out_path)
            self._cache_latent(job.id, latent)
            with job.lock:
                job.mesh_path = out_path
                job.progress = 1.0
                job.stage = "done"
                job.status = JobStatus.DONE
        except JobCancelled:
            self._finish_cancelled(job)
        except Exception as exc:  # noqa: BLE001
            with job.lock:
                job.status = JobStatus.FAILED
                job.error = str(exc)

    def _run_refine(self, job: Job, latent: Any) -> None:
        if not self._begin(job, cool=True):
            return
        try:
            pipeline = get_pipeline()
            mesh = pipeline.refine_mesh(
                latent, job.resolution, self._progress_reporter(job), job.remesh, job.vertex_count
            )
            normalize_mesh(mesh)
            out_path = OUTPUT_DIR / f"{job.id}.glb"
            mesh.export(out_path)
            self._cache_latent(job.id, latent)
            with job.lock:
                job.mesh_path = out_path
                job.progress = 1.0
                job.stage = "done"
                job.status = JobStatus.DONE
        except JobCancelled:
            self._finish_cancelled(job)
        except Exception as exc:  # noqa: BLE001
            with job.lock:
                job.status = JobStatus.FAILED
                job.error = str(exc)


job_manager = JobManager()
