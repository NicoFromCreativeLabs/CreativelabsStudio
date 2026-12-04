import { useTheme } from "../theme";
import { Environment, OrbitControls, TransformControls, useGLTF } from "@react-three/drei";
import { Canvas, useThree } from "@react-three/fiber";
import { forwardRef, Suspense, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFExporter, type OrbitControls as OrbitControlsImpl, type TransformControls as TransformControlsImpl } from "three-stdlib";
import { faceNormals } from "../topology";
import type { UvWorkspace } from "../useUvWorkspace";
import { SeamOverlay } from "./SeamOverlay";
import { ShadingPie, type ShadingMode } from "./ShadingPie";

interface ShadingMaterials {
  solid: THREE.Material;
  /** For meshes without vertex normals (the glTF loader flat-shades those too). */
  solidFlat: THREE.Material;
  normal: THREE.Material;
  normalFlat: THREE.Material;
  wire: THREE.Material;
}

/** Procedural "matcap" like Blender's default Solid view: a lit grey sphere the shader samples by normal. */
function makeMatcap(): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(size * 0.36, size * 0.3, size * 0.04, size / 2, size / 2, size * 0.52);
  g.addColorStop(0, "#ffffff");
  g.addColorStop(0.35, "#d6d6dc");
  g.addColorStop(0.75, "#8d8d97");
  g.addColorStop(1, "#4a4a55");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeShadingMaterials(): ShadingMaterials {
  const matcap = makeMatcap();
  return {
    solid: new THREE.MeshMatcapMaterial({ matcap }),
    solidFlat: new THREE.MeshMatcapMaterial({ matcap, flatShading: true }),
    normal: new THREE.MeshNormalMaterial(),
    normalFlat: new THREE.MeshNormalMaterial({ flatShading: true }),
    wire: new THREE.MeshBasicMaterial({ color: "#c9ccd6", wireframe: true }),
  };
}

/** Swap every mesh's material for the chosen mode, remembering the originals so they can be restored/exported.
 *  `hidden` takes the triangle mesh out of view when its real polygon edges are drawn instead. */
function applyShading(root: THREE.Object3D, mode: ShadingMode, mats: ShadingMaterials, hidden = false) {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (!mesh.userData.originalMaterial) mesh.userData.originalMaterial = mesh.material;
    const smooth = !!mesh.geometry.attributes.normal;
    const material =
      mode === "material"
        ? mesh.userData.originalMaterial
        : mode === "solid"
          ? smooth ? mats.solid : mats.solidFlat
          : mode === "normal"
            ? smooth ? mats.normal : mats.normalFlat
            : mats.wire;
    mesh.material = material;
    mesh.visible = !hidden;
  });
}

function Model({ url, mode, mats, hidden }: { url: string; mode: ShadingMode; mats: ShadingMaterials; hidden: boolean }) {
  const { scene } = useGLTF(url);
  useEffect(() => {
    applyShading(scene, mode, mats, hidden);
  }, [scene, mode, mats, hidden]);
  return <primitive object={scene} />;
}

export type Viewpoint = "front" | "back" | "right" | "left" | "top" | "bottom";
const DIRECTIONS: Record<Viewpoint, [number, number, number]> = {
  front: [0, 0, 1],
  back: [0, 0, -1],
  right: [1, 0, 0],
  left: [-1, 0, 0],
  top: [0, 1, 0.0001],
  bottom: [0, -1, 0.0001],
};
const HOME = { position: [2.2, 1.6, 2.2] as const, target: [0, 0.7, 0] as const };

export type GizmoMode = "translate" | "rotate" | "scale";

export interface ViewerHandle {
  resetTransform: (only?: GizmoMode) => void;
  exportGLB: () => Promise<ArrayBuffer>;
  setViewpoint: (view: Viewpoint) => void;
  /** Home: the whole model. With `selectionOnly`, the selected edges (Numpad .) */
  frame: (selectionOnly?: boolean) => void;
}

interface Rig {
  camera: THREE.PerspectiveCamera;
  controls: OrbitControlsImpl | null;
  size: { width: number; height: number };
}

/** Hands the camera and controls to the code outside the canvas. */
function RigProbe({ rig }: { rig: React.MutableRefObject<Rig | null> }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const controls = useThree((s) => s.controls) as unknown as OrbitControlsImpl | null;
  const size = useThree((s) => s.size);
  rig.current = { camera, controls, size };
  return null;
}

interface ViewerProps {
  meshUrl: string | null;
  mode: ShadingMode;
  onMode: (mode: ShadingMode) => void;
  adjustMode: boolean;
  gizmoMode: GizmoMode;
  /** UV workspace of the version on screen: real quad wireframe, selection, seams and edge picking */
  uv: UvWorkspace;
  onContextMenu: (x: number, y: number) => void;
}

