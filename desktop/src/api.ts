import type { TopologyData } from "./topology";

export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";
export type JobKind = "image" | "mesh";
export type RemeshOption = "none" | "triangle" | "quad";

export interface JobResponse {
  job_id: string;
  kind: JobKind | "";
  status: JobStatus;
  stage: string;
  progress: number;
  error: string | null;
  image_url: string | null;
  mesh_url: string | null;
  source_url?: string | null;
  info?: string | null;
  queue_ahead?: number;
  queue_blocker?: string | null;
}

// Falls back to the fixed dev port when running as a plain web page (e.g. in
// a browser preview) rather than inside Electron, where the port is injected
// via preload in case it ever needs to become dynamic.
const DEFAULT_BACKEND_URL = "http://127.0.0.1:8791";

let cachedBaseUrl: string | null = null;

async function baseUrl(): Promise<string> {
  if (cachedBaseUrl) return cachedBaseUrl;
  // `?backend=http://127.0.0.1:PORT` lets a plain browser tab talk to another backend (e.g. a placeholder one for UI tests).
  const override = new URLSearchParams(window.location.search).get("backend");
  cachedBaseUrl = window.labs ? await window.labs.getBackendUrl() : override || DEFAULT_BACKEND_URL;
  return cachedBaseUrl;
}

async function postJson(path: string, body: unknown): Promise<JobResponse> {
  const url = await baseUrl();
  const res = await fetch(`${url}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} failed: ${res.status}`);
  return res.json();
}

export async function generateImage(
  prompt: string,
  negativePrompt: string,
  seed?: number,
): Promise<JobResponse> {
  return postJson("/api/generate-image", {
    prompt,
    negative_prompt: negativePrompt.trim() || null,
    seed,
  });
}

export async function refineImage(
  imageJobId: string,
  prompt: string,
  strength: number,
  negativePrompt = "",
  seed?: number,
): Promise<JobResponse> {
  return postJson("/api/refine-image", {
    image_job_id: imageJobId,
    prompt,
    negative_prompt: negativePrompt.trim() || null,
    strength,
    seed,
  });
}

export async function uploadImage(file: File): Promise<JobResponse> {
  const url = await baseUrl();
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(`${url}/api/upload-image`, { method: "POST", body: form });
  if (!res.ok) throw new Error(`upload-image failed: ${res.status}`);
  return res.json();
}

/** Stores an image edited in the in-app editor as a new, ready-to-use image job (no background removal). */
export async function saveEditedImage(png: Blob, sourceJobId: string): Promise<JobResponse> {
  const url = await baseUrl();
  const form = new FormData();
  form.append("file", new File([png], "edited.png", { type: "image/png" }));
  form.append("source_job_id", sourceJobId);
  const res = await fetch(`${url}/api/save-image`, { method: "POST", body: form });
  if (!res.ok) throw new Error(`save-image failed: ${res.status}`);
  return res.json();
}

export async function generateMesh(
  imageJobId: string,
  resolution = 1024,
  remesh: RemeshOption = "triangle",
  vertexCount = -1,
): Promise<JobResponse> {
  return postJson("/api/generate-mesh", {
    image_job_id: imageJobId,
    resolution,
    remesh,
    vertex_count: vertexCount,
  });
}

export async function refineMesh(
  meshJobId: string,
  resolution = 1536,
  remesh: RemeshOption = "quad",
  vertexCount = -1,
): Promise<JobResponse> {
  return postJson("/api/refine-mesh", {
    mesh_job_id: meshJobId,
    resolution,
    remesh,
    vertex_count: vertexCount,
  });
}

export interface Capabilities {
  backend: string;
  textured: boolean;
  remesh: boolean;
  texturing?: boolean;
  optimize?: boolean;
}

export async function getCapabilities(): Promise<Capabilities> {
  const url = await baseUrl();
  const res = await fetch(`${url}/api/capabilities`);
  if (!res.ok) throw new Error(`capabilities failed: ${res.status}`);
  return res.json();
}

export interface GpuState {
  temp_c: number;
  sm_mhz: number;
  max_mhz: number;
  speed: number; // current clock / max clock
  power_w: number;
  throttled: boolean;
}

export async function getGpu(): Promise<GpuState | null> {
  try {
    const url = await baseUrl();
    const res = await fetch(`${url}/api/gpu`);
    if (!res.ok) return null;
    const g = await res.json();
    return g && typeof g.temp_c === "number" ? g : null;
  } catch {
    return null;
  }
}

/** Paints PBR textures onto a finished (untextured) mesh from its source image. */
export type AngleView = "back" | "left" | "right" | "top" | "bottom";

export async function textureMesh(meshJobId: string, views: Partial<Record<AngleView, string>> = {}): Promise<JobResponse> {
  return postJson("/api/texture-mesh", { mesh_job_id: meshJobId, views });
}

