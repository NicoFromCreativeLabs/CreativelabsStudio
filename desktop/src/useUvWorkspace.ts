import { useCallback, useEffect, useRef, useState } from "react";
import { cancelJob, getTopology, pollJob, resolveAssetUrl, unwrapMesh } from "./api";
import {
  buildTopology,
  edgeLoop,
  edgePath,
  edgeRing,
  growSelection,
  linkedEdges,
  seamPairs,
  sharpEdges,
  shrinkSelection,
  topologyFromGlb,
  type Topology,
} from "./topology";

export interface ShownVersion {
  jobId: string;
  url: string;
  optimized: boolean;
}

/** Blender's click modifiers: Shift extends, Alt picks a loop, Ctrl+Alt a ring, Ctrl the shortest path. */
export interface PickModifiers {
  extend: boolean;
  loop: boolean;
  ring: boolean;
  path: boolean;
}

export const modifiersOf = (e: { shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }): PickModifiers => {
  const ctrl = e.ctrlKey || e.metaKey;
  return { extend: e.shiftKey, loop: e.altKey && !ctrl, ring: e.altKey && ctrl, path: ctrl && !e.altKey };
};

interface Loaded {
  key: string;
  topology: Topology;
  texture: CanvasImageSource | null;
}

/** what undo and redo move between */
interface Edit {
  seams: Set<number>;
  selected: Set<number>;
  active: number | null;
}

const NOTHING: Edit = { seams: new Set(), selected: new Set(), active: null };
const sameSet = (a: Set<number>, b: Set<number>) => a.size === b.size && [...a].every((x) => b.has(x));

