import * as THREE from "three";
import { GLTFLoader } from "three-stdlib";

/** A mesh as polygons. Optimised versions get this from Blender (real quads); other models are read from their GLB. */
export interface TopologyData {
  verts: number[][];
  faces: number[][];
  /** per face: u,v for each corner (origin bottom-left, as in Blender). Empty when the mesh has no UVs. */
  uvs: number[][];
  /** seam edges as vertex-index pairs */
  seams: number[][];
}

export interface Topology extends TopologyData {
  edges: [number, number][];
  edgeFaces: number[][];
  /** faceEdges[f][i] is the edge between corner i and corner i+1 */
  faceEdges: number[][];
  vertEdges: number[][];
  seamEdges: Set<number>;
  /** UV island of each face */
  island: Int32Array;
  islandCount: number;
  /** per face log2(texture area / surface area), relative to the average: 0 is even, negative gets fewer pixels */
  stretch: Float32Array;
  /** how much of the 0-1 UV square the islands cover */
  coverage: number;
}

const pairKey = (a: number, b: number) => (a < b ? `${a}_${b}` : `${b}_${a}`);

export function buildTopology(data: TopologyData, seamsFromUvs = false): Topology {
  const { verts, faces, uvs } = data;
  const hasUv = uvs.length === faces.length && faces.length > 0;
  const edges: [number, number][] = [];
  const edgeFaces: number[][] = [];
  const vertEdges: number[][] = verts.map(() => []);
  const ids = new Map<string, number>();
  const faceEdges = faces.map((face, f) =>
    face.map((a, i) => {
      const b = face[(i + 1) % face.length];
      const key = pairKey(a, b);
      let e = ids.get(key);
      if (e === undefined) {
        e = edges.length;
        ids.set(key, e);
        edges.push([a, b]);
        edgeFaces.push([]);
        vertEdges[a].push(e);
        vertEdges[b].push(e);
      }
      edgeFaces[e].push(f);
      return e;
    }),
  );

  // two faces belong to the same UV island when they agree on the UVs of the edge they share
  const uvAt = (f: number, v: number): [number, number] => {
    const i = faces[f].indexOf(v);
    return [uvs[f][i * 2], uvs[f][i * 2 + 1]];
  };
  const same = (p: [number, number], q: [number, number]) => Math.abs(p[0] - q[0]) < 2e-4 && Math.abs(p[1] - q[1]) < 2e-4;
  const joined = edges.map(([a, b], e) => {
    if (!hasUv || edgeFaces[e].length !== 2) return false;
    const [f, g] = edgeFaces[e];
    return same(uvAt(f, a), uvAt(g, a)) && same(uvAt(f, b), uvAt(g, b));
  });
  const island = new Int32Array(faces.length).fill(-1);
  let islandCount = 0;
  for (let start = 0; hasUv && start < faces.length; start++) {
    if (island[start] >= 0) continue;
    island[start] = islandCount;
    const stack = [start];
    while (stack.length) {
      const f = stack.pop()!;
      for (const e of faceEdges[f]) {
        if (!joined[e]) continue;
        for (const g of edgeFaces[e]) {
          if (island[g] < 0) {
            island[g] = islandCount;
            stack.push(g);
          }
        }
      }
    }
    islandCount++;
  }

  const seamEdges = new Set<number>();
  if (seamsFromUvs) {
    edges.forEach((_, e) => hasUv && edgeFaces[e].length === 2 && !joined[e] && seamEdges.add(e));
  } else {
    for (const [a, b] of data.seams) {
      const e = ids.get(pairKey(a, b));
      if (e !== undefined) seamEdges.add(e);
    }
  }

  const stretch = new Float32Array(faces.length);
  let coverage = 0;
  if (hasUv) {
    const area3d = new Float64Array(faces.length);
    const areaUv = new Float64Array(faces.length);
    const u = new THREE.Vector3();
    const w = new THREE.Vector3();
    faces.forEach((face, f) => {
      const p0 = verts[face[0]];
      for (let i = 1; i + 1 < face.length; i++) {
        const p1 = verts[face[i]];
        const p2 = verts[face[i + 1]];
        u.set(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
        w.set(p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]);
        area3d[f] += u.cross(w).length() / 2;
        const t = uvs[f];
        areaUv[f] += Math.abs((t[i * 2] - t[0]) * (t[i * 2 + 3] - t[1]) - (t[i * 2 + 2] - t[0]) * (t[i * 2 + 1] - t[1])) / 2;
      }
    });
    const total3d = area3d.reduce((s, x) => s + x, 0);
    coverage = areaUv.reduce((s, x) => s + x, 0);
    const mean = coverage / (total3d || 1);
    faces.forEach((_, f) => {
      stretch[f] = area3d[f] > 1e-12 && mean > 0 ? Math.log2(Math.max(areaUv[f] / area3d[f] / mean, 1e-4)) : 0;
    });
  }

  return { ...data, edges, edgeFaces, faceEdges, vertEdges, seamEdges, island, islandCount, stretch, coverage };
}

