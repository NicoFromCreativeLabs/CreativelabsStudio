import { useEffect, useRef, useState } from "react";

export type ShadingMode = "wireframe" | "solid" | "material" | "normal";

interface Slot {
  mode: ShadingMode;
  label: string;
  /** direction on screen, in degrees (0 = right, 90 = down, 180 = left, 270 = up) */
  angle: number;
  hint: string;
}

// Same placement as Blender's Z pie: Wireframe left, Solid bottom, Material Preview right; Normals on top.
const SLOTS: Slot[] = [
  { mode: "wireframe", label: "Wireframe", angle: 180, hint: "Edges only" },
  { mode: "solid", label: "Solid", angle: 90, hint: "Shape, no materials" },
  { mode: "material", label: "Material Preview", angle: 0, hint: "Textures and lighting" },
  { mode: "normal", label: "Normals", angle: 270, hint: "Surface direction as color" },
];

const RADIUS = 104; // distance from pie centre to the slot buttons
const DEAD_ZONE = 28; // pointer must move this far before a slot is picked
const HOLD_MS = 250; // Z held longer than this = "flick and release" selection

export function ModeIcon({ mode }: { mode: ShadingMode }) {
  const common = { width: 22, height: 22, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6 } as const;
  if (mode === "wireframe")
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="8.5" />
        <ellipse cx="12" cy="12" rx="3.6" ry="8.5" />
        <path d="M3.5 12h17M5 7.5h14M5 16.5h14" />
      </svg>
    );
  if (mode === "normal")
    return (
      <svg {...common}>
        <defs>
          <linearGradient id="shade-normal" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#6bd68a" />
            <stop offset="0.5" stopColor="#7d8cff" />
            <stop offset="1" stopColor="#ff6b8a" />
          </linearGradient>
        </defs>
        <circle cx="12" cy="12" r="8.5" fill="url(#shade-normal)" />
      </svg>
    );
  if (mode === "solid")
    return (
      <svg {...common}>
        <defs>
          <radialGradient id="shade-solid" cx="35%" cy="30%" r="75%">
            <stop offset="0" stopColor="#fff" />
            <stop offset="1" stopColor="#6f7686" />
          </radialGradient>
        </defs>
        <circle cx="12" cy="12" r="8.5" fill="url(#shade-solid)" />
      </svg>
    );
  return (
    <svg {...common}>
      <defs>
        <radialGradient id="shade-mat" cx="35%" cy="30%" r="75%">
          <stop offset="0" stopColor="#ffd9a8" />
          <stop offset="0.55" stopColor="#d9604c" />
          <stop offset="1" stopColor="#3d2f6b" />
        </radialGradient>
      </defs>
      <circle cx="12" cy="12" r="8.5" fill="url(#shade-mat)" />
    </svg>
  );
}

function slotAt(dx: number, dy: number): Slot | null {
  if (Math.hypot(dx, dy) < DEAD_ZONE) return null;
  const angle = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
  let best: Slot | null = null;
  let bestDiff = 70; // pointer must be within 70 degrees of a slot direction
  for (const slot of SLOTS) {
    const diff = Math.abs(((angle - slot.angle + 540) % 360) - 180);
    if (diff < bestDiff) {
      best = slot;
      bestDiff = diff;
    }
  }
  return best;
}

interface Props {
  container: React.RefObject<HTMLElement | null>;
  mode: ShadingMode;
  onChange: (mode: ShadingMode) => void;
}

/**
 * Blender-style shading pie. Press Z over the viewport: the pie opens at the pointer.
 * Flick toward a slot and release Z, or tap Z and click a slot. Esc or a click outside closes it.
 */
export function ShadingPie({ container, mode, onChange }: Props) {
  const [open, setOpen] = useState<{ x: number; y: number } | null>(null);
  const [hover, setHover] = useState<ShadingMode | null>(null);
  const pointer = useRef({ x: 0, y: 0, inside: false });
  const pressedAt = useRef(0);
  const openRef = useRef(open);
  const hoverRef = useRef(hover);
  openRef.current = open;
  hoverRef.current = hover;

  useEffect(() => {
    const el = container.current;
    const toLocal = (e: PointerEvent) => {
      const r = el!.getBoundingClientRect();
      pointer.current = {
        x: e.clientX - r.left,
        y: e.clientY - r.top,
        inside: e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom,
      };
      // While the pointer is over a button the button itself decides (pointerenter/leave); the angle test is
      // only for flicking with Z held, where the pointer is not on a button yet. Mixing both made it flicker.
      const onSlot = e.target instanceof Element && !!e.target.closest(".pie-slot");
      if (openRef.current && !onSlot) {
        const slot = slotAt(pointer.current.x - openRef.current.x, pointer.current.y - openRef.current.y);
        setHover(slot ? slot.mode : null);
      }
    };
    const typing = () => {
      const a = document.activeElement as HTMLElement | null;
      return !!a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable);
    };
    const down = (e: KeyboardEvent) => {
      if (e.key === "Escape" && openRef.current) {
        setOpen(null);
        return;
      }
      if (e.key.toLowerCase() !== "z" || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.repeat) return;
      if (typing() || document.querySelector(".editor-overlay, .models-overlay, .popup-layer")) return;
      if (!el || !pointer.current.inside) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const margin = RADIUS + 70;
      setOpen({
        x: Math.min(Math.max(pointer.current.x, margin), Math.max(r.width - margin, margin)),
        y: Math.min(Math.max(pointer.current.y, 70), Math.max(r.height - 90, 70)),
      });
      setHover(null);
      pressedAt.current = performance.now();
    };
    const up = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "z" || !openRef.current) return;
      // Held and flicked: choose on release. A quick tap leaves the pie open for a click.
      if (performance.now() - pressedAt.current > HOLD_MS) {
        if (hoverRef.current) onChange(hoverRef.current);
        setOpen(null);
      }
    };
    window.addEventListener("pointermove", toLocal);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("pointermove", toLocal);
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [container, onChange]);

  if (!open) return null;
  return (
    <div
      className="pie-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) setOpen(null);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        setOpen(null);
      }}
    >
      <div className={`pie ${hover ? "has-hover" : ""}`} style={{ left: open.x, top: open.y }}>
        <div className="pie-ring" />
        <div className="pie-title">Shading</div>
        {SLOTS.map((slot) => {
          const rad = (slot.angle * Math.PI) / 180;
          return (
            <button
              key={slot.mode}
              className={`pie-slot ${hover === slot.mode ? "hover" : ""} ${mode === slot.mode ? "current" : ""}`}
              title={slot.hint}
              onPointerEnter={() => setHover(slot.mode)}
              onPointerLeave={() => setHover((h) => (h === slot.mode ? null : h))}
              style={{ left: Math.cos(rad) * RADIUS, top: Math.sin(rad) * RADIUS, ["--i" as string]: SLOTS.indexOf(slot) }}
              onClick={() => {
                onChange(slot.mode);
                setOpen(null);
              }}
            >
              <ModeIcon mode={slot.mode} />
              <span>{slot.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
