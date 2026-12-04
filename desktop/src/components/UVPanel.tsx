import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { MenuDef } from "../commands";
import { useTheme } from "../theme";
import type { Topology } from "../topology";
import { modifiersOf, type UvWorkspace } from "../useUvWorkspace";
import { MenuBar } from "./Menus";
import { SEAM, SELECTED } from "./SeamOverlay";
import "./uv.css";

interface View {
  zoom: number;
  x: number;
  y: number;
}
const FIT: View = { zoom: 1, x: 0, y: 0 };

function faceColor(t: Topology, f: number, stretch: boolean, alpha: number): string {
  if (stretch) {
    const s = Math.max(-1, Math.min(1, t.stretch[f]));
    // green is even; blue gets fewer pixels than average, red gets more
    const hue = s < 0 ? 130 + -s * 90 : 130 - s * 130;
    return `hsla(${hue}, 75%, 50%, ${Math.max(alpha, 0.75)})`;
  }
  return `hsla(${(t.island[f] * 137.5) % 360}, 65%, 55%, ${alpha})`;
}

function inside(uv: number[], u: number, v: number): boolean {
  let hit = false;
  for (let i = 0, j = uv.length - 2; i < uv.length; j = i, i += 2) {
    if (uv[i + 1] > v !== uv[j + 1] > v && u < ((uv[j] - uv[i]) * (v - uv[i + 1])) / (uv[j + 1] - uv[i + 1]) + uv[i]) hit = !hit;
  }
  return hit;
}

/** corner of face `uv` whose side lies closest to the point */
function nearestSide(uv: number[], u: number, v: number): number {
  let best = 0;
  let bestDistance = Infinity;
  const n = uv.length / 2;
  for (let i = 0; i < n; i++) {
    const ax = uv[i * 2];
    const ay = uv[i * 2 + 1];
    const dx = uv[((i + 1) % n) * 2] - ax;
    const dy = uv[((i + 1) % n) * 2 + 1] - ay;
    const t = Math.max(0, Math.min(1, ((u - ax) * dx + (v - ay) * dy) / (dx * dx + dy * dy || 1)));
    const d = (u - ax - t * dx) ** 2 + (v - ay - t * dy) ** 2;
    if (d < bestDistance) {
      bestDistance = d;
      best = i;
    }
  }
  return best;
}

export interface UvEditorHandle {
  fit: () => void;
}

interface Props {
  uv: UvWorkspace;
  menus: MenuDef[];
  busy: boolean;
  showTexture: boolean;
  showStretch: boolean;
  onApply: () => void;
  onContextMenu: (x: number, y: number) => void;
}