export function seamPairs(t: Topology, seams: Set<number>): [number, number][] {
  return [...seams].map((e) => t.edges[e]);
}

/** The edge loop through `start`, like Alt-click in Blender: carries straight on through vertices where four edges meet. */
export function edgeLoop(t: Topology, start: number): number[] {
  const loop = new Set([start]);
  for (const end of t.edges[start]) {
    let edge = start;
    let vert = end;
    for (;;) {
      if (t.vertEdges[vert].length !== 4) break;
      const faces = t.edgeFaces[edge];
      const next = t.vertEdges[vert].find((e) => e !== edge && !t.edgeFaces[e].some((f) => faces.includes(f)));
      if (next === undefined || loop.has(next)) break;
      loop.add(next);
      edge = next;
      vert = t.edges[next][0] === vert ? t.edges[next][1] : t.edges[next][0];
    }
  }
  return [...loop];
}

/** Shortest chain of edges joining two edges (Ctrl-click in Blender). Includes both ends. */
export function edgePath(t: Topology, from: number, to: number): number[] {
  if (from === to) return [to];
  const dist = new Map<number, number>();
  const via = new Map<number, number>();
  const heap: [number, number][] = [];
  const push = (d: number, v: number) => {
    heap.push([d, v]);
    for (let i = heap.length - 1; i > 0; ) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ; ) {
        let c = 2 * i + 1;
        if (c >= heap.length) break;
        if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++;
        if (heap[i][0] <= heap[c][0]) break;
        [heap[i], heap[c]] = [heap[c], heap[i]];
        i = c;
      }
    }
    return top;
  };
  for (const v of t.edges[from]) {
    dist.set(v, 0);
    push(0, v);
  }
  const goals = new Set(t.edges[to]);
  while (heap.length) {
    const [d, v] = pop();
    if (d > dist.get(v)!) continue;
    if (goals.has(v)) {
      const path = [from, to];
      let cur = v;
      while (via.has(cur)) {
        const e = via.get(cur)!;
        path.push(e);
        cur = t.edges[e][0] === cur ? t.edges[e][1] : t.edges[e][0];
      }
      return path;
    }
    for (const e of t.vertEdges[v]) {
      const o = t.edges[e][0] === v ? t.edges[e][1] : t.edges[e][0];
      const a = t.verts[v];
      const b = t.verts[o];
      const next = d + Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      if (next < (dist.get(o) ?? Infinity)) {
        dist.set(o, next);
        via.set(o, e);
        push(next, o);
      }
    }
  }
  return [to];
}

