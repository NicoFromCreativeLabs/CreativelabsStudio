import { useEffect, useRef, useState } from "react";
import {
  generateImage,
  generateMesh,
  refineImage,
  refineMesh,
  uploadImage,
  saveEditedImage,
  pollJob,
  resolveAssetUrl,
  getCapabilities,
  textureMesh,
  type AngleView,
  optimizeMesh,
  cleanMesh,
  packageUrl,
  cancelJob,
  fasttrackJob,
  subscribeJobUpdates,
  type JobResponse,
  type Capabilities,
  type JobStatus,
  type RemeshOption,
} from "./api";
import logoUrl from "./assets/logo.svg";
import { ImageEditor } from "./components/ImageEditor";
import { BusyOverlay, JobProgress, OP_TITLE, type JobOp } from "./components/JobProgress";
import { ThemeToggle } from "./components/ThemeToggle";
import { Viewer, type GizmoMode, type ViewerHandle } from "./components/Viewer";

interface StageJob {
  id: string;
  status: JobStatus;
  stage: string;
  progress: number;
  url: string | null;
  sourceUrl?: string | null;
  textured?: boolean;
  optimized?: boolean;
  info?: string | null;
  resolution?: number;
  remesh?: RemeshOption;
  vertexCount?: number;
}

// Every finished mesh (shape, floor removed, textured, optimized…) is kept, so you can step back or switch versions.
interface MeshVersion {
  job: StageJob;
  url: string;
  label: string;
}

function versionLabel(job: StageJob): string {
  if (job.optimized) {
    const tris = job.info?.match(/^([\d,]+) tris/)?.[1];
    return tris ? `Optimized · ${tris} tris` : "Optimized";
  }
  if (job.textured) return "Textured";
  if (job.info?.startsWith("Floor plate removed")) return "Floor removed";
  return "Shape";
}

// Optimize detail levels: target triangles and hard cap passed to the Blender pipeline.
const OPT_LEVELS = {
  light: { target: 5000, max: 6500, label: "Light (<6.5K tris)" },
  standard: { target: 12000, max: 15000, label: "Standard (<15K tris)" },
  detailed: { target: 24000, max: 30000, label: "Detailed (<30K tris)" },
} as const;
type OptLevel = keyof typeof OPT_LEVELS;

// These are texture bake-resolution tiers (pixels), matching SF3D's own
// recommended default of 1024 — not a marching-cubes grid resolution.
const DEFAULT_RESOLUTION = 1024;
const RESOLUTION_STEP = 512;
const MAX_RESOLUTION = 2048;

function randomSeed() {
  return Math.floor(Math.random() * 2 ** 31);
}