/** The UV editor: the layout of the model on screen, with the same edge selection as the 3D view. */
export const UVPanel = forwardRef<UvEditorHandle, Props>(function UVPanel(
  { uv, menus, busy, showTexture, showStretch, onApply, onContextMenu },
  ref,
) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState(0);
  const [view, setView] = useState<View>(FIT);
  const press = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const { theme } = useTheme();
  const layout = uv.layout;
  const hasUv = !!layout && layout.islandCount > 0;

  useImperativeHandle(ref, () => ({ fit: () => setView(FIT) }), []);

  useEffect(() => {
    const el = canvas.current?.parentElement;
    if (!el) return;
    const observer = new ResizeObserver(() => setSize(Math.floor(Math.min(el.clientWidth, el.clientHeight) - 16)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  /** screen pixel of a UV coordinate (v runs upwards) */
  const toScreen = useCallback(
    (u: number, v: number): [number, number] => [view.x + u * size * view.zoom, view.y + (1 - v) * size * view.zoom],
    [view, size],
  );

  const base = useRef<HTMLCanvasElement | null>(null);
  const [drawn, setDrawn] = useState(0);

  // the full layout is drawn once off screen; hover and selection only paint on top of it
  useEffect(() => {
    if (size <= 0) return;
    const ratio = window.devicePixelRatio || 1;
    const c = (base.current ??= document.createElement("canvas"));
    c.width = c.height = Math.round(size * ratio);
    const ctx = c.getContext("2d")!;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const ink = getComputedStyle(document.documentElement).getPropertyValue("--ink").trim() || "#000";
    const [x0, y0] = toScreen(0, 1);
    const side = size * view.zoom;
    if (uv.texture && showTexture) ctx.drawImage(uv.texture, x0, y0, side, side);
    if (hasUv) {
      const textured = !!uv.texture && showTexture;
      const path = (f: number) => {
        const t = layout.uvs[f];
        ctx.beginPath();
        for (let i = 0; i < t.length; i += 2) {
          const [x, y] = toScreen(t[i], t[i + 1]);
          if (i) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
        }
        ctx.closePath();
      };
      ctx.lineWidth = 0.5;
      for (let f = 0; f < layout.faces.length; f++) {
        path(f);
        if (!textured || showStretch) {
          ctx.fillStyle = faceColor(layout, f, showStretch, 0.35);
          ctx.fill();
        }
        if (layout.faces.length < 30000 || view.zoom > 2) {
          ctx.strokeStyle = textured ? "rgba(255,255,255,0.45)" : ink;
          ctx.globalAlpha = textured ? 1 : 0.35;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }
      // island borders (painted textures can have thousands of tiny islands: keep them from burying the picture)
      const crowded = layout.islandCount > 200 && view.zoom < 3;
      ctx.strokeStyle = crowded ? "rgba(255,45,45,0.5)" : SEAM;
      ctx.lineWidth = crowded ? 0.4 : 1.2;
      ctx.beginPath();
      layout.faces.forEach((face, f) => {
        face.forEach((_, i) => {
          const around = layout.edgeFaces[layout.faceEdges[f][i]];
          if (around.length === 2 && layout.island[around[0]] === layout.island[around[1]]) return;
          const t = layout.uvs[f];
          const j = (i + 1) % face.length;
          ctx.moveTo(...toScreen(t[i * 2], t[i * 2 + 1]));
          ctx.lineTo(...toScreen(t[j * 2], t[j * 2 + 1]));
        });
      });
      ctx.stroke();
    }
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1;
    ctx.strokeRect(x0, y0, side, side);
    setDrawn((n) => n + 1);
  }, [layout, hasUv, size, view, showTexture, showStretch, uv.texture, theme, toScreen]);

  const hoverIsland = hasUv && uv.hoverFace !== null && uv.hoverFace < layout.faces.length ? layout.island[uv.hoverFace] : -1;

  useEffect(() => {
    const c = canvas.current;
    if (!c || !base.current || size <= 0) return;
    c.width = base.current.width;
    c.height = base.current.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(base.current, 0, 0);
    if (!layout) return;
    const ratio = window.devicePixelRatio || 1;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (hoverIsland >= 0) {
      ctx.fillStyle = "rgba(255,157,0,0.35)";
      ctx.beginPath();
      layout.uvs.forEach((t, f) => {
        if (layout.island[f] !== hoverIsland) return;
        ctx.moveTo(...toScreen(t[0], t[1]));
        for (let i = 2; i < t.length; i += 2) ctx.lineTo(...toScreen(t[i], t[i + 1]));
        ctx.closePath();
      });
      ctx.fill();
    }
    if (!uv.editMode) return;
    /** every place in the layout where an edge passing `test` appears (twice for an edge on a cut) */
    const sides = (test: (edge: number, f: number) => boolean) => {
      ctx.beginPath();
      layout.faces.forEach((face, f) => {
        const t = layout.uvs[f];
        for (let i = 0; i < face.length; i++) {
          if (!test(layout.faceEdges[f][i], f)) continue;
          const j = (i + 1) % face.length;
          ctx.moveTo(...toScreen(t[i * 2], t[i * 2 + 1]));
          ctx.lineTo(...toScreen(t[j * 2], t[j * 2 + 1]));
        }
      });
      ctx.stroke();
    };
    // seams marked but not unwrapped yet: dashed, until the layout is cut there
    ctx.strokeStyle = SEAM;
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 3]);
    sides((e) => {
      const around = layout.edgeFaces[e];
      return uv.seams.has(e) && around.length === 2 && layout.island[around[0]] === layout.island[around[1]];
    });
    ctx.setLineDash([]);
    if (uv.selected.size) {
      ctx.strokeStyle = SELECTED;
      ctx.lineWidth = 2.5;
      sides((e) => uv.selected.has(e));
    }
  }, [drawn, hoverIsland, layout, size, toScreen, uv.editMode, uv.seams, uv.selected]);

  // wheel zooms around the pointer; added by hand because React's wheel listener cannot block page scrolling
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      const px = e.clientX - r.left;
      const py = e.clientY - r.top;
      setView((v) => {
        const zoom = Math.max(0.5, Math.min(20, v.zoom * Math.exp(-e.deltaY * 0.0015)));
        const k = zoom / v.zoom;
        return { zoom, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
      });
    };
    c.addEventListener("wheel", wheel, { passive: false });
    return () => c.removeEventListener("wheel", wheel);
  }, []);

  function locate(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!hasUv) return null;
    const r = e.currentTarget.getBoundingClientRect();
    const u = (e.clientX - r.left - view.x) / (size * view.zoom);
    const v = 1 - (e.clientY - r.top - view.y) / (size * view.zoom);
    const face = layout.uvs.findIndex((t) => inside(t, u, v));
    return face < 0 ? null : { face, edge: layout.faceEdges[face][nearestSide(layout.uvs[face], u, v)] };
  }

  function pointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const p = press.current;
    if (p) {
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      if (!p.moved && Math.hypot(dx, dy) <= 4) return;
      press.current = { x: e.clientX, y: e.clientY, moved: true };
      setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
      return;
    }
    uv.setHoverFace(locate(e)?.face ?? null);
  }

  function pointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    const p = press.current;
    press.current = null;
    if (!p || p.moved || !uv.editMode) return; // a drag pans
    const hit = locate(e);
    if (e.button === 2) {
      // nothing selected yet: the menu acts on the edge under the pointer
      if (hit && !uv.selected.size) uv.pick(hit.edge, modifiersOf(e));
      return onContextMenu(e.clientX, e.clientY);
    }
    if (e.button !== 0) return;
    if (hit) uv.pick(hit.edge, modifiersOf(e));
    else if (uv.selected.size && !e.shiftKey) uv.selectNone();
  }

  return (
    <aside className="area uv-panel" aria-label="UV editor">
      <header className="area-header">
        <span className="area-title">UV Editor</span>
        <MenuBar menus={menus} />
        <span className="grow" />
        {uv.previewBusy && <span className="area-note">Unwrapping…</span>}
        {uv.editMode && uv.dirty && (
          <button className="chip primary" onClick={onApply} disabled={busy || uv.previewBusy} title="Unwrap along these seams and bake all maps again (Ctrl Enter)">
            Apply &amp; bake
          </button>
        )}
      </header>

      <div className="uv-canvas">
        <canvas
          ref={canvas}
          style={{ width: Math.max(size, 0), height: Math.max(size, 0) }}
          onPointerDown={(e) => {
            press.current = { x: e.clientX, y: e.clientY, moved: false };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={pointerMove}
          onPointerUp={pointerUp}
          onPointerLeave={() => uv.setHoverFace(null)}
          onContextMenu={(e) => e.preventDefault()}
        />
        <p className="uv-stats">
          {uv.loading
            ? "Reading the mesh…"
            : hasUv
              ? `${layout.islandCount.toLocaleString()} island${layout.islandCount === 1 ? "" : "s"} · ${Math.round(layout.coverage * 100)}% used${uv.previewing ? (uv.previewStale ? " · preview out of date (U U)" : " · preview") : ""}`
              : "No UVs yet. Object › Add Texture or Optimize."}
        </p>
      </div>

      {!uv.loading && !uv.editable && (
        <p className="uv-notice">View only. Seams can be edited on an optimized version, which has clean quads: Model workspace, Object › Optimize.</p>
      )}
      {uv.error && <p className="uv-notice uv-error">{uv.error}</p>}
    </aside>
  );
});
