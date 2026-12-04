import { Line } from "@react-three/drei";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { faceNormals, type Topology } from "../topology";
import { modifiersOf, type UvWorkspace } from "../useUvWorkspace";

export const SEAM = "#ff2d2d";
export const SELECTED = "#ff9d00";
export const ACTIVE = "#ffffff";
const HOVER = "#ffe14d";

/** Real polygon edges, seams, selection and edge picking, drawn over the model and following its transform. */
export function SeamOverlay({
  uv,
  source,
  wireframe,
  wireColor,
  onContextMenu,
}: {
  uv: UvWorkspace;
  source: THREE.Object3D | null;
  wireframe: boolean;
  wireColor: string;
  onContextMenu: (x: number, y: number) => void;
}) {
  const topology = uv.topology!;
  const group = useRef<THREE.Group>(null);
  const [hoverEdge, setHoverEdge] = useState<number | null>(null);

  // a sibling of the model, not a child, so exporting GLB never includes these helper lines
  useFrame(() => {
    if (!group.current || !source) return;
    group.current.position.copy(source.position);
    group.current.quaternion.copy(source.quaternion);
    group.current.scale.copy(source.scale);
  });

  // vertices nudged outwards so lines are not swallowed by the surface they lie on
  const lifted = useMemo(() => lift(topology, 0.0015), [topology]);

  const wire = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(topology.edges.flatMap(([a, b]) => [...lifted[a], ...lifted[b]]), 3));
    return g;
  }, [topology, lifted]);

  const pick = useMemo(() => {
    const positions: number[] = [];
    const face: number[] = [];
    topology.faces.forEach((f, i) => {
      for (let k = 1; k + 1 < f.length; k++) {
        positions.push(...topology.verts[f[0]], ...topology.verts[f[k]], ...topology.verts[f[k + 1]]);
        face.push(i);
      }
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.computeBoundingSphere();
    return { geometry, face };
  }, [topology]);

  useEffect(() => () => wire.dispose(), [wire]);
  useEffect(() => () => pick.geometry.dispose(), [pick]);

  const points = (edges: Iterable<number>) => [...edges].flatMap((e) => (topology.edges[e] ? topology.edges[e].map((v) => lifted[v]) : []));
  const seamPoints = useMemo(() => (uv.editMode ? points(uv.seams) : []), [uv.seams, uv.editMode, lifted]); // eslint-disable-line react-hooks/exhaustive-deps
  const selectedPoints = useMemo(() => (uv.editMode ? points(uv.selected) : []), [uv.selected, uv.editMode, lifted]); // eslint-disable-line react-hooks/exhaustive-deps

  // the whole UV island under the pointer, from the layout currently drawn in the UV editor
  const island = uv.hoverFace === null ? -1 : (uv.layout?.island[uv.hoverFace] ?? -1);
  const islandGeometry = useMemo(() => {
    const layout = uv.layout;
    if (island < 0 || !layout || layout.faces.length !== topology.faces.length) return null;
    const raised = lift(topology, 0.0008);
    const positions: number[] = [];
    topology.faces.forEach((f, i) => {
      if (layout.island[i] !== island) return;
      for (let k = 1; k + 1 < f.length; k++) positions.push(...raised[f[0]], ...raised[f[k]], ...raised[f[k + 1]]);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    return g;
  }, [island, uv.layout, topology]);
  useEffect(() => () => islandGeometry?.dispose(), [islandGeometry]);

  function nearestEdge(face: number, point: THREE.Vector3): number {
    const line = new THREE.Line3();
    const closest = new THREE.Vector3();
    let best = topology.faceEdges[face][0];
    let bestDistance = Infinity;
    for (const e of topology.faceEdges[face]) {
      const [a, b] = topology.edges[e];
      line.start.fromArray(topology.verts[a]);
      line.end.fromArray(topology.verts[b]);
      const d = line.closestPointToPoint(point, true, closest).distanceToSquared(point);
      if (d < bestDistance) {
        bestDistance = d;
        best = e;
      }
    }
    return best;
  }

  const hit = (e: ThreeEvent<PointerEvent | MouseEvent>) => {
    const face = pick.face[e.faceIndex!];
    return { face, edge: nearestEdge(face, e.object.worldToLocal(e.point.clone())) };
  };

  return (
    <group ref={group}>
      {(wireframe || uv.editMode) && (
        <lineSegments geometry={wire} raycast={() => null}>
          <lineBasicMaterial color={wireColor} transparent opacity={wireframe ? 0.85 : 0.35} />
        </lineSegments>
      )}
      {seamPoints.length > 0 && <Line points={seamPoints} segments color={SEAM} lineWidth={3.5} raycast={() => null} />}
      {selectedPoints.length > 0 && (
        <Line points={selectedPoints} segments color={SELECTED} lineWidth={2} polygonOffset polygonOffsetFactor={-4} raycast={() => null} />
      )}
      {uv.editMode && uv.active !== null && uv.selected.has(uv.active) && (
        <Line points={points([uv.active])} color={ACTIVE} lineWidth={3} depthTest={false} raycast={() => null} />
      )}
      {uv.editMode && hoverEdge !== null && hoverEdge < topology.edges.length && (
        <Line points={points([hoverEdge])} color={HOVER} lineWidth={4} depthTest={false} raycast={() => null} />
      )}
      {islandGeometry && (
        <mesh geometry={islandGeometry} raycast={() => null}>
          <meshBasicMaterial color={SELECTED} transparent opacity={0.28} side={THREE.DoubleSide} depthWrite={false} />
        </mesh>
      )}
      {uv.editMode && (
        <mesh
          geometry={pick.geometry}
          onPointerMove={(e) => {
            e.stopPropagation();
            const { face, edge } = hit(e);
            if (edge !== hoverEdge) setHoverEdge(edge);
            if (face !== uv.hoverFace) uv.setHoverFace(face);
          }}
          onPointerOut={() => {
            setHoverEdge(null);
            uv.setHoverFace(null);
          }}
          onClick={(e) => {
            e.stopPropagation();
            if (e.delta > 4) return; // that was an orbit drag
            uv.pick(hit(e).edge, modifiersOf(e.nativeEvent));
          }}
          onContextMenu={(e) => {
            e.stopPropagation();
            e.nativeEvent.preventDefault();
            if (e.delta > 4) return; // that was a pan
            // nothing selected yet: the menu acts on the edge under the pointer
            if (!uv.selected.size) uv.pick(hit(e).edge, modifiersOf({ shiftKey: false, altKey: false, ctrlKey: false, metaKey: false }));
            onContextMenu(e.nativeEvent.clientX, e.nativeEvent.clientY);
          }}
        >
          <meshBasicMaterial visible={false} side={THREE.DoubleSide} />
        </mesh>
      )}
    </group>
  );
}

function lift(t: Topology, distance: number): [number, number, number][] {
  const normals = t.verts.map(() => new THREE.Vector3());
  faceNormals(t).forEach((n, f) => t.faces[f].forEach((v) => normals[v].add(n)));
  return t.verts.map((p, i) => {
    const n = normals[i].normalize();
    return [p[0] + n.x * distance, p[1] + n.y * distance, p[2] + n.z * distance];
  });
}