/** Stops a job: queued ones are dropped, running ones stop at their next checkpoint (seconds). */
export async function cancelJob(jobId: string): Promise<JobResponse> {
  return postJson(`/api/jobs/${jobId}/cancel`, {});
}

/** Stops every job ahead of this one in the queue so it starts next. */
export async function fasttrackJob(jobId: string): Promise<JobResponse> {
  return postJson(`/api/jobs/${jobId}/fasttrack`, {});
}

type JobListener = (job: JobResponse) => void;
const jobListeners = new Set<JobListener>();
/** Receive every polled job update (used for the queue / cancel controls). */
export function subscribeJobUpdates(listener: JobListener): () => void {
  jobListeners.add(listener);
  return () => jobListeners.delete(listener);
}

/** Cuts a ground plate off an existing shape (instant). */
export async function cleanMesh(meshJobId: string): Promise<JobResponse> {
  return postJson("/api/clean-mesh", { mesh_job_id: meshJobId });
}

/** What is done to a copy of the high-poly before remeshing and baking, so its flaws stay out of the normal map. */
export interface SourceCleanup {
  /** shade it smooth: generated meshes carry no normals, so every facet would be baked */
  shadeSmooth: boolean;
  /** volume-preserving smoothing passes against ripples and dents (0 = off) */
  smoothing: number;
  /** Catmull-Clark levels, applied after smoothing (0-2) */
  subdivide: number;
}

export const DEFAULT_CLEANUP: SourceCleanup = { shadeSmooth: true, smoothing: 0, subdivide: 0 };

/** Retopology under the triangle cap + UVs + baked maps (Blender add-on, headless). */
export async function optimizeMesh(
  meshJobId: string,
  targetTris = 12000,
  maxTris = 15000,
  resolution = 2048,
  cleanup: SourceCleanup = DEFAULT_CLEANUP,
): Promise<JobResponse> {
  return postJson("/api/optimize-mesh", {
    mesh_job_id: meshJobId,
    target_tris: targetTris,
    max_tris: maxTris,
    resolution,
    shade_smooth: cleanup.shadeSmooth,
    smooth_passes: cleanup.smoothing,
    subdivide: cleanup.subdivide,
  });
}

/** The optimised mesh as polygons with UVs and seams (the GLB only has triangles). */
export async function getTopology(jobId: string): Promise<TopologyData> {
  const res = await fetch(await resolveAssetUrl(`/api/jobs/${jobId}/topology`));
  if (!res.ok) throw new Error(`could not read the mesh layout (${res.status})`);
  return res.json();
}

/** Unwraps an optimised mesh along `seams`: a UV preview, or with `bake` a new textured version. */
export async function unwrapMesh(meshJobId: string, seams: [number, number][], bake: boolean): Promise<JobResponse> {
  return postJson("/api/unwrap-mesh", { mesh_job_id: meshJobId, seams, bake });
}

/** Zip with GLB, FBX, OBJ and PNG maps of an optimised job. */
export async function packageUrl(jobId: string): Promise<string> {
  return resolveAssetUrl(`/api/jobs/${jobId}/package`);
}

export async function getJob(jobId: string): Promise<JobResponse> {
  const url = await baseUrl();
  const res = await fetch(`${url}/api/jobs/${jobId}`);
  if (!res.ok) throw new Error(`job fetch failed: ${res.status}`);
  return res.json();
}

export async function resolveAssetUrl(path: string): Promise<string> {
  const url = await baseUrl();
  return `${url}${path}`;
}

/** Polls a job until it's done or failed, streaming updates via onUpdate.
 * Returns a cancel function; call it to stop polling early (e.g. on unmount). */
export function pollJob(jobId: string, onUpdate: (job: JobResponse) => void, intervalMs = 400): () => void {
  let cancelled = false;

  const tick = async () => {
    if (cancelled) return;
    try {
      const job = await getJob(jobId);
      if (cancelled) return;
      jobListeners.forEach((l) => l(job));
      onUpdate(job);
      if (job.status === "done" || job.status === "failed" || job.status === "cancelled") return;
    } catch (err) {
      if (!cancelled) {
        onUpdate({
          job_id: jobId,
          kind: "",
          status: "failed",
          stage: "",
          progress: 0,
          error: err instanceof Error ? err.message : String(err),
          image_url: null,
          mesh_url: null,
        });
      }
      return;
    }
    if (!cancelled) setTimeout(tick, intervalMs);
  };

  tick();
  return () => {
    cancelled = true;
  };
}

export async function getModels(): Promise<ModelStatus & { image_model: ImageModelChoice | null }> {
  const url = await baseUrl();
  const res = await fetch(`${url}/api/models`);
  if (!res.ok) throw new Error(`models failed: ${res.status}`);
  return res.json();
}
