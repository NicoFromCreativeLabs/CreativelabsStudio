import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";

// The CreativelabsGTO "CL" mark as a small toy to play with while a shape is being generated.
// Drag to spin it (it keeps its momentum), click to pull the two halves apart, hover to wake it up.
// The gap between the halves closes as the job progresses, so the logo is whole when the shape is.

const C_PTS: [number, number][] = [[279, 2], [292, 16], [292, 95], [70, 312], [292, 530], [292, 605], [279, 620], [0, 345], [0, 275]];
const L_PTS: [number, number][] = [[318, 2], [375, 60], [375, 457], [472, 362], [522, 412], [320, 618], [303, 600], [303, 18]];
const CX = 261;
const CY = 310;
const SCALE = 1 / 310; // logo height becomes 2 world units

function shapeFrom(pts: [number, number][]): THREE.Shape {
  return new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2((x - CX) * SCALE, -(y - CY) * SCALE)));
}

const reduced = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches && document.documentElement.dataset.motion !== "full";

function Mark({ progress }: { progress: number }) {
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
      // momentum, then a slow spring back to a gentle sway so the mark is always readable
      s.yaw += s.vYaw;
      s.pitch = THREE.MathUtils.clamp(s.pitch + s.vPitch, -0.7, 0.7);
      s.vYaw *= 0.94;
      s.vPitch *= 0.94;
      const sway = calm ? 0 : Math.sin(s.t * 0.7) * 0.5;
      const turns = Math.round((s.yaw - sway) / (Math.PI * 2));
      const target = sway + turns * Math.PI * 2;
      if (Math.abs(s.vYaw) < 0.004) s.yaw += (target - s.yaw) * Math.min(1, dt * 1.4);
      if (Math.abs(s.vPitch) < 0.004) s.pitch += ((calm ? 0 : Math.sin(s.t * 0.5) * 0.08) - s.pitch) * Math.min(1, dt * 2);
    }
    s.burst = Math.max(0, s.burst - dt * 0.9);
    const burstEase = Math.sin(Math.min(1, s.burst) * Math.PI) ; // out and back
    const open = (1 - THREE.MathUtils.clamp(progress, 0, 1)) * 0.55 + 0.04 + (1 - s.burst) * 0 + burstEase * 1.1;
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
          <meshStandardMaterial ref={matL} color="#f4f5f7" metalness={0.55} roughness={0.28} emissive="#8fa5ff" emissiveIntensity={0.12} />
        </mesh>
        <lineSegments geometry={geos.c.edges}>
          <lineBasicMaterial color="#ffffff" transparent opacity={0.55} />
        </lineSegments>
      </group>
      <group ref={right}>
        <mesh geometry={geos.l.g}>
          <meshStandardMaterial ref={matR} color="#f4f5f7" metalness={0.55} roughness={0.28} emissive="#8fa5ff" emissiveIntensity={0.12} />
        </mesh>
        <lineSegments geometry={geos.l.edges}>
          <lineBasicMaterial color="#ffffff" transparent opacity={0.55} />
        </lineSegments>
      </group>
    </group>
  );
}

/** Thin orbit rings and a few drifting points: the same quiet "something is forming" cue the old orb had. */
function Orbit() {
  const g = useRef<THREE.Group>(null);
  const calm = reduced();
  useFrame((_, dt) => {
    if (g.current && !calm) g.current.rotation.z += dt * 0.12;
  });
  return (
    <group ref={g} rotation={[1.15, 0, 0]}>
      <mesh>
        <ringGeometry args={[1.62, 1.635, 96]} />
        <meshBasicMaterial color="#ffffff" transparent opacity={0.28} side={THREE.DoubleSide} />
      </mesh>
      <mesh rotation={[0, 0, 0.6]}>
        <ringGeometry args={[1.95, 1.96, 96]} />
        <meshBasicMaterial color="#ffffff" transparent opacity={0.12} side={THREE.DoubleSide} />
      </mesh>
      <mesh position={[1.62, 0, 0]}>
        <sphereGeometry args={[0.035, 12, 12]} />
        <meshBasicMaterial color="#ffffff" />
      </mesh>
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
          <directionalLight position={[-4, -1, -2]} intensity={0.8} color="#8fa5ff" />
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