export const Viewer = forwardRef<ViewerHandle, ViewerProps>(function Viewer(
  { meshUrl, mode, onMode, adjustMode, gizmoMode, uv, onContextMenu },
  ref,
) {
  const groupRef = useRef<THREE.Group | null>(null);
  const transformRef = useRef<TransformControlsImpl | null>(null);
  const rig = useRef<Rig | null>(null);
  const [groupNode, setGroupNode] = useState<THREE.Group | null>(null);
  const [dragging, setDragging] = useState(false);
  const mats = useMemo(makeShadingMaterials, []);
  const { theme } = useTheme();
  useEffect(() => {
    (mats.wire as THREE.MeshBasicMaterial).color.set(theme === "dark" ? "#d0d0d0" : "#1a1a1a");
  }, [mats, theme]);
  const viewerRef = useRef<HTMLDivElement>(null);
  const wireColor = theme === "dark" ? "#d0d0d0" : "#1a1a1a";
  // optimised models know their polygons, so Wireframe shows quads instead of the GLB's triangles
  const quadWire = mode === "wireframe" && uv.editable;
  const shading = useRef({ mode, quadWire });
  shading.current = { mode, quadWire };

  // TransformControls' "dragging-changed" event isn't part of drei's typed
  // JSX event props (it's a plain three.js EventDispatcher event with no
  // static type declaration), so it's wired up imperatively instead.
  useEffect(() => {
    const controls = transformRef.current as unknown as THREE.EventDispatcher<{
      "dragging-changed": { value: boolean };
    }> | null;
    if (!controls) return;
    const handle = (event: { value?: boolean }) => setDragging(!!event.value);
    controls.addEventListener("dragging-changed", handle);
    return () => {
      controls.removeEventListener("dragging-changed", handle);
      setDragging(false);
    };
  }, [groupNode, adjustMode]);

  // A fresh generation should start from the pipeline's own best-guess
  // orientation/scale (from normalize_mesh), not whatever the user left the
  // gizmo at for a previous mesh.
  useEffect(() => {
    resetTransform();
  }, [meshUrl]);

  function resetTransform(only?: GizmoMode) {
    const g = groupRef.current;
    if (!g) return;
    if (!only || only === "translate") g.position.set(0, 0, 0);
    if (!only || only === "rotate") g.rotation.set(0, 0, 0);
    if (!only || only === "scale") g.scale.set(1, 1, 1);
  }

  function lookFrom(direction: THREE.Vector3, target: THREE.Vector3, distance: number) {
    const r = rig.current;
    if (!r?.controls) return;
    r.controls.target.copy(target);
    r.camera.position.copy(target).addScaledVector(direction.normalize(), distance);
    r.controls.update();
  }

  useImperativeHandle(ref, () => ({
    resetTransform,
    setViewpoint(view) {
      const r = rig.current;
      if (!r?.controls) return;
      lookFrom(new THREE.Vector3(...DIRECTIONS[view]), r.controls.target.clone(), r.camera.position.distanceTo(r.controls.target));
    },
    frame(selectionOnly) {
      const r = rig.current;
      const g = groupRef.current;
      if (!r?.controls || !g) return;
      const box = new THREE.Box3();
      const t = uv.topology;
      if (selectionOnly && t && uv.selected.size) {
        g.updateMatrixWorld();
        const p = new THREE.Vector3();
        uv.selected.forEach((e) => t.edges[e]?.forEach((v) => box.expandByPoint(p.fromArray(t.verts[v]).applyMatrix4(g.matrixWorld))));
      } else {
        box.setFromObject(g);
      }
      if (box.isEmpty()) return lookFrom(new THREE.Vector3(...HOME.position).sub(new THREE.Vector3(...HOME.target)), new THREE.Vector3(...HOME.target), 3.2);
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      const half = THREE.MathUtils.degToRad(r.camera.fov / 2);
      const narrow = Math.min(half, Math.atan(Math.tan(half) * r.camera.aspect));
      lookFrom(r.camera.position.clone().sub(r.controls.target), sphere.center, Math.max(0.25, (sphere.radius / Math.sin(narrow)) * 1.05));
    },
    exportGLB() {
      return new Promise<ArrayBuffer>((resolve, reject) => {
        const g = groupRef.current;
        if (!g) {
          reject(new Error("nothing to export"));
          return;
        }
        // Solid/Wireframe swap materials for display only; export the real ones.
        applyShading(g, "material", mats);
        const restore = () => applyShading(g, shading.current.mode, mats, shading.current.quadWire);
        new GLTFExporter().parse(
          g,
          (result) => {
            restore();
            if (result instanceof ArrayBuffer) resolve(result);
            else reject(new Error("expected binary glTF output"));
          },
          (err) => {
            restore();
            reject(err instanceof Error ? err : new Error(String(err)));
          },
          { binary: true },
        );
      });
    },
  }));

  // ---- box select (B): a rectangle drawn over the viewport
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  useEffect(() => {
    if (!uv.boxSelecting) setBox(null);
  }, [uv.boxSelecting]);

  function edgesInBox(b: { x0: number; y0: number; x1: number; y1: number }): number[] {
    const r = rig.current;
    const g = groupRef.current;
    const t = uv.topology;
    if (!r || !g || !t) return [];
    g.updateMatrixWorld();
    const [left, right] = [Math.min(b.x0, b.x1), Math.max(b.x0, b.x1)];
    const [top, bottom] = [Math.min(b.y0, b.y1), Math.max(b.y0, b.y1)];
    const normals = faceNormals(t).map((n) => n.transformDirection(g.matrixWorld));
    const mid = new THREE.Vector3();
    const other = new THREE.Vector3();
    const toCamera = new THREE.Vector3();
    return t.edges.flatMap(([a, c], e) => {
      mid.fromArray(t.verts[a]).add(other.fromArray(t.verts[c])).multiplyScalar(0.5).applyMatrix4(g.matrixWorld);
      // in solid view only edges on faces turned towards you; wireframe selects through the model, as in Blender
      toCamera.copy(r.camera.position).sub(mid);
      if (!quadWire && !t.edgeFaces[e].some((f) => normals[f].dot(toCamera) > 0)) return [];
      mid.project(r.camera);
      if (mid.z > 1) return [];
      const x = ((mid.x + 1) / 2) * r.size.width;
      const y = ((1 - mid.y) / 2) * r.size.height;
      return x >= left && x <= right && y >= top && y <= bottom ? [e] : [];
    });
  }

  const local = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  return (
    <div className="viewer" ref={viewerRef} onContextMenu={(e) => e.preventDefault()}>
      <Canvas
        camera={{ position: [...HOME.position], fov: 45 }}
        // clicking empty space clears the selection
        onPointerMissed={(e) => {
          if (uv.editMode && uv.selected.size && e.type === "click" && !e.shiftKey) uv.selectNone();
        }}
      >
        <ambientLight intensity={0.6} />
        <directionalLight position={[5, 5, 5]} intensity={1.2} />
        <Suspense fallback={null}>
          <group
            ref={(node) => {
              groupRef.current = node;
              if (node && node !== groupNode) setGroupNode(node);
            }}
          >
            {meshUrl && <Model key={meshUrl} url={meshUrl} mode={mode} mats={mats} hidden={quadWire} />}
          </group>
          {meshUrl && uv.topology && (quadWire || uv.editMode || uv.hoverFace !== null) && (
            <SeamOverlay uv={uv} source={groupNode} wireframe={quadWire} wireColor={wireColor} onContextMenu={onContextMenu} />
          )}
          <Environment preset="city" />
        </Suspense>
        {adjustMode && groupNode && <TransformControls ref={transformRef} object={groupNode} mode={gizmoMode} />}
        {/* Generated meshes are normalized to rest on y=0 with a max dimension
            of ~1.6 units, so aim the camera roughly at object-center height
            instead of ground level. Mouse as in Blender: middle drag orbits
            (left drag too, for trackpads), Shift pans, the wheel zooms. */}
        <OrbitControls
          makeDefault
          enableDamping
          enabled={!dragging && !uv.boxSelecting}
          target={[...HOME.target]}
          mouseButtons={{ LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: uv.editMode ? undefined : THREE.MOUSE.PAN }}
        />
        <RigProbe rig={rig} />
        <gridHelper key={theme} args={[10, 10, theme === "dark" ? "#3a3a3a" : "#9a9a9a", theme === "dark" ? "#1c1c1c" : "#dcdcdc"]} />
      </Canvas>
      {uv.boxSelecting && (
        <div
          className="box-select"
          onPointerDown={(e) => {
            if (e.button === 2) return uv.setBoxSelecting(false);
            e.currentTarget.setPointerCapture(e.pointerId);
            const p = local(e);
            setBox({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
          }}
          onPointerMove={(e) => {
            const p = local(e);
            setBox((b) => (b ? { ...b, x1: p.x, y1: p.y } : b));
          }}
          onPointerUp={(e) => {
            if (!box) return;
            // Blender: drag adds, Ctrl drag (or the middle button) removes
            uv.selectBox(edgesInBox(box), e.ctrlKey || e.metaKey || e.button === 1);
            uv.setBoxSelecting(false);
          }}
        >
          {box && (
            <i style={{ left: Math.min(box.x0, box.x1), top: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) }} />
          )}
        </div>
      )}
      <ShadingPie container={viewerRef} mode={mode} onChange={onMode} />
      {!meshUrl && <div className="viewer-empty">Generate something to see it here</div>}
    </div>
  );
});