/** State of the UV editor and of edit mode (edge selection and seams) for the model version on screen. */
export function useUvWorkspace(version: ShownVersion | null, open: boolean) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<{ past: Edit[]; now: Edit; future: Edit[] }>({ past: [], now: NOTHING, future: [] });
  const [preview, setPreview] = useState<{ topology: Topology; seams: Set<number> } | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [liveUnwrap, setLiveUnwrap] = useState(false);
  const [boxSelecting, setBoxSelecting] = useState(false);
  const [hoverFace, setHoverFace] = useState<number | null>(null); // face under the pointer in either view
  const previewJob = useRef<{ id: string; stop: () => void } | null>(null);
  const previewTicket = useRef(0);

  // optimised versions are loaded even outside the UV tab, so Wireframe can show their real quads
  const wanted = version && (open || version.optimized) ? version : null;
  const key = wanted ? wanted.jobId : "";
  const current = loaded && loaded.key === key ? loaded : null;
  const topology = current?.topology ?? null;
  const { seams, selected, active } = current ? history.now : NOTHING;

  const dropPreview = useCallback(() => {
    previewTicket.current++;
    if (previewJob.current) {
      previewJob.current.stop();
      cancelJob(previewJob.current.id).catch(() => {});
      previewJob.current = null;
    }
    setPreview(null);
    setPreviewBusy(false);
  }, []);

  useEffect(() => {
    dropPreview();
    setError(null);
    setHoverFace(null);
    setBoxSelecting(false);
    if (!wanted) return;
    let stale = false;
    (async () => {
      try {
        let next: Loaded;
        if (wanted.optimized) {
          const t = buildTopology(await getTopology(wanted.jobId));
          const image = new Image();
          image.crossOrigin = "anonymous";
          image.src = await resolveAssetUrl(`/api/jobs/${wanted.jobId}/basecolor`);
          await image.decode().catch(() => {});
          next = { key, topology: t, texture: image.naturalWidth ? image : null };
        } else {
          next = { key, ...(await topologyFromGlb(wanted.url)) };
        }
        if (stale) return;
        setHistory({ past: [], now: { seams: new Set(next.topology.seamEdges), selected: new Set(), active: null }, future: [] });
        setLoaded(next);
      } catch (err) {
        if (!stale) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      stale = true;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => dropPreview, [dropPreview]);

  const editable = !!current && !!version?.optimized;
  const editMode = open && editable;
  const dirty = editable && !sameSet(seams, current.topology.seamEdges);
  const previewStale = !!preview && !sameSet(preview.seams, seams);

  function change(edit: Partial<Edit>) {
    setHistory((h) => ({ past: [...h.past.slice(-99), h.now], now: { ...h.now, ...edit }, future: [] }));
  }
  const select = (next: Iterable<number>, nowActive: number | null = null) => change({ selected: new Set(next), active: nowActive });

  /** add or remove a group of edges, or (without extend) select just that group */
  function selectGroup(group: number[], extend: boolean, clicked: number) {
    if (!extend) return select(group, clicked);
    const next = new Set(selected);
    const remove = next.has(clicked);
    group.forEach((e) => (remove ? next.delete(e) : next.add(e)));
    select(next, remove ? null : clicked);
  }

  function pick(edge: number, mods: PickModifiers) {
    if (!topology || !editMode) return;
    if (mods.path && active !== null) return select([...selected, ...edgePath(topology, active, edge)], edge);
    const group = mods.ring ? edgeRing(topology, edge) : mods.loop ? edgeLoop(topology, edge) : [edge];
    selectGroup(group, mods.extend, edge);
  }

  async function runPreview() {
    if (!current || !version || !editable) return;
    dropPreview();
    const ticket = previewTicket.current;
    setError(null);
    setPreviewBusy(true);
    const used = new Set(seams);
    try {
      const job = await unwrapMesh(version.jobId, seamPairs(current.topology, used), false);
      if (ticket !== previewTicket.current) return void cancelJob(job.job_id).catch(() => {});
      const stop = pollJob(job.job_id, async (update) => {
        if (update.status === "queued" || update.status === "running") return;
        previewJob.current = null;
        try {
          if (update.status === "done") {
            const t = buildTopology(await getTopology(update.job_id));
            if (ticket !== previewTicket.current) return;
            setPreview({ topology: t, seams: used });
          } else if (update.status === "failed") {
            setError(update.error ?? "the unwrap failed");
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
        if (ticket === previewTicket.current) setPreviewBusy(false);
      });
      previewJob.current = { id: job.job_id, stop };
    } catch (err) {
      setPreviewBusy(false);
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  // UV > Live Unwrap: lay the UVs out again shortly after the seams change
  const seamsKey = editMode ? [...seams].sort((a, b) => a - b).join() : "";
  useEffect(() => {
    if (!liveUnwrap || !editMode || !(preview ? previewStale : dirty)) return;
    const timer = setTimeout(runPreview, 700);
    return () => clearTimeout(timer);
  }, [seamsKey, liveUnwrap]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    topology,
    /** the UV layout to draw: the latest unwrap preview if there is one, else the version's own */
    layout: preview?.topology ?? topology,
    /** a baked texture only matches the version's own UVs */
    texture: preview ? null : (current?.texture ?? null),
    previewing: !!preview,
    previewStale,
    previewBusy,
    loading: !!wanted && !current && !error,
    error,
    editable,
    editMode,
    seams,
    selected,
    active,
    dirty,
    canUndo: !!current && history.past.length > 0,
    canRedo: !!current && history.future.length > 0,
    liveUnwrap,
    toggleLiveUnwrap: () => setLiveUnwrap((v) => !v),
    boxSelecting: boxSelecting && editMode,
    setBoxSelecting,
    hoverFace,
    setHoverFace,
    pick,
    undo: () =>
      setHistory((h) => (h.past.length ? { past: h.past.slice(0, -1), now: h.past[h.past.length - 1], future: [h.now, ...h.future] } : h)),
    redo: () => setHistory((h) => (h.future.length ? { past: [...h.past, h.now], now: h.future[0], future: h.future.slice(1) } : h)),

    selectAll: () => topology && select(topology.edges.keys()),
    selectNone: () => select([]),
    invert: () => topology && select([...topology.edges.keys()].filter((e) => !selected.has(e))),
    selectLoop: () => topology && active !== null && select([...selected, ...edgeLoop(topology, active)], active),
    selectRing: () => topology && active !== null && select([...selected, ...edgeRing(topology, active)], active),
    /** L / Shift L: the region under the pointer, bounded by seams */
    selectLinked(deselect = false) {
      if (!topology) return;
      const faces = hoverFace !== null ? [hoverFace] : [...selected].flatMap((e) => topology.edgeFaces[e]);
      const found = new Set<number>();
      for (const f of faces) if (!topology.faceEdges[f].every((e) => found.has(e))) linkedEdges(topology, f, seams).forEach((e) => found.add(e));
      select(deselect ? [...selected].filter((e) => !found.has(e)) : [...selected, ...found], active);
    },
    grow: () => topology && select(growSelection(topology, selected), active),
    shrink: () => topology && select(shrinkSelection(topology, selected), active),
    selectSeams: () => select(seams),
    selectSharp: (degrees = 30) => topology && select([...selected, ...sharpEdges(topology, degrees)], active),
    selectBox(edges: number[], subtract: boolean) {
      const next = new Set(selected);
      edges.forEach((e) => (subtract ? next.delete(e) : next.add(e)));
      select(next);
    },

    markSeam(value: boolean) {
      if (!selected.size) return;
      const next = new Set(seams);
      selected.forEach((e) => (value ? next.add(e) : next.delete(e)));
      if (!sameSet(next, seams)) change({ seams: next });
    },
    clearSeams: () => change({ seams: new Set() }),
    resetSeams() {
      if (!topology) return;
      change({ seams: new Set(topology.seamEdges) });
      dropPreview();
    },
    runPreview,
    pairs: () => (topology ? seamPairs(topology, seams) : []),
  };
}

export type UvWorkspace = ReturnType<typeof useUvWorkspace>;