/** UVs of a model that was not optimised here (painted textures, for example), read from its GLB. View only. */
export async function topologyFromGlb(url: string): Promise<{ topology: Topology; texture: CanvasImageSource | null }> {
  const gltf = await new GLTFLoader().loadAsync(url);
  gltf.scene.updateMatrixWorld(true);
  const verts: number[][] = [];
  const faces: number[][] = [];
  const uvs: number[][] = [];
  const welded = new Map<string, number>();
  let texture: CanvasImageSource | null = null;
  let withoutUv = false;
  const p = new THREE.Vector3();
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const position = mesh.geometry.attributes.position;
    const uv = mesh.geometry.attributes.uv;
    if (!uv) withoutUv = true;
    const map = (mesh.material as THREE.MeshStandardMaterial).map;
    if (!texture && map?.image) texture = map.image as CanvasImageSource;
    const remap = new Int32Array(position.count);
    for (let i = 0; i < position.count; i++) {
      p.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
      const key = `${p.x.toFixed(5)},${p.y.toFixed(5)},${p.z.toFixed(5)}`;
      let v = welded.get(key);
      if (v === undefined) {
        v = verts.length;
        welded.set(key, v);
        verts.push([p.x, p.y, p.z]);
      }
      remap[i] = v;
    }
    const index = mesh.geometry.index;
    const count = index ? index.count : position.count;
    for (let i = 0; i + 2 < count; i += 3) {
      const corners = [0, 1, 2].map((k) => (index ? index.getX(i + k) : i + k));
      const face = corners.map((c) => remap[c]);
      if (face[0] === face[1] || face[1] === face[2] || face[0] === face[2]) continue;
      faces.push(face);
      if (uv) uvs.push(corners.flatMap((c) => [uv.getX(c), 1 - uv.getY(c)])); // glTF counts v from the top
    }
  });
  const data = { verts, faces, uvs: withoutUv ? [] : uvs, seams: [] };
  return { topology: buildTopology(data, true), texture };
}

/* ---------------------------------------------------------------- selection operations, as in Blender's edit mode */

/** The edge ring through `start` (Ctrl-Alt-click): the "rungs" across a strip of quads. */
export function edgeRing(t: Topology, start: number): number[] {
  const ring = new Set([start]);
  for (const first of t.edgeFaces[start]) {
    let edge = start;
    let face = first;
    for (;;) {
      if (t.faces[face].length !== 4) break;
      const next = t.faceEdges[face][(t.faceEdges[face].indexOf(edge) + 2) % 4];
      if (ring.has(next)) break;
      ring.add(next);
      edge = next;
      const other = t.edgeFaces[next].find((f) => f !== face);
      if (other === undefined) break;
      face = other;
    }
  }
  return [...ring];
}

/** Every edge of the region around `face` that can be reached without crossing a seam (L, "select linked"). */
export function linkedEdges(t: Topology, face: number, seams: Set<number>): number[] {
  const seen = new Set([face]);
  const edges = new Set<number>();
  const stack = [face];
  while (stack.length) {
    for (const e of t.faceEdges[stack.pop()!]) {
      edges.add(e);
      if (seams.has(e)) continue;
      for (const g of t.edgeFaces[e]) {
        if (!seen.has(g)) {
          seen.add(g);
          stack.push(g);
        }
      }
    }
  }
  return [...edges];
}

/** Ctrl + : add every edge touching the selection. */
export function growSelection(t: Topology, selected: Set<number>): Set<number> {
  const next = new Set(selected);
  for (const e of selected) for (const v of t.edges[e]) for (const n of t.vertEdges[v]) next.add(n);
  return next;
}

/** Ctrl - : drop the edges on the border of the selection. */
export function shrinkSelection(t: Topology, selected: Set<number>): Set<number> {
  const full = (v: number) => t.vertEdges[v].every((e) => selected.has(e));
  return new Set([...selected].filter((e) => t.edges[e].every(full)));
}

export function faceNormals(t: Topology): THREE.Vector3[] {
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  return t.faces.map((f) => {
    const n = new THREE.Vector3();
    a.fromArray(t.verts[f[0]]);
    for (let k = 1; k + 1 < f.length; k++) {
      b.fromArray(t.verts[f[k]]).sub(a);
      c.fromArray(t.verts[f[k + 1]]).sub(a);
      n.add(b.cross(c));
    }
    return n.normalize();
  });
}

/** Edges whose two faces meet at more than `degrees`: the usual places for seams on hard-surface parts. */
export function sharpEdges(t: Topology, degrees: number): number[] {
  const normals = faceNormals(t);
  const limit = Math.cos((degrees * Math.PI) / 180);
  return t.edges.flatMap((_, e) => {
    const f = t.edgeFaces[e];
    return f.length === 2 && normals[f[0]].dot(normals[f[1]]) < limit ? [e] : [];
  });
}
