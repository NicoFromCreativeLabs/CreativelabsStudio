import { useEffect, useRef, useState, useCallback } from "react";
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
  unwrapMesh,
  cancelJob,
  fasttrackJob,
  subscribeJobUpdates,
  type JobResponse,
  type Capabilities,
  type JobStatus,
  type RemeshOption,
  DEFAULT_CLEANUP,
  type SourceCleanup,
} from "./api";
import logoUrl from "./assets/logo.svg";
import { allCommands, comboOf, isTyping, type Command } from "./commands";
import { ConceptWorkspace } from "./components/ConceptWorkspace";
import { ImageEditor } from "./components/ImageEditor";
import { BusyOverlay, JobProgress, OP_TITLE, type JobOp } from "./components/JobProgress";
import { CommandSearch, MenuBar, PopupMenu, ShortcutSheet } from "./components/Menus";
import { ModelSidebar, type Angles } from "./components/ModelSidebar";
import { ModelsPanel } from "./components/ModelsPanel";
import { ModeIcon, type ShadingMode } from "./components/ShadingPie";
import { StatusBar } from "./components/StatusBar";
import { ThemeToggle } from "./components/ThemeToggle";
import { UVPanel, type UvEditorHandle } from "./components/UVPanel";
import { buildStudio, WORKSPACES, type OptLevel, type StudioContext, type Workspace } from "./studioMenus";
import { useTheme } from "./theme";
import { useUvWorkspace } from "./useUvWorkspace";
import "./components/studio.css";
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
  uvEdited?: boolean; // re-unwrapped along hand-edited seams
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
    const name = job.uvEdited ? "UV edit" : "Optimized";
    return tris ? `${name} · ${tris} tris` : name;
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
const OPT_LABELS: Record<OptLevel, string> = { light: OPT_LEVELS.light.label, standard: OPT_LEVELS.standard.label, detailed: OPT_LEVELS.detailed.label };

