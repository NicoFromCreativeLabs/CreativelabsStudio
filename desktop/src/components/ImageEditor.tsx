import { cssVar, useTheme } from "../theme";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

// Photoshop-style editor for the concept image that goes into 3D generation:
// an erase/restore mask brush (pen pressure aware) and RGB + per-channel curves.
// All edits are non-destructive until "Apply": the mask is a separate alpha plane
// and the curves are a lookup table applied to the untouched source pixels.

type Channel = "rgb" | "r" | "g" | "b";
type Point = [number, number];
type Curves = Record<Channel, Point[]>;
type Tool = "erase" | "restore";

const IDENTITY: Point[] = [
  [0, 0],
  [255, 255],
];
const newCurves = (): Curves => ({
  rgb: IDENTITY.map((p) => [...p] as Point),
  r: IDENTITY.map((p) => [...p] as Point),
  g: IDENTITY.map((p) => [...p] as Point),
  b: IDENTITY.map((p) => [...p] as Point),
});
const CHANNEL_COLOR: Record<Channel, string> = { rgb: "#888888", r: "#e03e3e", g: "#1f9d55", b: "#2f6bff" };
const MAX_UNDO = 25;

/** Monotone cubic (Fritsch–Carlson) through the points -> 256-entry lookup table. */
function buildLut(points: Point[]): Uint8Array {
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  const n = pts.length;
  const lut = new Uint8Array(256);
  if (n === 1) {
    lut.fill(Math.round(pts[0][1]));
    return lut;
  }
  const dx: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(Math.max(pts[i + 1][0] - pts[i][0], 1e-6));
    m.push((pts[i + 1][1] - pts[i][1]) / dx[i]);
  }
  const t: number[] = new Array(n);
  t[0] = m[0];
  t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      t[i] = 0;
      t[i + 1] = 0;
      continue;
    }
    const a = t[i] / m[i];
    const b = t[i + 1] / m[i];
    const h = Math.hypot(a, b);
    if (h > 3) {
      t[i] = (3 * a * m[i]) / h;
      t[i + 1] = (3 * b * m[i]) / h;
    }
  }
  let seg = 0;
  for (let x = 0; x < 256; x++) {
    if (x <= pts[0][0]) {
      lut[x] = Math.max(0, Math.min(255, Math.round(pts[0][1])));
      continue;
    }
    if (x >= pts[n - 1][0]) {
      lut[x] = Math.max(0, Math.min(255, Math.round(pts[n - 1][1])));
      continue;
    }
    while (seg < n - 2 && x > pts[seg + 1][0]) seg++;
    const s = (x - pts[seg][0]) / dx[seg];
    const s2 = s * s;
    const s3 = s2 * s;
    const y =
      (2 * s3 - 3 * s2 + 1) * pts[seg][1] +
      (s3 - 2 * s2 + s) * dx[seg] * t[seg] +
      (-2 * s3 + 3 * s2) * pts[seg + 1][1] +
      (s3 - s2) * dx[seg] * t[seg + 1];
    lut[x] = Math.max(0, Math.min(255, Math.round(y)));
  }
  return lut;
}

async function loadBitmap(url: string): Promise<ImageBitmap> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`could not load image (${res.status})`);
  return createImageBitmap(await res.blob());
}

