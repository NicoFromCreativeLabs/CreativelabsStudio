import { useTheme } from "../theme";
import { Environment, OrbitControls, TransformControls, useGLTF } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { forwardRef, Suspense, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFExporter, type TransformControls as TransformControlsImpl } from "three-stdlib";
import { ModeIcon, ShadingPie, type ShadingMode } from "./ShadingPie";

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

/** Swap every mesh's material for the chosen mode, remembering the originals so they can be restored/exported. */
function applyShading(root: THREE.Object3D, mode: ShadingMode, mats: ShadingMaterials) {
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
  });
}

function Model({ url, mode, mats }: { url: string; mode: ShadingMode; mats: ShadingMaterials }) {
  const { scene } = useGLTF(url);
  useEffect(() => {
    applyShading(scene, mode, mats);
  }, [scene, mode, mats]);
  return <primitive object={scene} />;
}

export interface ViewerHandle {
  resetTransform: () => void;
  exportGLB: () => Promise<ArrayBuffer>;
}

export type GizmoMode = "translate" | "rotate" | "scale";

interface ViewerProps {
  meshUrl: string | null;
  adjustMode: boolean;
  gizmoMode: GizmoMode;
  onDraggingChange?: (dragging: boolean) => void;
}

export const Viewer = forwardRef<ViewerHandle, ViewerProps>(function Viewer(
  { meshUrl, adjustMode, gizmoMode, onDraggingChange },
  ref,
) {
  const groupRef = useRef<THREE.Group | null>(null);
  const transformRef = useRef<TransformControlsImpl | null>(null);
  const [groupNode, setGroupNode] = useState<THREE.Group | null>(null);
  const [dragging, setDragging] = useState(false);
  const [mode, setMode] = useState<ShadingMode>("material");
  const modeRef = useRef<ShadingMode>("material");
  modeRef.current = mode;
  const mats = useMemo(makeShadingMaterials, []);
  const { theme } = useTheme();
  useEffect(() => {
    (mats.wire as THREE.MeshBasicMaterial).color.set(theme === "dark" ? "#d0d0d0" : "#1a1a1a");
  }, [mats, theme]);
  const viewerRef = useRef<HTMLDivElement>(null);

  // TransformControls' "dragging-changed" event isn't part of drei's typed
  // JSX event props (it's a plain three.js EventDispatcher event with no
  // static type declaration), so it's wired up imperatively instead.
  useEffect(() => {
    // Cast needed: "dragging-changed" is a real event this control dispatches
    // at runtime, but it isn't part of the statically typed Object3DEventMap.
    const controls = transformRef.current as unknown as THREE.EventDispatcher<{
      "dragging-changed": { value: boolean };
    }> | null;
    if (!controls) return;
    const handleDraggingChanged = (event: { value?: boolean }) => {
      const isDragging = !!event.value;
      setDragging(isDragging);
      onDraggingChange?.(isDragging);
    };
    controls.addEventListener("dragging-changed", handleDraggingChanged);
    return () => controls.removeEventListener("dragging-changed", handleDraggingChanged);
  }, [groupNode, adjustMode, onDraggingChange]);

  // A fresh generation should start from the pipeline's own best-guess
  // orientation/scale (from normalize_mesh), not whatever the user left the
  // gizmo at for a previous mesh.
  useEffect(() => {
    const g = groupRef.current;
    if (!g) return;
    g.position.set(0, 0, 0);
    g.rotation.set(0, 0, 0);
    g.scale.set(1, 1, 1);
  }, [meshUrl]);

  useImperativeHandle(ref, () => ({
    resetTransform() {
      const g = groupRef.current;
      if (!g) return;
      g.position.set(0, 0, 0);
      g.rotation.set(0, 0, 0);
      g.scale.set(1, 1, 1);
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
        const restore = () => applyShading(g, modeRef.current, mats);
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

  return (
    <div className="viewer" ref={viewerRef}>
      <Canvas camera={{ position: [2.2, 1.6, 2.2], fov: 45 }}>
        <ambientLight intensity={0.6} />
        <directionalLight position={[5, 5, 5]} intensity={1.2} />
        <Suspense fallback={null}>
          <group
            ref={(node) => {
              groupRef.current = node;
              if (node && node !== groupNode) setGroupNode(node);
            }}
          >
            {meshUrl && <Model key={meshUrl} url={meshUrl} mode={mode} mats={mats} />}
          </group>
          <Environment preset="city" />
        </Suspense>
        {adjustMode && groupNode && <TransformControls ref={transformRef} object={groupNode} mode={gizmoMode} />}
        {/* Generated meshes are normalized to rest on y=0 with a max dimension
            of ~1.6 units, so aim the camera roughly at object-center height
            instead of ground level. Disabled while dragging the transform
            gizmo so the two controls don't fight over pointer events. */}
        <OrbitControls makeDefault enableDamping enabled={!dragging} target={[0, 0.7, 0]} />
        <gridHelper key={theme} args={[10, 10, theme === "dark" ? "#3a3a3a" : "#9a9a9a", theme === "dark" ? "#1c1c1c" : "#dcdcdc"]} />
      </Canvas>
      {meshUrl && (
        <div className="shading-header" title="Viewport shading (press Z for the pie menu)">
          {(["wireframe", "solid", "material", "normal"] as const).map((m) => (
            <button
              key={m}
              className={mode === m ? "active" : ""}
              onClick={() => setMode(m)}
              title={m === "wireframe" ? "Wireframe" : m === "solid" ? "Solid" : m === "material" ? "Material Preview" : "Normals"}
            >
              <ModeIcon mode={m} />
            </button>
          ))}
        </div>
      )}
      <ShadingPie container={viewerRef} mode={mode} onChange={setMode} />
      {!meshUrl && <div className="viewer-empty">Generate something to see it here</div>}
    </div>
  );
});
