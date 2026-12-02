import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { useTheme } from "../theme";

// The CreativelabsGTO "CL" mark as a small toy to play with while a shape is being generated.
// It turns slowly on its own. Drag to spin it (it keeps its momentum), click to pull the two halves apart; a few
// seconds after you let go it eases back into the idle turn. The halves rest at the logo's true spacing.

const C_PTS: [number, number][] = [[279, 2], [292, 16], [292, 95], [70, 312], [292, 530], [292, 605], [279, 620], [0, 345], [0, 275]];
const L_PTS: [number, number][] = [[318, 2], [375, 60], [375, 457], [472, 362], [522, 412], [320, 618], [303, 600], [303, 18]];
const CX = 261;
const CY = 310;
const SCALE = 1 / 310; // logo height becomes 2 world units

function shapeFrom(pts: [number, number][]): THREE.Shape {
  return new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2((x - CX) * SCALE, -(y - CY) * SCALE)));
}

const IDLE_SPEED = 0.6; // rad/s: one full turn about every 10 seconds
const IDLE_DELAY = 2.5; // seconds of no interaction before the idle turn resumes

const reduced = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches && document.documentElement.dataset.motion !== "full";

function Mark({ progress }: { progress: number }) {
  const { theme } = useTheme();
  const dark = theme === "dark";
  const body = dark ? "#f4f4f4" : "#111111";
  const edge = dark ? "#ffffff" : "#000000";
  const glowColor = dark ? "#ffffff" : "#666666";
  const root = useRef<THREE.Group>(null);
  const left = useRef<THREE.Group>(null);
  const right = useRef<THREE.Group>(null);
  const { gl } = useThree();
  const state = useRef({
    yaw: 0,
    pitch: 0,
    vYaw: 0,
    vPitch: 0,
    dragging: false,
    lastX: 0,
    lastY: 0,
    burst: 0, // 0..1, click "explosion", decays
    spin: 0, // current idle turn speed (rad/s), eased in and out
    idleFor: IDLE_DELAY, // seconds since the user last touched it; starts "idle" so it turns from the first frame
    hover: 0,
    px: 0,
    py: 0,
    t: 0,
  });

  const geos = useMemo(() => {
    const opts = { depth: 0.26, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.025, bevelSegments: 2 };
    const make = (pts: [number, number][]) => {
      const g = new THREE.ExtrudeGeometry(shapeFrom(pts), opts);
      g.translate(0, 0, -0.13);
      return { g, edges: new THREE.EdgesGeometry(g, 25) };
    };
    return { c: make(C_PTS), l: make(L_PTS) };
  }, []);
  useEffect(() => () => [geos.c, geos.l].forEach((o) => (o.g.dispose(), o.edges.dispose())), [geos]);

  useEffect(() => {
    const el = gl.domElement;
    const s = state.current;
    const down = (e: PointerEvent) => {
      s.dragging = true;
      s.lastX = e.clientX;
      s.lastY = e.clientY;
      s.vYaw = 0;
      s.vPitch = 0;
      s.spin = 0;
      s.idleFor = 0;
      el.setPointerCapture(e.pointerId);
      el.style.cursor = "grabbing";
      (el as HTMLElement & { _moved?: number })._moved = 0;
    };
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      s.px = ((e.clientX - r.left) / r.width) * 2 - 1;
      s.py = ((e.clientY - r.top) / r.height) * 2 - 1;
      if (!s.dragging) return;
      const dx = e.clientX - s.lastX;
      const dy = e.clientY - s.lastY;
      s.lastX = e.clientX;
      s.lastY = e.clientY;
      s.yaw += dx * 0.012;
      s.pitch = THREE.MathUtils.clamp(s.pitch + dy * 0.008, -0.7, 0.7);
      s.vYaw = dx * 0.012;
      s.vPitch = dy * 0.008;
      (el as HTMLElement & { _moved?: number })._moved = ((el as HTMLElement & { _moved?: number })._moved ?? 0) + Math.abs(dx) + Math.abs(dy);
    };
    const up = (e: PointerEvent) => {
      s.dragging = false;
      s.idleFor = 0;
      el.style.cursor = "grab";
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      // a click (barely moved) pulls the halves apart
      if (((el as HTMLElement & { _moved?: number })._moved ?? 0) < 6) s.burst = 1;
    };
    const enter = () => (s.hover = 1);
    const leave = () => {
      s.hover = 0;
      s.px = 0;
      s.py = 0;
    };
    el.style.cursor = "grab";
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointerenter", enter);
    el.addEventListener("pointerleave", leave);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointerenter", enter);
      el.removeEventListener("pointerleave", leave);
    };
  }, [gl]);

  const calm = reduced();
  const matL = useRef<THREE.MeshStandardMaterial>(null);
  const matR = useRef<THREE.MeshStandardMaterial>(null);

  useFrame((_, dt) => {
    const s = state.current;
    s.t += dt;
    if (!s.dragging) {
      // the user's flick keeps its momentum; once it has settled and they have left it alone, ease into the idle turn
      s.yaw += s.vYaw;
      s.pitch = THREE.MathUtils.clamp(s.pitch + s.vPitch, -0.7, 0.7);
      s.vYaw *= 0.94;
      s.vPitch *= 0.94;
      s.idleFor += dt;
      const settled = Math.abs(s.vYaw) < 0.004 && Math.abs(s.vPitch) < 0.004;
      const idle = !calm && settled && s.idleFor >= IDLE_DELAY;
      s.spin += ((idle ? IDLE_SPEED : 0) - s.spin) * Math.min(1, dt * 1.5);
      s.yaw += s.spin * dt;
      if (settled) s.pitch += ((calm ? 0 : Math.sin(s.t * 0.5) * 0.08) - s.pitch) * Math.min(1, dt * 2);
    }
    s.burst = Math.max(0, s.burst - dt * 0.9);
    const burstEase = Math.sin(Math.min(1, s.burst) * Math.PI) ; // out and back
    const open = burstEase * 1.1; // 0 at rest: the halves sit at the logo's own spacing
    if (root.current) {
      root.current.rotation.y = s.yaw + s.px * 0.25 * s.hover;
      root.current.rotation.x = s.pitch + s.py * 0.15 * s.hover;
      root.current.position.y = calm ? 0 : Math.sin(s.t * 1.3) * 0.04;
    }
    if (left.current) {
      left.current.position.x += (-open * 0.5 - left.current.position.x) * Math.min(1, dt * 7);
      left.current.position.z = burstEase * 0.35;
    }
    if (right.current) {
      right.current.position.x += (open * 0.5 - right.current.position.x) * Math.min(1, dt * 7);
      right.current.position.z = -burstEase * 0.35;
    }
    const glow = 0.12 + s.hover * 0.12 + burstEase * 0.6 + progress * 0.1;
    if (matL.current) matL.current.emissiveIntensity = glow;
    if (matR.current) matR.current.emissiveIntensity = glow;
  });

  return (
    <group ref={root}>
      <group ref={left}>
        <mesh geometry={geos.c.g}>
          <meshStandardMaterial ref={matL} color={body} metalness={0.55} roughness={0.28} emissive={glowColor} emissiveIntensity={0.12} />
        </mesh>
        <lineSegments geometry={geos.c.edges}>
          <lineBasicMaterial color={edge} transparent opacity={dark ? 0.55 : 0.8} />
        </lineSegments>
      </group>
      <group ref={right}>
        <mesh geometry={geos.l.g}>
          <meshStandardMaterial ref={matR} color={body} metalness={0.55} roughness={0.28} emissive={glowColor} emissiveIntensity={0.12} />
        </mesh>
        <lineSegments geometry={geos.l.edges}>
          <lineBasicMaterial color={edge} transparent opacity={dark ? 0.55 : 0.8} />
        </lineSegments>
      </group>
    </group>
  );
}