export default function App() {
  const [prompt, setPrompt] = useState("a small wooden chair");
  const [negativePrompt, setNegativePrompt] = useState("");
  const [imageJob, setImageJob] = useState<StageJob | null>(null);
  const [meshJob, setMeshJob] = useState<StageJob | null>(null);
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [modelUrl, setModelUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adjustMode, setAdjustMode] = useState(false);
  const [gizmoMode, setGizmoMode] = useState<GizmoMode>("rotate");
  const [backendStatus, setBackendStatus] = useState<{ state: string; message: string } | null>(null);
  const [imageSource, setImageSource] = useState<"generated" | "uploaded" | null>(null);
  const [remesh, setRemesh] = useState<RemeshOption>("triangle");
  const [vertexCount, setVertexCount] = useState<number>(-1);
  const [artDirection, setArtDirection] = useState("");
  const [strength, setStrength] = useState(0.5);
  const [caps, setCaps] = useState<Capabilities | null>(null);
  // Extra photos of the same product (real angles): used as photographic texture sources.
  const [angles, setAngles] = useState<Partial<Record<AngleView, { jobId: string; url: string | null; busy: boolean }>>>({});
  const jobMeta = useRef<Record<string, { op: JobOp; startedAt: number }>>({});
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const [ping, setPing] = useState(0);
  const track = (id: string, op: JobOp) => {
    jobMeta.current[id] = { op, startedAt: Date.now() };
  };
  const [versions, setVersions] = useState<MeshVersion[]>([]);
  const [activeVersion, setActiveVersion] = useState(-1);
  const [optLevel, setOptLevel] = useState<OptLevel>("standard");
  const [live, setLive] = useState<JobResponse | null>(null); // latest poll of the active job (queue position etc.)
  const [editing, setEditing] = useState<{ imageUrl: string; sourceUrl: string | null } | null>(null);

  useEffect(() => subscribeJobUpdates(setLive), []);

  // `?motion=full` forces animations even when the OS asks for reduced motion (testing / demos).
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("motion") === "full") document.documentElement.dataset.motion = "full";
  }, []);

  useEffect(() => {
    // Backend may still be starting; retry a few times.
    let cancelled = false;
    (async () => {
      for (let i = 0; i < 30 && !cancelled; i++) {
        try {
          setCaps(await getCapabilities());
          return;
        } catch {
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!window.labs) return;
    return window.labs.onBackendStatus((status) => {
      setBackendStatus(status.state === "ok" ? null : status);
    });
  }, []);
  const cancelPoll = useRef<(() => void) | null>(null);
  const viewerRef = useRef<ViewerHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function stopPolling() {
    cancelPoll.current?.();
    cancelPoll.current = null;
  }

  // Record each finished mesh as a version (once its model URL is the one on screen).
  useEffect(() => {
    if (!meshJob || meshJob.status !== "done" || !meshJob.url || !modelUrl || !modelUrl.endsWith(meshJob.url)) return;
    const idx = versions.findIndex((v) => v.job.id === meshJob.id);
    if (idx >= 0) {
      if (idx !== activeVersion) setActiveVersion(idx);
      return;
    }
    const label = versionLabel(meshJob);
    const same = versions.filter((v) => v.label === label || v.label.startsWith(label + " ")).length;
    const next = [...versions, { job: meshJob, url: modelUrl, label: same && !meshJob.optimized ? `${label} ${same + 1}` : label }];
    setVersions(next);
    setActiveVersion(next.length - 1);
  }, [meshJob, modelUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  // A failed or cancelled step must never strand you: go back to the version you started from.
  useEffect(() => {
    if (!meshJob || (meshJob.status !== "failed" && meshJob.status !== "cancelled")) return;
    const v = versions[activeVersion];
    if (!v || v.job.id === meshJob.id) return;
    setMeshJob(v.job);
    setModelUrl(v.url);
  }, [meshJob?.status, meshJob?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  function selectVersion(i: number) {
    const v = versions[i];
    if (!v || i === activeVersion || meshJob?.status === "running" || meshJob?.status === "queued") return;
    stopPolling();
    setError(null);
    setMeshJob(v.job);
    setModelUrl(v.url);
    setActiveVersion(i);
  }

  function clearVersions() {
    setVersions([]);
    setActiveVersion(-1);
  }

  // Ctrl+Z steps back to the previous version, Ctrl+Shift+Z / Ctrl+Y forward.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || editing) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        selectVersion(activeVersion - 1);
      } else if ((k === "z" && e.shiftKey) || k === "y") {
        e.preventDefault();
        selectVersion(activeVersion + 1);
      }
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  });

  async function runImageGeneration(seed?: number) {
    setError(null);
    setMeshJob(null);
    setModelUrl(null);
    clearVersions();
    setImageSource("generated");
    stopPolling();
    try {
      const job = await generateImage(prompt.trim(), negativePrompt, seed ?? randomSeed());
      track(job.job_id, "image");
      setImageJob({ id: job.job_id, status: job.status, stage: job.stage, progress: job.progress, url: null });
      cancelPoll.current = pollJob(job.job_id, async (update) => {
        setImageJob({
          id: update.job_id,
          status: update.status,
          stage: update.stage,
          progress: update.progress,
          url: update.image_url,
          sourceUrl: update.source_url ?? null,
        });
        if (update.status === "done" && update.image_url) {
          setImageSrc(await resolveAssetUrl(update.image_url));
        } else if (update.status === "failed") {
          setError(update.error ?? "image generation failed");
        }
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function runUpload(file: File) {
    setError(null);
    setMeshJob(null);
    setModelUrl(null);
    clearVersions();
    setImageSrc(null);
    setImageSource("uploaded");
    stopPolling();
    try {
      const job = await uploadImage(file);
      track(job.job_id, "upload");
      setImageJob({ id: job.job_id, status: job.status, stage: job.stage, progress: job.progress, url: null });
      cancelPoll.current = pollJob(job.job_id, async (update) => {
        setImageJob({
          id: update.job_id,
          status: update.status,
          stage: update.stage,
          progress: update.progress,
          url: update.image_url,
          sourceUrl: update.source_url ?? null,
        });
        if (update.status === "done" && update.image_url) {
          setImageSrc(await resolveAssetUrl(update.image_url));
        } else if (update.status === "failed") {
          setError(update.error ?? "image upload failed");
        }
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function runArtDirection() {
    if (!imageJob?.url || !artDirection.trim()) return;
    setError(null);
    stopPolling();
    try {
      const job = await refineImage(imageJob.id, artDirection.trim(), strength);
      track(job.job_id, "image");
      setImageJob({ id: job.job_id, status: job.status, stage: job.stage, progress: job.progress, url: null });
      cancelPoll.current = pollJob(job.job_id, async (update) => {
        setImageJob({
          id: update.job_id,
          status: update.status,
          stage: update.stage,
          progress: update.progress,
          url: update.image_url,
          sourceUrl: update.source_url ?? null,
        });
        if (update.status === "done" && update.image_url) {
          setImageSrc(await resolveAssetUrl(update.image_url));
        } else if (update.status === "failed") {
          setError(update.error ?? "image refine failed");
        }
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function runMeshGeneration(resolution = DEFAULT_RESOLUTION) {
    if (!imageJob?.url) return;
    setError(null);
    stopPolling();
    try {
      const job = await generateMesh(imageJob.id, resolution, remesh, vertexCount);
      track(job.job_id, "shape");
      setMeshJob({
        id: job.job_id,
        status: job.status,
        stage: job.stage,
        progress: job.progress,
        url: null,
        resolution,
        remesh,
        vertexCount,
      });
      cancelPoll.current = pollJob(job.job_id, async (update) => {
        setMeshJob({
          id: update.job_id,
          status: update.status,
          stage: update.stage,
          progress: update.progress,
          url: update.mesh_url,
          resolution,
          remesh,
          vertexCount,
        });
        if (update.status === "done" && update.mesh_url) {
          setModelUrl(await resolveAssetUrl(update.mesh_url));
        } else if (update.status === "failed") {
          setError(update.error ?? "mesh generation failed");
        }
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  // Bumps texture bake resolution only, keeping this mesh's own remesh/
  // vertexCount fixed — so it can never accidentally change topology, even
  // if the live remesh dropdown has since been changed in preparation for
  // a separate Remesh action.
  async function runRetexture() {
    if (!meshJob?.url) return;
    const nextResolution = Math.min((meshJob.resolution ?? DEFAULT_RESOLUTION) + RESOLUTION_STEP, MAX_RESOLUTION);
    const meshRemesh = meshJob.remesh ?? remesh;
    const meshVertexCount = meshJob.vertexCount ?? vertexCount;
    setError(null);
    stopPolling();
    try {
      const job = await refineMesh(meshJob.id, nextResolution, meshRemesh, meshVertexCount);
      track(job.job_id, "shape");
      setMeshJob({
        id: job.job_id,
        status: job.status,
        stage: job.stage,
        progress: job.progress,
        url: null,
        resolution: nextResolution,
        remesh: meshRemesh,
        vertexCount: meshVertexCount,
      });
      cancelPoll.current = pollJob(job.job_id, async (update) => {
        setMeshJob({
          id: update.job_id,
          status: update.status,
          stage: update.stage,
          progress: update.progress,
          url: update.mesh_url,
          resolution: nextResolution,
          remesh: meshRemesh,
          vertexCount: meshVertexCount,
        });
        if (update.status === "done" && update.mesh_url) {
          setModelUrl(await resolveAssetUrl(update.mesh_url));
        } else if (update.status === "failed") {
          setError(update.error ?? "retexture failed");
        }
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  // Re-topologizes at the SAME resolution as the current mesh, using
  // whatever remesh/vertexCount is currently selected in the dropdown —
  // lets the user try a different topology without waiting for a texture
  // rebake too.
  async function runRemesh() {
    if (!meshJob?.url) return;
    const sameResolution = meshJob.resolution ?? DEFAULT_RESOLUTION;
    setError(null);
    stopPolling();
    try {
      const job = await refineMesh(meshJob.id, sameResolution, remesh, vertexCount);
      track(job.job_id, "shape");
      setMeshJob({
        id: job.job_id,
        status: job.status,
        stage: job.stage,
        progress: job.progress,
        url: null,
        resolution: sameResolution,
        remesh,
        vertexCount,
      });
      cancelPoll.current = pollJob(job.job_id, async (update) => {
        setMeshJob({
          id: update.job_id,
          status: update.status,
          stage: update.stage,
          progress: update.progress,
          url: update.mesh_url,
          resolution: sameResolution,
          remesh,
          vertexCount,
        });
        if (update.status === "done" && update.mesh_url) {
          setModelUrl(await resolveAssetUrl(update.mesh_url));
        } else if (update.status === "failed") {
          setError(update.error ?? "remesh failed");
        }
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function openEditor() {
    if (!imageJob?.url) return;
    setEditing({
      imageUrl: await resolveAssetUrl(imageJob.url),
      sourceUrl: imageJob.sourceUrl ? await resolveAssetUrl(imageJob.sourceUrl) : null,
    });
  }

  async function applyEdit(png: Blob) {
    if (!imageJob) return;
    try {
      const job = await saveEditedImage(png, imageJob.id);
      setImageJob({
        id: job.job_id,
        status: job.status,
        stage: job.stage,
        progress: job.progress,
        url: job.image_url,
        sourceUrl: job.source_url ?? null,
      });
      if (job.image_url) setImageSrc(await resolveAssetUrl(job.image_url));
      setImageSource("uploaded");
      setEditing(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  // Hunyuan paint: multiview diffusion + bake onto the current mesh (~7 min on an 8GB GPU).
  async function addAngle(view: AngleView, file: File) {
    setError(null);
    setAngles((a) => ({ ...a, [view]: { jobId: "", url: null, busy: true } }));
    try {
      const job = await uploadImage(file);
      track(job.job_id, "upload");
      pollJob(job.job_id, async (update) => {
        if (update.status === "done" && update.image_url) {
          const url = await resolveAssetUrl(update.image_url);
          setAngles((a) => ({ ...a, [view]: { jobId: update.job_id, url, busy: false } }));
        } else if (update.status === "failed" || update.status === "cancelled") {
          setAngles((a) => {
            const { [view]: _gone, ...rest } = a;
            return rest;
          });
          if (update.status === "failed") setError(update.error ?? "could not process that photo");
        }
      });
    } catch (err) {
      setAngles((a) => {
        const { [view]: _gone, ...rest } = a;
        return rest;
      });
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function removeAngle(view: AngleView) {
    setAngles((a) => {
      const { [view]: _gone, ...rest } = a;
      return rest;
    });
  }

  async function runTexture() {
    if (!meshJob?.url) return;
    const keep = { resolution: meshJob.resolution, remesh: meshJob.remesh, vertexCount: meshJob.vertexCount };
    setError(null);
    stopPolling();
    try {
      const views: Partial<Record<AngleView, string>> = {};
      (Object.keys(angles) as AngleView[]).forEach((v) => {
        const a = angles[v];
        if (a && a.jobId && !a.busy) views[v] = a.jobId;
      });
      const job = await textureMesh(meshJob.id, views);
      track(job.job_id, "texture");
      setMeshJob({ id: job.job_id, status: job.status, stage: job.stage, progress: job.progress, url: null, ...keep, textured: true });
      cancelPoll.current = pollJob(job.job_id, async (update) => {
        setMeshJob({
          id: update.job_id,
          status: update.status,
          stage: update.stage,
          progress: update.progress,
          url: update.mesh_url,
          ...keep,
          textured: true,
        });
        if (update.status === "done" && update.mesh_url) {
          setModelUrl(await resolveAssetUrl(update.mesh_url));
        } else if (update.status === "failed") {
          setError(update.error ?? "texturing failed");
        }
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  // Celebrate completions: toast + a ping ring in the viewer, with the elapsed time.
  const finished = useRef<Record<string, boolean>>({});
  useEffect(() => {
    for (const j of [imageJob, meshJob]) {
      if (!j || j.status !== "done" || finished.current[j.id]) continue;
      const meta = jobMeta.current[j.id];
      finished.current[j.id] = true;
      if (!meta) continue;
      const secs = Math.round((Date.now() - meta.startedAt) / 1000);
      const done: Record<JobOp, string> = {
        image: "Concept image ready",
        upload: "Image ready",
        shape: "3D shape ready",
        texture: "Textures ready",
        optimize: "Optimized asset ready",
      };
      setToast({ id: Date.now(), text: `${done[meta.op]} · ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` });
      if (meta.op !== "image" && meta.op !== "upload") setPing((n) => n + 1);
    }
  }, [imageJob, meshJob]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  async function stopJob(id: string) {
    try {
      await cancelJob(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function skipQueue(id: string) {
    try {
      await fasttrackJob(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  // Cut a ground plate off the current shape (instant; the new mesh keeps its source image so texturing still works).
  async function runCleanup() {
    if (!meshJob?.url) return;
    const keep = { resolution: meshJob.resolution, remesh: meshJob.remesh, vertexCount: meshJob.vertexCount };
    setError(null);
    try {
      const job = await cleanMesh(meshJob.id);
      setMeshJob({ id: job.job_id, status: job.status, stage: job.stage, progress: job.progress, url: job.mesh_url, ...keep, info: job.info });
      if (job.mesh_url) setModelUrl(await resolveAssetUrl(job.mesh_url));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  // Blender add-on pipeline, headless: retopology (<15K tris), seams/UVs, bake maps into the new UVs.
  async function runOptimize() {
    if (!meshJob?.url) return;
    const keep = { resolution: meshJob.resolution, remesh: meshJob.remesh, vertexCount: meshJob.vertexCount, textured: meshJob.textured };
    setError(null);
    stopPolling();
    try {
      const level = OPT_LEVELS[optLevel];
      const job = await optimizeMesh(meshJob.id, level.target, level.max);
      track(job.job_id, "optimize");
      setMeshJob({ id: job.job_id, status: job.status, stage: job.stage, progress: job.progress, url: null, ...keep, optimized: true });
      cancelPoll.current = pollJob(job.job_id, async (update) => {
        setMeshJob({
          id: update.job_id,
          status: update.status,
          stage: update.stage,
          progress: update.progress,
          url: update.mesh_url,
          ...keep,
          optimized: true,
          info: update.info,
        });
        if (update.status === "done" && update.mesh_url) {
          setModelUrl(await resolveAssetUrl(update.mesh_url));
        } else if (update.status === "failed") {
          setError(update.error ?? "optimisation failed");
        }
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function downloadPackage() {
    if (!meshJob?.optimized) return;
    const a = document.createElement("a");
    a.href = await packageUrl(meshJob.id);
    a.download = "creativelabsstudio-asset.zip";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function reset() {
    setAngles({});
    stopPolling();
    setImageJob(null);
    setMeshJob(null);
    clearVersions();
    setImageSrc(null);
    setModelUrl(null);
    setError(null);
    setImageSource(null);
    setArtDirection("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function handleSaveAs() {
    if (!modelUrl || !viewerRef.current) return;
    try {
      const glb = await viewerRef.current.exportGLB();
      if (window.labs) {
        await window.labs.saveMeshAs(glb);
      } else {
        // Plain browser (no Electron file dialog): trigger a normal download instead.
        const blob = new Blob([glb], { type: "model/gltf-binary" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = meshJob?.textured ? "3dlabs-textured.glb" : "3dlabs-mesh.glb";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const imageBusy = imageJob?.status === "running" || imageJob?.status === "queued";
  const meshBusy = meshJob?.status === "running" || meshJob?.status === "queued";
  const activeJob = meshBusy ? meshJob : imageBusy ? imageJob : null;
  const activeMeta = activeJob ? jobMeta.current[activeJob.id] : undefined;
  useEffect(() => {
    // Progress in the window/tab title so it is visible while you work elsewhere.
    const base = "CreativelabsStudio";
    document.title = activeJob && activeMeta ? `${Math.round(activeJob.progress * 100)}% · ${OP_TITLE[activeMeta.op]} · ${base}` : base;
    return () => {
      document.title = base;
    };
  }, [activeJob?.progress, activeJob?.id, activeMeta?.op]);
  const atMaxResolution = (meshJob?.resolution ?? 0) >= MAX_RESOLUTION;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand" title="CreativelabsGTO">
          <img src={logoUrl} alt="" />
          <span>CREATIVELABS STUDIO</span>
        </div>
        <div className="prompt-col">
          <input
            className="prompt-input"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && runImageGeneration()}
            placeholder="Describe what to generate…"
            disabled={imageBusy}
          />
          <input
            className="prompt-input negative"
            value={negativePrompt}
            onChange={(e) => setNegativePrompt(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && runImageGeneration()}
            placeholder="Avoid… (optional)"
            disabled={imageBusy}
          />
        </div>
        <button className="generate-btn" onClick={() => runImageGeneration()} disabled={imageBusy || !prompt.trim()}>
          {imageBusy ? "Generating…" : "Generate Concept"}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) runUpload(file);
          }}
        />
        <button className="upload-btn" onClick={() => fileInputRef.current?.click()} disabled={imageBusy}>
          Upload Image…
        </button>
        <ThemeToggle />
      </header>

      {!imageSrc && imageBusy && (
        <div className="concept-row">
          <div className="concept-thumb skeleton" aria-hidden="true" />
          <div className="skeleton-lines" aria-hidden="true">
            <i />
            <i />
          </div>
        </div>
      )}
      {imageSrc && (
        <div className="concept-row">
          <img className="concept-thumb" src={imageSrc} alt="Concept" />
          <div className="concept-actions">
            <button onClick={openEditor} disabled={imageBusy || meshBusy} title="Mask, restore and adjust curves on this image before making 3D">
              Edit Image…
            </button>
            {imageSource === "generated" && (
              <button onClick={() => runImageGeneration()} disabled={imageBusy || meshBusy}>
                Reroll
              </button>
            )}
            {caps?.remesh !== false && (
            <div className="remesh-group">
              <span className="remesh-label">Remesh:</span>
              {(["none", "triangle", "quad"] as const).map((option) => (
                <button
                  key={option}
                  className={remesh === option ? "active" : ""}
                  onClick={() => setRemesh(option)}
                  disabled={imageBusy || meshBusy}
                >
                  {option === "none" ? "None" : option === "triangle" ? "Triangle" : "Quad"}
                </button>
              ))}
              {remesh !== "none" && (
                <input
                  className="vertex-count-input"
                  type="number"
                  value={vertexCount}
                  onChange={(e) => setVertexCount(Number(e.target.value))}
                  disabled={imageBusy || meshBusy}
                  title="Target vertex count (-1 = automatic)"
                />
              )}
            </div>
            )}
            <button className="primary" onClick={() => runMeshGeneration()} disabled={imageBusy || meshBusy}>
              {meshJob ? "Make 3D Again" : "Make 3D"}
            </button>
          </div>
        </div>
      )}

      {imageSrc && (
        <div className="art-direction-row">
          <input
            className="prompt-input"
            value={artDirection}
            onChange={(e) => setArtDirection(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && runArtDirection()}
            placeholder="Art direction (e.g. 'more weathered, add scratches')…"
            disabled={imageBusy}
          />
          <label className="strength-label">
            Change amount
            <input
              type="range"
              min={0.1}
              max={0.9}
              step={0.05}
              value={strength}
              onChange={(e) => setStrength(Number(e.target.value))}
              disabled={imageBusy}
            />
            <span>{strength.toFixed(2)}</span>
          </label>
          <button onClick={runArtDirection} disabled={imageBusy || meshBusy || !artDirection.trim()}>
            {imageBusy ? "Applying…" : "Apply Direction"}
          </button>
        </div>
      )}

      {imageSrc && caps?.texturing && !meshJob?.textured && !meshJob?.optimized && (
        <div className="angles-row">
          <div className="angles-head">
            <strong>More photos</strong>
            <span>Optional. Add other photos of the same product, in any order: each is matched to the side it shows and aligned to the shape.</span>
          </div>
          <div className="angle-slots">
            {(["back", "left", "right", "top", "bottom"] as AngleView[]).map((view, slot) => {
              const a = angles[view];
              return (
                <label key={view} className={`angle-slot ${a?.url ? "filled" : ""} ${a?.busy ? "busy" : ""}`} title="Add another photo of the product (any angle)">
                  {a?.url ? <img src={a.url} alt={view} /> : <span className="angle-plus">{a?.busy ? "" : "+"}</span>}
                  <em>Photo {slot + 1}</em>
                  <input
                    type="file"
                    accept="image/*"
                    hidden
                    disabled={a?.busy}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) addAngle(view, f);
                      e.target.value = "";
                    }}
                  />
                  {a?.url && (
                    <button
                      className="angle-x"
                      onClick={(e) => {
                        e.preventDefault();
                        removeAngle(view);
                      }}
                      aria-label={`Remove photo ${slot + 1}`}
                    >
                      ×
                    </button>
                  )}
                </label>
              );
            })}
          </div>
        </div>
      )}

      {activeJob && activeMeta && (
        <JobProgress
          key={activeJob.id}
          op={activeMeta.op}
          status={activeJob.status}
          stage={activeJob.stage}
          progress={activeJob.progress}
          startedAt={activeMeta.startedAt}
          queueAhead={live?.job_id === activeJob.id ? (live.queue_ahead ?? 0) : 0}
          blocker={live?.job_id === activeJob.id ? live.queue_blocker : null}
          onCancel={() => stopJob(activeJob.id)}
          onSkipQueue={() => skipQueue(activeJob.id)}
        />
      )}
      {backendStatus && (
        <div className={`error-banner ${backendStatus.state === "restarting" ? "warning" : ""}`}>
          {backendStatus.message}
        </div>
      )}
      {error && <div className="error-banner">{error}</div>}

      {editing && (
        <ImageEditor
          imageUrl={editing.imageUrl}
          sourceUrl={editing.sourceUrl}
          onCancel={() => setEditing(null)}
          onApply={applyEdit}
        />
      )}

      <main className="main">
        {meshBusy && meshJob && jobMeta.current[meshJob.id] && meshJob.status === "running" && (
          <BusyOverlay hasModel={!!modelUrl} op={jobMeta.current[meshJob.id].op} progress={meshJob.progress} />
        )}
        {ping > 0 && <div key={ping} className="done-ping" aria-hidden="true" />}
        {toast && (
          <div key={toast.id} className="toast" role="status">
            <span className="toast-check" aria-hidden="true">
              ✓
            </span>
            {toast.text}
          </div>
        )}
        {meshJob?.info && meshJob.status === "done" && <div className={`asset-info ${versions.length > 1 ? "below" : ""}`}>{meshJob.info}</div>}
        {versions.length > 1 && (
          <div className="versions" role="toolbar" aria-label="Versions">
            <button
              className="version-back"
              onClick={() => selectVersion(activeVersion - 1)}
              disabled={meshBusy || activeVersion <= 0}
              title="Step back to the previous version (Ctrl+Z)"
            >
              ↶ Back
            </button>
            {versions.map((v, i) => (
              <button
                key={v.job.id}
                className={`version-chip ${i === activeVersion ? "active" : ""} ${v.job.optimized ? "opt" : ""}`}
                onClick={() => selectVersion(i)}
                disabled={meshBusy}
                title={v.job.info ?? v.label}
              >
                {v.label}
              </button>
            ))}
          </div>
        )}
        <Viewer ref={viewerRef} meshUrl={modelUrl} adjustMode={adjustMode} gizmoMode={gizmoMode} />
        {modelUrl && (
          <>
            <div className="viewer-controls gizmo-group">
              <button className={adjustMode ? "active" : ""} onClick={() => setAdjustMode((v) => !v)}>
                {adjustMode ? "Done Adjusting" : "Adjust Orientation"}
              </button>
              {adjustMode && (
                <>
                  <button className={gizmoMode === "translate" ? "active" : ""} onClick={() => setGizmoMode("translate")}>
                    Move
                  </button>
                  <button className={gizmoMode === "rotate" ? "active" : ""} onClick={() => setGizmoMode("rotate")}>
                    Rotate
                  </button>
                  <button className={gizmoMode === "scale" ? "active" : ""} onClick={() => setGizmoMode("scale")}>
                    Scale
                  </button>
                  <button onClick={() => viewerRef.current?.resetTransform()}>Reset</button>
                </>
              )}
            </div>
            <div className="viewer-controls generation-group">
              {caps?.remesh !== false && (
                <button onClick={runRemesh} disabled={meshBusy} title="Re-topologize at the same texture resolution, using the Remesh option selected above">
                  {`Remesh (${remesh === "none" ? "None" : remesh === "triangle" ? "Triangle" : "Quad"})`}
                </button>
              )}
              {caps?.texturing && (
                <button
                  className="primary"
                  onClick={runTexture}
                  disabled={meshBusy || meshJob?.textured || meshJob?.optimized}
                  title="Paint PBR textures (albedo, metallic, roughness) onto this mesh from your image. Takes about 7 minutes; keep the app open."
                >
                  {meshJob?.textured ? "Textured" : "Add Texture (~7 min)"}
                </button>
              )}
              {caps?.texturing && !meshJob?.textured && !meshJob?.optimized && (
                <button
                  onClick={runCleanup}
                  disabled={meshBusy}
                  title="Cut off a ground plate / floor slab that the model grew under the object. Instant; also runs automatically on new generations."
                >
                  Remove floor
                </button>
              )}
              {caps?.optimize && !meshJob?.optimized && (
                <select
                  className="opt-level"
                  value={optLevel}
                  onChange={(e) => setOptLevel(e.target.value as OptLevel)}
                  disabled={meshBusy}
                  title="How much detail the optimized mesh keeps. If the result looks broken or too rough, go back and try Detailed."
                >
                  {(Object.keys(OPT_LEVELS) as OptLevel[]).map((k) => (
                    <option key={k} value={k}>
                      {OPT_LEVELS[k].label}
                    </option>
                  ))}
                </select>
              )}
              {caps?.optimize && (
                <button
                  className={meshJob?.textured && !meshJob?.optimized ? "primary" : ""}
                  onClick={runOptimize}
                  disabled={meshBusy || meshJob?.optimized}
                  title={
                    meshJob?.optimized
                      ? "This is the optimized version. Pick an earlier version in the bar at the top (or press Ctrl+Z) to go back and optimize again with another detail level."
                      : "Retopologize under the triangle budget, create seams and UVs, and bake normal / base color / roughness / metallic / AO maps into the new UVs (Blender, about 1-2 minutes). The current version is kept: you can switch back at any time."
                  }
                >
                  {meshJob?.optimized ? "Optimized" : "Optimize"}
                </button>
              )}
              {meshJob?.optimized && meshJob.url && (
                <button onClick={downloadPackage} title="Download GLB + FBX + PNG maps as a .zip">
                  Download Package
                </button>
              )}
              {caps?.textured === false ? (
                <button
                  onClick={runRetexture}
                  disabled={meshBusy || meshJob?.textured || meshJob?.optimized || (meshJob?.resolution ?? 0) > DEFAULT_RESOLUTION}
                  title="Re-generate the shape from the same image with more denoising steps (30 instead of 15). Takes about 5 minutes. This backend does not texture."
                >
                  {(meshJob?.resolution ?? 0) > DEFAULT_RESOLUTION ? "Finest shape done" : "Finer shape (30 steps)"}
                </button>
              ) : (
                <button
                  onClick={runRetexture}
                  disabled={meshBusy || atMaxResolution}
                  title="Re-bake the texture at higher resolution, keeping the same geometry/topology"
                >
                  {atMaxResolution
                    ? "Max texture"
                    : `Retexture (${meshJob?.resolution ?? DEFAULT_RESOLUTION} → ${Math.min((meshJob?.resolution ?? DEFAULT_RESOLUTION) + RESOLUTION_STEP, MAX_RESOLUTION)})`}
                </button>
              )}
              <button onClick={handleSaveAs}>
                Save As…
              </button>
              <button onClick={reset}>Start Over</button>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