// keys that keep working while the cursor is in a text field
const ALWAYS = new Set(["f1", "f3", "ctrl+o", "ctrl+s", "ctrl+comma", "ctrl+pageup", "ctrl+pagedown"]);
const SHADINGS: [ShadingMode, string][] = [
  ["wireframe", "Wireframe"],
  ["solid", "Solid"],
  ["material", "Material Preview"],
  ["normal", "Normals"],
];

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
  const [showModels, setShowModels] = useState(false);
  const closeModels = useCallback(() => setShowModels(false), []);
  // Extra photos of the same product (real angles): used as photographic texture sources.
  const [angles, setAngles] = useState<Angles>({});
  const jobMeta = useRef<Record<string, { op: JobOp; startedAt: number }>>({});
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const [ping, setPing] = useState(0);
  const track = (id: string, op: JobOp) => {
    jobMeta.current[id] = { op, startedAt: Date.now() };
  };
  const [versions, setVersions] = useState<MeshVersion[]>([]);
  const [activeVersion, setActiveVersion] = useState(-1);
  const [optLevel, setOptLevel] = useState<OptLevel>("standard");
  const [cleanup, setCleanupState] = useState<SourceCleanup>(DEFAULT_CLEANUP);
  const setCleanup = (change: Partial<SourceCleanup>) => setCleanupState((v) => ({ ...v, ...change }));
  const [live, setLive] = useState<JobResponse | null>(null); // latest poll of the active job (queue position etc.)
  const [editing, setEditing] = useState<{ imageUrl: string; sourceUrl: string | null } | null>(null);

  useEffect(() => subscribeJobUpdates(setLive), []);

  const [tab, setTab] = useState<Workspace>("concept");
  const [shading, setShading] = useState<ShadingMode>("material");
  const [sidebar, setSidebar] = useState(true);
  const [uvShow, setUvShow] = useState({ texture: true, stretch: false });
  const [popup, setPopup] = useState<{ kind: "uvMapping" | "edge" | "context"; x: number; y: number } | null>(null);
  const [searching, setSearching] = useState(false);
  const [sheet, setSheet] = useState(false);
  const closePopup = useCallback(() => setPopup(null), []);
  const closeSheet = useCallback(() => setSheet(false), []);
  const { cycle: cycleTheme } = useTheme();
  const pointer = useRef({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
  const uvEditor = useRef<UvEditorHandle>(null);

  const shown = versions[activeVersion]?.url === modelUrl ? versions[activeVersion] : null;
  const uv = useUvWorkspace(
    shown && modelUrl ? { jobId: shown.job.id, url: modelUrl, optimized: !!shown.job.optimized } : null,
    tab === "uv" && !!modelUrl,
  );

  // entering edit mode drops the transform gizmo and shows the shape in Solid; leaving restores the shading
  const shadingBeforeEdit = useRef<ShadingMode | null>(null);
  useEffect(() => {
    if (uv.editMode) {
      setAdjustMode(false);
      shadingBeforeEdit.current = shading;
      if (shading === "material") setShading("solid");
    } else if (shadingBeforeEdit.current) {
      setShading(shadingBeforeEdit.current);
      shadingBeforeEdit.current = null;
    }
  }, [uv.editMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // the 3D workspaces need a model, or one on its way
  useEffect(() => {
    if (tab !== "concept" && !modelUrl && (!meshJob || meshJob.status === "failed" || meshJob.status === "cancelled")) setTab("concept");
  }, [tab, modelUrl, meshJob]);

  function goTo(next: Workspace) {
    setPopup(null);
    if (next !== "model") setAdjustMode(false);
    uv.setBoxSelecting(false);
    uv.setHoverFace(null);
    setTab(next);
  }

  useEffect(() => {
    const move = (e: PointerEvent) => (pointer.current = { x: e.clientX, y: e.clientY });
    window.addEventListener("pointermove", move, true);
    return () => window.removeEventListener("pointermove", move, true);
  }, []);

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

  async function runImageGeneration(seed?: number) {
    setError(null);
    setMeshJob(null);
    setModelUrl(null);
    clearVersions();
    setImageSource("generated");
    setTab("concept");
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
    setTab("concept");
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
      setTab("model");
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
        unwrap: "New UVs baked",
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
  async function runOptimize(chosen: OptLevel = optLevel) {
    if (!meshJob?.url) return;
    const keep = { resolution: meshJob.resolution, remesh: meshJob.remesh, vertexCount: meshJob.vertexCount, textured: meshJob.textured };
    setError(null);
    stopPolling();
    try {
      setOptLevel(chosen);
      setTab("model");
      const level = OPT_LEVELS[chosen];
      const job = await optimizeMesh(meshJob.id, level.target, level.max, undefined, cleanup);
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

  // Seams edited in the UV panel: unwrap along them and bake the maps again, as a new version.
  async function runUnwrapBake() {
    if (!meshJob?.optimized || !uv.dirty) return;
    const keep = { resolution: meshJob.resolution, remesh: meshJob.remesh, vertexCount: meshJob.vertexCount, textured: meshJob.textured };
    const flags = { ...keep, optimized: true, uvEdited: true };
    setError(null);
    stopPolling();
    try {
      const job = await unwrapMesh(meshJob.id, uv.pairs(), true);
      track(job.job_id, "unwrap");
      setMeshJob({ id: job.job_id, status: job.status, stage: job.stage, progress: job.progress, url: null, ...flags });
      cancelPoll.current = pollJob(job.job_id, async (update) => {
        setMeshJob({ id: update.job_id, status: update.status, stage: update.stage, progress: update.progress, url: update.mesh_url, ...flags, info: update.info });
        if (update.status === "done" && update.mesh_url) {
          setModelUrl(await resolveAssetUrl(update.mesh_url));
        } else if (update.status === "failed") {
          setError(update.error ?? "unwrapping failed");
        }
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function download(url: string, name: string) {
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function downloadPackage() {
    if (!meshJob?.optimized) return;
    download(await packageUrl(meshJob.id), "creativelabsstudio-asset.zip");
  }

  async function downloadQuads() {
    if (!meshJob?.optimized) return;
    download(await resolveAssetUrl(`/api/jobs/${meshJob.id}/fbx`), "creativelabsstudio-asset-quads.fbx");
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
    setTab("concept");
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
  const canPaint = !!modelUrl && !!caps?.texturing && !meshJob?.textured && !meshJob?.optimized;
  const optimized = !!meshJob?.optimized && !!meshJob.url;
  const remeshName = remesh === "none" ? "None" : remesh === "triangle" ? "Triangle" : "Quad";
  const nextResolution = Math.min((meshJob?.resolution ?? DEFAULT_RESOLUTION) + RESOLUTION_STEP, MAX_RESOLUTION);
  const finestShape = (meshJob?.resolution ?? 0) > DEFAULT_RESOLUTION;
  const retexture =
    caps?.textured === false
      ? { label: finestShape ? "Finest Shape Done" : "Finer Shape (30 steps)", disabled: !modelUrl || meshBusy || !!meshJob?.textured || !!meshJob?.optimized || finestShape }
      : { label: atMaxResolution ? "Max Texture" : `Retexture (${meshJob?.resolution ?? DEFAULT_RESOLUTION} → ${nextResolution})`, disabled: !modelUrl || meshBusy || atMaxResolution };

  const shadingBeforeWire = useRef<ShadingMode>("material");
  function toggleWireframe() {
    if (shading === "wireframe") return setShading(shadingBeforeWire.current);
    shadingBeforeWire.current = shading;
    setShading("wireframe");
  }

  const openPopup = (kind: "uvMapping" | "edge" | "context", at = pointer.current) => setPopup({ kind, x: at.x, y: at.y });
  const openContext = (x: number, y: number) => openPopup("context", { x, y });

  const context: StudioContext = {
    tab,
    hasModel: !!modelUrl,
    goTo,
    newProject: reset,
    openImage: () => fileInputRef.current?.click(),
    imageBusy,
    saveGlb: handleSaveAs,
    saveFbx: downloadQuads,
    savePackage: downloadPackage,
    optimized,
    generate: () => runImageGeneration(),
    canGenerate: !imageBusy && !!prompt.trim(),
    canReroll: !imageBusy && !meshBusy && imageSource === "generated" && !!imageSrc,
    editImage: openEditor,
    makeMesh: () => runMeshGeneration(),
    hasImage: !imageBusy && !meshBusy && !!imageJob?.url,
    undo: () => (uv.editMode ? uv.undo() : selectVersion(activeVersion - 1)),
    redo: () => (uv.editMode ? uv.redo() : selectVersion(activeVersion + 1)),
    canUndo: uv.editMode ? uv.canUndo : tab !== "concept" && !meshBusy && activeVersion > 0,
    canRedo: uv.editMode ? uv.canRedo : tab !== "concept" && !meshBusy && activeVersion < versions.length - 1,
    search: () => setSearching(true),
    shortcuts: () => setSheet(true),
    models: () => setShowModels(true),
    cycleTheme,
    shading,
    setShading,
    toggleWireframe,
    viewpoint: (v) => viewerRef.current?.setViewpoint(v),
    // Home belongs to whichever editor the pointer is over, as in Blender
    frameAll: () => (document.querySelector(".uv-panel:hover") ? uvEditor.current?.fit() : viewerRef.current?.frame()),
    frameSelected: () => viewerRef.current?.frame(true),
    sidebar,
    toggleSidebar: () => setSidebar((v) => !v),
    adjusting: adjustMode,
    gizmo: gizmoMode,
    transform: (mode) => {
      setGizmoMode(mode);
      setAdjustMode(true);
    },
    endTransform: () => setAdjustMode(false),
    clearTransform: (mode) => viewerRef.current?.resetTransform(mode),
    meshBusy,
    canTexture: canPaint && !meshBusy,
    addTexture: () => {
      goTo("model");
      runTexture();
    },
    canCleanup: canPaint && !meshBusy,
    removeFloor: runCleanup,
    canOptimize: !!modelUrl && !!caps?.optimize && !meshJob?.optimized && !meshBusy,
    optimize: (level) => runOptimize(level),
    optimizeLabels: OPT_LABELS,
    cleanup,
    setCleanup,
    remesh: caps && caps.remesh !== false ? { label: `Remesh (${remeshName})`, disabled: !modelUrl || meshBusy, run: runRemesh } : null,
    retexture: { ...retexture, run: runRetexture },
    uv,
    applyBake: runUnwrapBake,
    showTexture: uvShow.texture,
    showStretch: uvShow.stretch,
    toggleTexture: () => setUvShow((v) => ({ ...v, texture: !v.texture })),
    toggleStretch: () => setUvShow((v) => ({ ...v, stretch: !v.stretch })),
    fitUv: () => uvEditor.current?.fit(),
    openUvMenu: () => openPopup("uvMapping"),
    openEdgeMenu: () => openPopup("edge"),
  };
  const studio = buildStudio(context);

  // One place for every hotkey: whatever the menus of this workspace offer. Registered once so it hears a key
  // before any popup does, and reads the current menus through a ref.
  const keys = useRef({ menus: studio.active, blocked: false });
  keys.current = { menus: studio.active, blocked: !!editing || showModels };
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.defaultPrevented || keys.current.blocked || document.querySelector(".popup-layer, .pie-backdrop")) return;
      const combo = comboOf(e);
      if (isTyping(e.target) && !ALWAYS.has(combo)) return;
      const matches = allCommands(keys.current.menus).filter((m) => m.command.keys?.includes(combo));
      if (!matches.length) return;
      e.preventDefault();
      if (e.repeat && !combo.startsWith("ctrl+")) return;
      matches.find((m) => !m.command.disabled)?.command.run();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, []);

  const find = (id: string): Command => allCommands(studio.global.concat(studio.viewport)).find((m) => m.command.id === id)!.command;
  const inViewport = tab !== "concept";
  const modeName = tab === "uv" ? (uv.editable || uv.loading ? "Edit Mode" : "UV View") : "Object Mode";

  return (
    <div className="app">
      <header className="appbar">
        <div className="brand" title="CreativelabsGTO">
          <img src={logoUrl} alt="" />
          <span>CREATIVELABS STUDIO</span>
        </div>
        <MenuBar menus={studio.global} />
        <nav className="workspaces" aria-label="Workspaces">
          {WORKSPACES.map((w) => (
            <button
              key={w.id}
              className={tab === w.id ? "on" : ""}
              aria-current={tab === w.id ? "page" : undefined}
              onClick={() => goTo(w.id)}
              disabled={w.id !== "concept" && !modelUrl && !(w.id === "model" && meshBusy)}
              title={w.id === "concept" ? "Prompt and image" : !modelUrl ? "Make a 3D model first" : "Tab switches between Model and UV Edit"}
            >
              {w.label}
            </button>
          ))}
        </nav>
        <span className="grow" />
        <button className="search-hint" onClick={() => setSearching(true)}>
          Search <kbd>F3</kbd>
        </button>
        <ThemeToggle />
      </header>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) runUpload(file);
          e.target.value = "";
        }}
      />
      {showModels && <ModelsPanel onClose={closeModels} />}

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
        {/* the 3D editors stay mounted under the Concept workspace, so the camera and view survive switching */}
        <div className="editors" aria-hidden={!inViewport} style={inViewport ? undefined : { visibility: "hidden" }}>
          <section className="area view3d">
            <header className="area-header">
              <MenuBar
                className="mode-select"
                menus={[
                  {
                    label: `${modeName} ▾`,
                    items: [
                      { id: "mode-object", label: "Object Mode", gesture: "Tab", checked: tab === "model", run: () => goTo("model") },
                      { id: "mode-edit", label: "Edit Mode", gesture: "Tab", checked: tab === "uv", disabled: !modelUrl, run: () => goTo("uv") },
                    ],
                  },
                ]}
              />
              <MenuBar menus={studio.viewport} />
              <div className="versions" role="toolbar" aria-label="Versions">
                {versions.length > 1 &&
                  versions.map((v, i) => (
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
              <div className="shading-buttons" role="group" aria-label="Viewport shading">
                {SHADINGS.map(([mode, label]) => (
                  <button key={mode} className={shading === mode ? "on" : ""} onClick={() => setShading(mode)} title={`${label} (Z)`} aria-label={label} aria-pressed={shading === mode}>
                    <ModeIcon mode={mode} />
                  </button>
                ))}
              </div>
            </header>
            <div className="stage">
              {meshBusy && meshJob && jobMeta.current[meshJob.id] && meshJob.status === "running" && (
                <BusyOverlay hasModel={!!modelUrl} op={jobMeta.current[meshJob.id].op} progress={meshJob.progress} />
              )}
              {ping > 0 && <div key={ping} className="done-ping" aria-hidden="true" />}
              {meshJob?.info && meshJob.status === "done" && <div className="asset-info">{meshJob.info}</div>}
              <Viewer
                ref={viewerRef}
                meshUrl={modelUrl}
                mode={shading}
                onMode={setShading}
                adjustMode={adjustMode}
                gizmoMode={gizmoMode}
                uv={uv}
                onContextMenu={openContext}
              />
            </div>
          </section>
          {tab === "model" && sidebar && modelUrl && (
            <ModelSidebar
              textured={!!meshJob?.textured}
              optimized={optimized}
              busy={meshBusy}
              texture={canPaint ? { ...find("texture"), label: "Add texture (~7 min)" } : null}
              photos={canPaint ? { angles, add: addAngle, remove: removeAngle } : null}
              optimize={caps?.optimize && !meshJob?.optimized ? { level: optLevel, setLevel: setOptLevel, labels: OPT_LABELS, cleanup, setCleanup, run: () => runOptimize() } : null}
              editUvs={find("toggle-edit")}
              exports={[find("glb"), find("fbx"), find("zip")]}
            />
          )}
          {tab === "uv" && modelUrl && (
            <UVPanel
              ref={uvEditor}
              uv={uv}
              menus={studio.uvEditor}
              busy={meshBusy}
              showTexture={uvShow.texture}
              showStretch={uvShow.stretch}
              onApply={runUnwrapBake}
              onContextMenu={openContext}
            />
          )}
        </div>
        {tab === "concept" && (
          <ConceptWorkspace
            prompt={prompt}
            setPrompt={setPrompt}
            negativePrompt={negativePrompt}
            setNegativePrompt={setNegativePrompt}
            artDirection={artDirection}
            setArtDirection={setArtDirection}
            strength={strength}
            setStrength={setStrength}
            remesh={caps && caps.remesh !== false ? { option: remesh, set: setRemesh, vertexCount, setVertexCount } : null}
            imageSrc={imageSrc}
            generated={imageSource === "generated"}
            hasMesh={!!meshJob}
            imageBusy={imageBusy}
            meshBusy={meshBusy}
            onGenerate={() => runImageGeneration()}
            onOpenImage={() => fileInputRef.current?.click()}
            onApplyDirection={runArtDirection}
            onEditImage={openEditor}
            onMake3d={() => runMeshGeneration()}
          />
        )}
        {toast && (
          <div key={toast.id} className="toast" role="status">
            <span className="toast-check" aria-hidden="true">
              ✓
            </span>
            {toast.text}
          </div>
        )}
      </main>
      <StatusBar tab={tab} uv={uv} adjusting={adjustMode} />

      {popup && (
        <PopupMenu
          popup={{
            title: popup.kind === "uvMapping" ? "UV Mapping" : "Edge",
            items: studio.popups[popup.kind],
            x: popup.x,
            y: popup.y,
          }}
          onClose={closePopup}
        />
      )}
      {searching && <CommandSearch menus={studio.active} onClose={() => setSearching(false)} />}
      {sheet && <ShortcutSheet groups={studio.sheet} onClose={closeSheet} />}
    </div>
  );
}