function pixelsOf(bmp: ImageBitmap, w: number, h: number): ImageData {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

// ------------------------------------------------------------------ curves UI
function CurveEditor({
  curves,
  channel,
  histogram,
  onChange,
}: {
  curves: Curves;
  channel: Channel;
  histogram: number[] | null;
  onChange: (next: Curves) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drag = useRef<number | null>(null);
  const SIZE = 256;
  const { theme } = useTheme();

  useEffect(() => {
    const ctx = ref.current!.getContext("2d")!;
    const ink = cssVar("--ink", "#ffffff");
    const colorOf = (c: Channel) => (c === "rgb" ? ink : CHANNEL_COLOR[c]);
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.fillStyle = cssVar("--panel", "#0e0e0e");
    ctx.fillRect(0, 0, SIZE, SIZE);
    if (histogram) {
      const max = Math.max(...histogram, 1);
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = ink;
      for (let i = 0; i < 256; i++) {
        const h = (histogram[i] / max) * SIZE;
        ctx.fillRect(i, SIZE - h, 1, h);
      }
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = cssVar("--soft", "#2a2a2a");
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo((i * SIZE) / 4, 0);
      ctx.lineTo((i * SIZE) / 4, SIZE);
      ctx.moveTo(0, (i * SIZE) / 4);
      ctx.lineTo(SIZE, (i * SIZE) / 4);
      ctx.stroke();
    }
    ctx.strokeStyle = cssVar("--mute", "#777777");
    ctx.beginPath();
    ctx.moveTo(0, SIZE);
    ctx.lineTo(SIZE, 0);
    ctx.stroke();
    (["rgb", "r", "g", "b"] as Channel[]).forEach((c) => {
      if (c === channel) return;
      if (JSON.stringify(curves[c]) === JSON.stringify(IDENTITY)) return;
      const lut = buildLut(curves[c]);
      ctx.strokeStyle = colorOf(c) + "66";
      ctx.beginPath();
      for (let x = 0; x < 256; x++) ctx[x ? "lineTo" : "moveTo"](x, SIZE - 1 - lut[x]);
      ctx.stroke();
    });
    const lut = buildLut(curves[channel]);
    ctx.strokeStyle = colorOf(channel);
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = 0; x < 256; x++) ctx[x ? "lineTo" : "moveTo"](x, SIZE - 1 - lut[x]);
    ctx.stroke();
    ctx.fillStyle = ink;
    curves[channel].forEach(([x, y]) => {
      ctx.beginPath();
      ctx.arc(x, SIZE - 1 - y, 4, 0, Math.PI * 2);
      ctx.fill();
    });
  }, [curves, channel, histogram, theme]);

  const toPoint = (e: { clientX: number; clientY: number }): Point => {
    const r = ref.current!.getBoundingClientRect();
    return [
      Math.max(0, Math.min(255, ((e.clientX - r.left) / r.width) * 255)),
      Math.max(0, Math.min(255, 255 - ((e.clientY - r.top) / r.height) * 255)),
    ];
  };
  const nearest = (p: Point): number => {
    let best = -1;
    let bd = 12;
    curves[channel].forEach((q, i) => {
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  };
  const setPoints = (pts: Point[]) => onChange({ ...curves, [channel]: pts });

  return (
    <canvas
      ref={ref}
      width={SIZE}
      height={SIZE}
      className="curve-canvas"
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        const p = toPoint(e);
        const idx = nearest(p);
        if (e.button === 2) {
          if (idx > 0 && idx < curves[channel].length - 1) setPoints(curves[channel].filter((_, i) => i !== idx));
          return;
        }
        if (idx >= 0) {
          drag.current = idx;
        } else {
          const pts = [...curves[channel], p].sort((a, b) => a[0] - b[0]);
          drag.current = pts.findIndex((q) => q === p);
          setPoints(pts);
        }
      }}
      onPointerMove={(e) => {
        if (drag.current === null) return;
        const pts = curves[channel].map((q) => [...q] as Point);
        const i = drag.current;
        const p = toPoint(e);
        const lo = i > 0 ? pts[i - 1][0] + 1 : 0;
        const hi = i < pts.length - 1 ? pts[i + 1][0] - 1 : 255;
        pts[i] = [Math.max(lo, Math.min(hi, p[0])), p[1]];
        setPoints(pts);
      }}
      onPointerUp={() => (drag.current = null)}
      onDoubleClick={(e) => {
        const idx = nearest(toPoint(e));
        if (idx > 0 && idx < curves[channel].length - 1) setPoints(curves[channel].filter((_, i) => i !== idx));
      }}
    />
  );
}

// ------------------------------------------------------------------ editor
export interface ImageEditorProps {
  imageUrl: string;
  /** Un-masked photo aligned to imageUrl; lets the Restore brush bring the background back. */
  sourceUrl: string | null;
  onCancel: () => void;
  onApply: (png: Blob) => Promise<void>;
}

export function ImageEditor({ imageUrl, sourceUrl, onCancel, onApply }: ImageEditorProps) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [hasSource, setHasSource] = useState(false);
  const [tool, setTool] = useState<Tool>("erase");
  const [brush, setBrush] = useState(60);
  const [hardness, setHardness] = useState(0.7);
  const [opacity, setOpacity] = useState(1);
  const [penPressure, setPenPressure] = useState(true);
  const [curves, setCurves] = useState<Curves>(newCurves);
  const [channel, setChannel] = useState<Channel>("rgb");
  const [showCurves, setShowCurves] = useState(true);
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 });
  const [saving, setSaving] = useState(false);
  const [histogram, setHistogram] = useState<number[] | null>(null);
  const [undoDepth, setUndoDepth] = useState({ undo: 0, redo: 0 });
  const [cursor, setCursor] = useState<{ x: number; y: number; visible: boolean }>({ x: 0, y: 0, visible: false });

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const base = useRef<Uint8ClampedArray | null>(null); // source RGBA (RGB used)
  const alpha = useRef<Uint8ClampedArray | null>(null);
  const alpha0 = useRef<Uint8ClampedArray | null>(null);
  const adjusted = useRef<Uint8ClampedArray | null>(null);
  const out = useRef<ImageData | null>(null);
  const undo = useRef<Uint8ClampedArray[]>([]);
  const redo = useRef<Uint8ClampedArray[]>([]);
  const raf = useRef<number | null>(null);
  const stroke = useRef<{ last: [number, number] | null; panning: boolean; px: number; py: number }>({
    last: null,
    panning: false,
    px: 0,
    py: 0,
  });
  const spaceDown = useRef(false);

  const lut = useMemo(() => {
    const master = buildLut(curves.rgb);
    const r = buildLut(curves.r);
    const g = buildLut(curves.g);
    const b = buildLut(curves.b);
    const final = [new Uint8Array(256), new Uint8Array(256), new Uint8Array(256)];
    for (let v = 0; v < 256; v++) {
      final[0][v] = r[master[v]];
      final[1][v] = g[master[v]];
      final[2][v] = b[master[v]];
    }
    return final;
  }, [curves]);

  // ---- load
  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        const proc = await loadBitmap(imageUrl);
        const w = proc.width;
        const h = proc.height;
        const procPx = pixelsOf(proc, w, h);
        let src = procPx;
        let haveSource = false;
        if (sourceUrl) {
          try {
            src = pixelsOf(await loadBitmap(sourceUrl), w, h);
            haveSource = true;
          } catch {
            /* no un-masked source: restore can only bring back what is already visible */
          }
        }
        if (dead) return;
        const a = new Uint8ClampedArray(w * h);
        for (let i = 0; i < w * h; i++) a[i] = procPx.data[i * 4 + 3];
        // Where there is no un-masked source, fall back to the processed RGB.
        base.current = haveSource ? src.data : procPx.data;
        alpha.current = a;
        alpha0.current = a.slice();
        adjusted.current = new Uint8ClampedArray(w * h * 4);
        out.current = new ImageData(w, h);
        setHasSource(haveSource);
        setSize({ w, h });
        const hist = new Array(256).fill(0);
        for (let i = 0; i < w * h; i++) {
          if (a[i] < 128) continue;
          const d = procPx.data;
          hist[Math.round(0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2])]++;
        }
        setHistogram(hist);
      } catch (err) {
        if (!dead) setLoadError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      dead = true;
    };
  }, [imageUrl, sourceUrl]);

  // ---- render
  const render = useCallback(() => {
    raf.current = null;
    const canvas = canvasRef.current;
    if (!canvas || !size || !base.current || !alpha.current || !adjusted.current || !out.current) return;
    const { w, h } = size;
    const o = out.current.data;
    const adj = adjusted.current;
    const a = alpha.current;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const k = i * 4;
        const checker = ((x >> 4) + (y >> 4)) & 1 ? 74 : 54;
        const al = a[i] / 255;
        o[k] = adj[k] * al + checker * (1 - al);
        o[k + 1] = adj[k + 1] * al + checker * (1 - al);
        o[k + 2] = adj[k + 2] * al + checker * (1 - al);
        o[k + 3] = 255;
      }
    }
    canvas.getContext("2d")!.putImageData(out.current, 0, 0);
  }, [size]);

  const scheduleRender = useCallback(() => {
    if (raf.current === null) raf.current = requestAnimationFrame(render);
  }, [render]);

  // re-apply curves whenever the LUT changes
  useEffect(() => {
    if (!size || !base.current || !adjusted.current) return;
    const b = base.current;
    const adj = adjusted.current;
    const n = size.w * size.h;
    for (let i = 0; i < n; i++) {
      const k = i * 4;
      if (showCurves) {
        adj[k] = lut[0][b[k]];
        adj[k + 1] = lut[1][b[k + 1]];
        adj[k + 2] = lut[2][b[k + 2]];
      } else {
        adj[k] = b[k];
        adj[k + 1] = b[k + 1];
        adj[k + 2] = b[k + 2];
      }
    }
    scheduleRender();
  }, [lut, showCurves, size, scheduleRender]);

  // fit to viewport on load
  useEffect(() => {
    if (!size || !viewportRef.current) return;
    const vp = viewportRef.current.getBoundingClientRect();
    const scale = Math.min(vp.width / size.w, vp.height / size.h) * 0.95;
    setView({ scale, x: (vp.width - size.w * scale) / 2, y: (vp.height - size.h * scale) / 2 });
  }, [size]);

  // ---- mask editing
  const pushUndo = () => {
    if (!alpha.current) return;
    undo.current.push(alpha.current.slice());
    if (undo.current.length > MAX_UNDO) undo.current.shift();
    redo.current = [];
    setUndoDepth({ undo: undo.current.length, redo: 0 });
  };
  const doUndo = () => {
    if (!undo.current.length || !alpha.current) return;
    redo.current.push(alpha.current.slice());
    alpha.current.set(undo.current.pop()!);
    setUndoDepth({ undo: undo.current.length, redo: redo.current.length });
    scheduleRender();
  };
  const doRedo = () => {
    if (!redo.current.length || !alpha.current) return;
    undo.current.push(alpha.current.slice());
    alpha.current.set(redo.current.pop()!);
    setUndoDepth({ undo: undo.current.length, redo: redo.current.length });
    scheduleRender();
  };

  const stamp = (cx: number, cy: number, pressure: number) => {
    if (!size || !alpha.current) return;
    const { w, h } = size;
    const radius = Math.max(0.5, (brush / 2) * (penPressure ? pressure : 1));
    const a = alpha.current;
    const x0 = Math.max(0, Math.floor(cx - radius));
    const x1 = Math.min(w - 1, Math.ceil(cx + radius));
    const y0 = Math.max(0, Math.floor(cy - radius));
    const y1 = Math.min(h - 1, Math.ceil(cy + radius));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / radius;
        if (d >= 1) continue;
        let f = 1;
        if (d > hardness) {
          const t = (1 - d) / Math.max(1 - hardness, 1e-3);
          f = t * t * (3 - 2 * t);
        }
        const s = f * opacity;
        const i = y * w + x;
        a[i] = tool === "erase" ? a[i] * (1 - s) : a[i] + (255 - a[i]) * s;
      }
    }
  };

  const strokeTo = (x: number, y: number, pressure: number) => {
    const last = stroke.current.last;
    const spacing = Math.max(1, brush * 0.12);
    if (!last) {
      stamp(x, y, pressure);
    } else {
      const dist = Math.hypot(x - last[0], y - last[1]);
      const steps = Math.max(1, Math.ceil(dist / spacing));
      for (let s = 1; s <= steps; s++) stamp(last[0] + ((x - last[0]) * s) / steps, last[1] + ((y - last[1]) * s) / steps, pressure);
    }
    stroke.current.last = [x, y];
    scheduleRender();
  };

  const toImage = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = canvasRef.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * size!.w, ((e.clientY - r.top) / r.height) * size!.h];
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!size) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (e.button === 1 || spaceDown.current) {
      stroke.current.panning = true;
      stroke.current.px = e.clientX;
      stroke.current.py = e.clientY;
      return;
    }
    if (e.button !== 0) return;
    pushUndo();
    const [x, y] = toImage(e);
    stroke.current.last = null;
    strokeTo(x, y, e.pointerType === "pen" ? Math.max(e.pressure, 0.05) : 1);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const vp = viewportRef.current!.getBoundingClientRect();
    setCursor({ x: e.clientX - vp.left, y: e.clientY - vp.top, visible: true });
    if (stroke.current.panning) {
      const dx = e.clientX - stroke.current.px;
      const dy = e.clientY - stroke.current.py;
      stroke.current.px = e.clientX;
      stroke.current.py = e.clientY;
      setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
      return;
    }
    if (e.buttons & 1 && stroke.current.last !== undefined && size) {
      const [x, y] = toImage(e);
      if (stroke.current.last !== null || e.buttons & 1) strokeTo(x, y, e.pointerType === "pen" ? Math.max(e.pressure, 0.05) : 1);
    }
  };
  const onPointerUp = () => {
    stroke.current.last = null;
    stroke.current.panning = false;
  };

  // wheel zoom around the cursor (native listener so preventDefault works)
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      setView((v) => {
        const k = Math.exp(-e.deltaY * 0.0015);
        const scale = Math.max(0.05, Math.min(16, v.scale * k));
        const f = scale / v.scale;
        return { scale, x: mx - (mx - v.x) * f, y: my - (my - v.y) * f };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // keyboard
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (e.code === "Space") {
        spaceDown.current = true;
        e.preventDefault();
      } else if (e.key === "[") setBrush((b) => Math.max(2, Math.round(b * 0.85)));
      else if (e.key === "]") setBrush((b) => Math.min(400, Math.round(b / 0.85) + 1));
      else if (e.key.toLowerCase() === "x") setTool((t) => (t === "erase" ? "restore" : "erase"));
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        e.shiftKey ? doRedo() : doUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        doRedo();
      } else if (e.key === "Escape") onCancel();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") spaceDown.current = false;
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- mask refinement
  const morph = (grow: boolean, radius: number) => {
    if (!size || !alpha.current) return;
    pushUndo();
    const { w, h } = size;
    const src = alpha.current;
    const tmp = new Uint8ClampedArray(w * h);
    const pick = grow ? Math.max : Math.min;
    const init = grow ? 0 : 255;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let v = init;
        for (let k = -radius; k <= radius; k++) v = pick(v, src[y * w + Math.min(w - 1, Math.max(0, x + k))]);
        tmp[y * w + x] = v;
      }
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let v = init;
        for (let k = -radius; k <= radius; k++) v = pick(v, tmp[Math.min(h - 1, Math.max(0, y + k)) * w + x]);
        src[y * w + x] = v;
      }
    scheduleRender();
  };
  const feather = (radius: number) => {
    if (!size || !alpha.current) return;
    pushUndo();
    const { w, h } = size;
    const src = alpha.current;
    const tmp = new Float32Array(w * h);
    const n = radius * 2 + 1;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let k = -radius; k <= radius; k++) s += src[y * w + Math.min(w - 1, Math.max(0, x + k))];
        tmp[y * w + x] = s / n;
      }
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let k = -radius; k <= radius; k++) s += tmp[Math.min(h - 1, Math.max(0, y + k)) * w + x];
        src[y * w + x] = s / n;
      }
    scheduleRender();
  };
  const invert = () => {
    if (!alpha.current) return;
    pushUndo();
    for (let i = 0; i < alpha.current.length; i++) alpha.current[i] = 255 - alpha.current[i];
    scheduleRender();
  };
  const resetMask = () => {
    if (!alpha.current || !alpha0.current) return;
    pushUndo();
    alpha.current.set(alpha0.current);
    scheduleRender();
  };

  const apply = async () => {
    if (!size || !adjusted.current || !alpha.current) return;
    setSaving(true);
    try {
      const { w, h } = size;
      const data = new ImageData(w, h);
      for (let i = 0; i < w * h; i++) {
        data.data[i * 4] = adjusted.current[i * 4];
        data.data[i * 4 + 1] = adjusted.current[i * 4 + 1];
        data.data[i * 4 + 2] = adjusted.current[i * 4 + 2];
        data.data[i * 4 + 3] = alpha.current[i];
      }
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      c.getContext("2d")!.putImageData(data, 0, 0);
      const blob: Blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("export failed"))), "image/png"));
      await onApply(blob);
    } finally {
      setSaving(false);
    }
  };

  const ringSize = brush * view.scale;
  const curvesChanged = (Object.keys(curves) as Channel[]).some((c) => JSON.stringify(curves[c]) !== JSON.stringify(IDENTITY));

  return (
    <div className="editor-overlay">
      <div className="editor">
        <div className="editor-bar">
          <strong>Edit image</strong>
          <div className="editor-tools">
            <button className={tool === "erase" ? "active" : ""} onClick={() => setTool("erase")} title="Mask out (X toggles)">
              Erase
            </button>
            <button
              className={tool === "restore" ? "active" : ""}
              onClick={() => setTool("restore")}
              title={hasSource ? "Bring back the original photo (X toggles)" : "Only restores what is already visible: no original available for this image"}
            >
              Restore
            </button>
          </div>
          <label className="editor-slider">
            Size
            <input type="range" min={2} max={400} value={brush} onChange={(e) => setBrush(Number(e.target.value))} />
            <span>{brush}</span>
          </label>
          <label className="editor-slider">
            Hardness
            <input type="range" min={0} max={1} step={0.05} value={hardness} onChange={(e) => setHardness(Number(e.target.value))} />
            <span>{Math.round(hardness * 100)}%</span>
          </label>
          <label className="editor-slider">
            Opacity
            <input type="range" min={0.05} max={1} step={0.05} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} />
            <span>{Math.round(opacity * 100)}%</span>
          </label>
          <label className="editor-check" title="Stylus pressure changes brush size">
            <input type="checkbox" checked={penPressure} onChange={(e) => setPenPressure(e.target.checked)} /> Pen pressure
          </label>
          <span className="editor-spacer" />
          <button onClick={doUndo} disabled={!undoDepth.undo}>
            Undo
          </button>
          <button onClick={doRedo} disabled={!undoDepth.redo}>
            Redo
          </button>
          <button onClick={onCancel}>Cancel</button>
          <button className="primary" onClick={apply} disabled={saving || !size}>
            {saving ? "Saving…" : "Apply"}
          </button>
        </div>

        <div className="editor-body">
          <div
            ref={viewportRef}
            className="editor-viewport"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerLeave={() => setCursor((c) => ({ ...c, visible: false }))}
            style={{ cursor: "none" }}
          >
            {loadError && <div className="editor-msg">{loadError}</div>}
            {!size && !loadError && <div className="editor-msg">Loading…</div>}
            {size && (
              <canvas
                ref={canvasRef}
                width={size.w}
                height={size.h}
                style={{
                  transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
                  transformOrigin: "0 0",
                  imageRendering: view.scale > 2 ? "pixelated" : "auto",
                }}
              />
            )}
            {cursor.visible && (
              <div
                className={`brush-ring ${tool}`}
                style={{ width: ringSize, height: ringSize, left: cursor.x - ringSize / 2, top: cursor.y - ringSize / 2 }}
              />
            )}
            <div className="editor-hint">
              Scroll to zoom · hold Space or middle-drag to pan · [ ] size · X swap · Ctrl+Z undo
              {!hasSource && size ? " · no original photo stored for this image: Restore is limited" : ""}
            </div>
          </div>

          <aside className="editor-side">
            <section>
              <h4>Mask</h4>
              <div className="editor-row">
                <button onClick={() => morph(false, 1)} title="Pull the edge in by 1 px (removes halos)">
                  Shrink
                </button>
                <button onClick={() => morph(true, 1)} title="Push the edge out by 1 px">
                  Grow
                </button>
                <button onClick={() => feather(2)} title="Soften the edge">
                  Feather
                </button>
              </div>
              <div className="editor-row">
                <button onClick={invert}>Invert</button>
                <button onClick={resetMask}>Reset mask</button>
              </div>
            </section>

            <section>
              <h4>Curves</h4>
              <div className="editor-row channels">
                {(["rgb", "r", "g", "b"] as Channel[]).map((c) => (
                  <button
                    key={c}
                    className={channel === c ? "active" : ""}
                    style={{ color: channel === c || c === "rgb" ? undefined : CHANNEL_COLOR[c] }}
                    onClick={() => setChannel(c)}
                  >
                    {c.toUpperCase()}
                  </button>
                ))}
              </div>
              <CurveEditor curves={curves} channel={channel} histogram={histogram} onChange={setCurves} />
              <div className="editor-row">
                <button onClick={() => setCurves((c) => ({ ...c, [channel]: IDENTITY.map((p) => [...p] as Point) }))}>Reset channel</button>
                <button onClick={() => setCurves(newCurves())} disabled={!curvesChanged}>
                  Reset all
                </button>
                <label className="editor-check">
                  <input type="checkbox" checked={showCurves} onChange={(e) => setShowCurves(e.target.checked)} /> Preview
                </label>
              </div>
              <p className="editor-help">Click to add a point, drag to move, right-click or double-click to remove.</p>
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}