/** Three tilted orbits with bodies that really travel around them; the whole system slowly precesses so the rings breathe. */
const ORBITS = [
  { r: 1.62, tilt: [1.15, 0, 0] as [number, number, number], speed: 0.9, opacity: 0.28, dots: [0, Math.PI] },
  { r: 1.95, tilt: [1.15, 0, 0.6] as [number, number, number], speed: -0.55, opacity: 0.16, dots: [1.2] },
  { r: 2.3, tilt: [0.55, 0, -0.5] as [number, number, number], speed: 0.35, opacity: 0.1, dots: [0.4, 3.9] },
];

function Orbit() {
  const ring = useTheme().theme === "dark" ? "#ffffff" : "#000000";
  const system = useRef<THREE.Group>(null);
  const spinners = useRef<(THREE.Group | null)[]>([]);
  const calm = reduced();
  useFrame((_, dt) => {
    if (calm) return;
    if (system.current) system.current.rotation.y += dt * 0.18;
    ORBITS.forEach((o, i) => {
      const g = spinners.current[i];
      if (g) g.rotation.z += dt * o.speed;
    });
  });
  return (
    <group ref={system}>
      {ORBITS.map((o, i) => (
        <group key={i} rotation={o.tilt}>
          <mesh>
            <ringGeometry args={[o.r, o.r + 0.014, 128]} />
            <meshBasicMaterial color={ring} transparent opacity={o.opacity} side={THREE.DoubleSide} />
          </mesh>
          <group ref={(n) => (spinners.current[i] = n)}>
            {o.dots.map((a, k) => (
              <mesh key={k} position={[Math.cos(a) * o.r, Math.sin(a) * o.r, 0]}>
                <sphereGeometry args={[k === 0 ? 0.045 : 0.03, 12, 12]} />
                <meshBasicMaterial color={ring} />
              </mesh>
            ))}
          </group>
        </group>
      ))}
    </group>
  );
}

export function LogoForge({ progress, label }: { progress: number; label: string }) {
  const [hint, setHint] = useState(true);
  const pct = Math.round(Math.min(1, Math.max(0, progress)) * 100);
  return (
    <div className="forge" onPointerDown={() => setHint(false)}>
      <div className="forge-canvas">
        <Canvas camera={{ position: [0, 0, 4.6], fov: 38 }} dpr={[1, 2]} gl={{ antialias: true, alpha: true }}>
          <ambientLight intensity={0.55} />
          <directionalLight position={[3, 4, 5]} intensity={2.1} />
          <directionalLight position={[-4, -1, -2]} intensity={0.8} color="#ffffff" />
          <pointLight position={[0, 0, 3]} intensity={6} distance={9} color="#ffffff" />
          <Orbit />
          <Mark progress={progress} />
        </Canvas>
      </div>
      <div className="forge-caption">
        <strong>{label}</strong>
        <span className="forge-pct">{pct > 0 ? `${pct}%` : ""}</span>
      </div>
      <div className={`forge-hint ${hint ? "" : "off"}`}>DRAG TO SPIN · CLICK TO PULL IT APART</div>
    </div>
  );
}
