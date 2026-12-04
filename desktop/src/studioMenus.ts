import type { SourceCleanup } from "./api";
import type { Command, MenuDef } from "./commands";
import type { ShadingMode } from "./components/ShadingPie";
import type { GizmoMode, Viewpoint } from "./components/Viewer";
import type { UvWorkspace } from "./useUvWorkspace";

export type Workspace = "concept" | "model" | "uv";
export const WORKSPACES: { id: Workspace; label: string }[] = [
  { id: "concept", label: "Concept" },
  { id: "model", label: "Model" },
  { id: "uv", label: "UV Edit" },
];

export type OptLevel = "light" | "standard" | "detailed";

/** [smoothing passes, label] and [subdivision levels, label] of the source cleanup. */
export const SMOOTHING: [number, string][] = [
  [0, "Off"],
  [5, "Light"],
  [15, "Medium"],
  [40, "Strong"],
];
export const SUBDIVIDE: [number, string][] = [
  [0, "Off"],
  [1, "×1"],
  [2, "×2"],
];

export interface StudioContext {
  tab: Workspace;
  hasModel: boolean;
  goTo: (tab: Workspace) => void;

  // file
  newProject: () => void;
  openImage: () => void;
  imageBusy: boolean;
  saveGlb: () => void;
  saveFbx: () => void;
  savePackage: () => void;
  optimized: boolean;

  // image (Concept workspace)
  generate: () => void;
  canGenerate: boolean;
  canReroll: boolean;
  editImage: () => void;
  makeMesh: () => void;
  hasImage: boolean;

  // edit
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  search: () => void;
  shortcuts: () => void;
  models: () => void;
  cycleTheme: () => void;

  // view
  shading: ShadingMode;
  setShading: (mode: ShadingMode) => void;
  toggleWireframe: () => void;
  viewpoint: (view: Viewpoint) => void;
  frameAll: () => void;
  frameSelected: () => void;
  sidebar: boolean;
  toggleSidebar: () => void;

  // object
  adjusting: boolean;
  gizmo: GizmoMode;
  transform: (mode: GizmoMode) => void;
  endTransform: () => void;
  clearTransform: (mode?: GizmoMode) => void;
  meshBusy: boolean;
  canTexture: boolean;
  addTexture: () => void;
  canCleanup: boolean;
  removeFloor: () => void;
  canOptimize: boolean;
  optimize: (level: OptLevel) => void;
  optimizeLabels: Record<OptLevel, string>;
  cleanup: SourceCleanup;
  setCleanup: (change: Partial<SourceCleanup>) => void;
  remesh: { label: string; disabled: boolean; run: () => void } | null;
  retexture: { label: string; disabled: boolean; run: () => void };

  // uv
  uv: UvWorkspace;
  applyBake: () => void;
  showTexture: boolean;
  showStretch: boolean;
  toggleTexture: () => void;
  toggleStretch: () => void;
  fitUv: () => void;
  openUvMenu: () => void;
  openEdgeMenu: () => void;
}

export function buildStudio(c: StudioContext) {
  const uv = c.uv;
  const editing = uv.editMode;
  const has = editing && uv.selected.size > 0;
  const unwrapping = c.meshBusy || uv.previewBusy;
  const inView = c.tab !== "concept" && c.hasModel;
  const object = c.tab === "model" && c.hasModel;

  const file: MenuDef = {
    label: "File",
    items: [
      { id: "new", label: "New", keys: ["ctrl+alt+n"], run: c.newProject },
      { id: "open", label: "Open Image…", keys: ["ctrl+o"], run: c.openImage, disabled: c.imageBusy },
      "-",
      {
        label: "Export",
        items: [
          { id: "glb", label: "GLB (triangles)…", keys: ["ctrl+s"], run: c.saveGlb, disabled: !c.hasModel, hint: "What you see, as a GLB file. GLB stores triangles only." },
          { id: "fbx", label: "Quads (FBX)", keys: ["ctrl+shift+e"], run: c.saveFbx, disabled: !c.optimized, hint: "Needs an optimized version. For Blender, Maya or Substance." },
          { id: "zip", label: "Asset Package (.zip)", keys: ["ctrl+shift+s"], run: c.savePackage, disabled: !c.optimized, hint: "GLB, FBX, OBJ and PNG maps. Needs an optimized version." },
        ],
      },
    ],
  };

  const edit: MenuDef = {
    label: "Edit",
    items: [
      { id: "undo", label: editing ? "Undo" : "Previous Version", keys: ["ctrl+z"], run: c.undo, disabled: !c.canUndo },
      { id: "redo", label: editing ? "Redo" : "Next Version", keys: ["ctrl+shift+z", "ctrl+y"], run: c.redo, disabled: !c.canRedo },
      "-",
      { id: "search", label: "Search Commands…", keys: ["f3"], run: c.search },
      "-",
      { id: "models", label: "AI Models…", keys: ["ctrl+comma"], run: c.models },
      { id: "theme", label: "Cycle Theme", run: c.cycleTheme },
    ],
  };

  const windowMenu: MenuDef = {
    label: "Window",
    items: [
      ...WORKSPACES.map(
        (w): Command => ({ id: `go-${w.id}`, label: `${w.label} Workspace`, checked: c.tab === w.id, disabled: w.id !== "concept" && !c.hasModel, run: () => c.goTo(w.id) }),
      ),
      "-",
      { id: "toggle-edit", label: "Toggle Object / Edit Mode", keys: c.tab === "concept" ? [] : ["tab"], disabled: !c.hasModel, run: () => c.goTo(c.tab === "uv" ? "model" : "uv") },
      { id: "next-tab", label: "Next Workspace", keys: ["ctrl+pagedown"], run: () => cycle(c, 1) },
      { id: "prev-tab", label: "Previous Workspace", keys: ["ctrl+pageup"], run: () => cycle(c, -1) },
    ],
  };

  const help: MenuDef = {
    label: "Help",
    items: [{ id: "shortcuts", label: "Keyboard Shortcuts", keys: ["f1"], run: c.shortcuts }],
  };

  const shade = (mode: ShadingMode, label: string): Command => ({ id: `shade-${mode}`, label, checked: c.shading === mode, disabled: !inView, run: () => c.setShading(mode) });
  const look = (view: Viewpoint, label: string, keys: string[]): Command => ({ id: `view-${view}`, label, keys, disabled: !inView, run: () => c.viewpoint(view) });

  const view: MenuDef = {
    label: "View",
    items: [
      {
        label: "Shading",
        items: [
          shade("wireframe", "Wireframe"),
          shade("solid", "Solid"),
          shade("material", "Material Preview"),
          shade("normal", "Normals"),
          "-",
          { id: "wire-toggle", label: "Toggle Wireframe", keys: ["shift+z"], disabled: !inView, run: c.toggleWireframe },
        ],
      },
      {
        label: "Viewpoint",
        items: [
          look("front", "Front", ["numpad1", "1"]),
          look("right", "Right", ["numpad3", "3"]),
          look("top", "Top", ["numpad7", "7"]),
          "-",
          look("back", "Back", ["ctrl+numpad1", "ctrl+1"]),
          look("left", "Left", ["ctrl+numpad3", "ctrl+3"]),
          look("bottom", "Bottom", ["ctrl+numpad7", "ctrl+7"]),
        ],
      },
      { id: "frame-all", label: "Frame All", keys: ["home"], disabled: !inView, run: c.frameAll },
      { id: "frame-selected", label: "Frame Selected", keys: ["numpaddecimal", "."], disabled: !inView, run: c.frameSelected },
      "-",
      { id: "sidebar", label: "Sidebar", keys: ["n"], checked: c.sidebar, disabled: c.tab !== "model", run: c.toggleSidebar },
    ],
  };

  const move = (mode: GizmoMode, label: string, key: string): Command => ({
    id: `transform-${mode}`,
    label,
    keys: [key],
    checked: c.adjusting && c.gizmo === mode,
    disabled: !object,
    run: () => c.transform(mode),
  });

  const objectMenu: MenuDef = {
    label: "Object",
    items: [
      move("translate", "Move", "g"),
      move("rotate", "Rotate", "r"),
      move("scale", "Scale", "s"),
      {
        label: "Clear",
        items: [
          { id: "clear-location", label: "Location", keys: ["alt+g"], disabled: !object, run: () => c.clearTransform("translate") },
          { id: "clear-rotation", label: "Rotation", keys: ["alt+r"], disabled: !object, run: () => c.clearTransform("rotate") },
          { id: "clear-scale", label: "Scale", keys: ["alt+s"], disabled: !object, run: () => c.clearTransform("scale") },
          { id: "clear-all", label: "All Transforms", disabled: !object, run: () => c.clearTransform() },
        ],
      },
      ...(c.adjusting ? [{ id: "transform-done", label: "Done Transforming", keys: ["escape", "enter"], run: c.endTransform } as Command] : []),
      "-",
      { id: "texture", label: "Add Texture (~7 min)", disabled: !c.canTexture, run: c.addTexture, hint: "Paint PBR textures from your image. Keep the app open." },
      {
        label: "Optimize",
        disabled: !c.canOptimize,
        items: (Object.keys(c.optimizeLabels) as OptLevel[]).map((k): Command => ({ id: `optimize-${k}`, label: c.optimizeLabels[k], disabled: !c.canOptimize, run: () => c.optimize(k) })),
      },
      {
        label: "Source Cleanup",
        disabled: !c.canOptimize,
        items: [
          {
            id: "shade-smooth-source",
            label: "Shade Smooth",
            checked: c.cleanup.shadeSmooth,
            disabled: !c.canOptimize,
            run: () => c.setCleanup({ shadeSmooth: !c.cleanup.shadeSmooth }),
            hint: "Keeps the facets of the generated mesh out of the normal map.",
          },
          "-",
          ...SMOOTHING.map(([passes, label]): Command => ({ id: `smoothing-${passes}`, label: `Surface Smoothing: ${label}`, checked: c.cleanup.smoothing === passes, disabled: !c.canOptimize, run: () => c.setCleanup({ smoothing: passes }) })),
          "-",
          ...SUBDIVIDE.map(([levels, label]): Command => ({ id: `subdivide-${levels}`, label: `Pre-subdivide: ${label}`, checked: c.cleanup.subdivide === levels, disabled: !c.canOptimize, run: () => c.setCleanup({ subdivide: levels }) })),
        ],
      },
      { id: "floor", label: "Remove Floor", disabled: !c.canCleanup, run: c.removeFloor, hint: "Cut off a ground slab the model grew under the object." },
      ...(c.remesh ? [{ id: "remesh", label: c.remesh.label, disabled: c.remesh.disabled, run: c.remesh.run } as Command] : []),
      { id: "retexture", label: c.retexture.label, disabled: c.retexture.disabled, run: c.retexture.run },
    ],
  };

  // selection and seams
  const cmd = (id: string, label: string, run: () => void, extra: Partial<Command> = {}): Command => ({ id, label, run, disabled: !editing, ...extra });
  const all = cmd("select-all", "All", uv.selectAll, { keys: ["a"] });
  const none = cmd("select-none", "None", uv.selectNone, { keys: ["alt+a"] });
  const loop = cmd("select-loop", "Edge Loop", uv.selectLoop, { gesture: "Alt Click", disabled: !has || uv.active === null });
  const ring = cmd("select-ring", "Edge Ring", uv.selectRing, { gesture: "Ctrl Alt Click", disabled: !has || uv.active === null });
  const linked = cmd("select-linked", "Linked (up to seams)", () => uv.selectLinked(false), { keys: ["l"] });
  const mark = cmd("mark-seam", "Mark Seam", () => uv.markSeam(true), { keys: ["m"], disabled: !has });
  const unmark = cmd("clear-seam", "Clear Seam", () => uv.markSeam(false), { keys: ["alt+m"], disabled: !has });
  const unwrap = cmd("unwrap", "Unwrap (preview)", uv.runPreview, { disabled: !editing || unwrapping });
  const apply = cmd("apply", "Apply & Bake", c.applyBake, { keys: ["ctrl+enter"], disabled: !editing || unwrapping || !uv.dirty, hint: "Unwrap along these seams and bake all maps again, as a new version." });
  const live = cmd("live", "Live Unwrap", uv.toggleLiveUnwrap, { checked: uv.liveUnwrap });

  const select: MenuDef = {
    label: "Select",
    items: [
      all,
      none,
      cmd("select-invert", "Invert", uv.invert, { keys: ["ctrl+i"] }),
      cmd("select-box", "Box Select", () => uv.setBoxSelecting(true), { keys: ["b"] }),
      ...(uv.boxSelecting ? [{ id: "box-cancel", label: "Cancel Box Select", keys: ["escape"], run: () => uv.setBoxSelecting(false) } as Command] : []),
      "-",
      loop,
      ring,
      linked,
      cmd("deselect-linked", "Deselect Linked", () => uv.selectLinked(true), { keys: ["shift+l"] }),
      cmd("select-more", "More", uv.grow, { keys: ["ctrl+plus"], disabled: !has }),
      cmd("select-less", "Less", uv.shrink, { keys: ["ctrl+minus"], disabled: !has }),
      "-",
      cmd("select-seams", "All Seams", uv.selectSeams),
      cmd("select-sharp", "Sharp Edges", () => uv.selectSharp()),
    ],
  };

  const edge: MenuDef = {
    label: "Edge",
    items: [
      mark,
      unmark,
      "-",
      cmd("clear-all-seams", "Clear All Seams", uv.clearSeams, { disabled: !editing || !uv.seams.size }),
      cmd("reset-seams", "Reset to This Version's Seams", uv.resetSeams, { disabled: !editing || (!uv.dirty && !uv.previewing) }),
      "-",
      cmd("edge-menu", "Edge Menu…", c.openEdgeMenu, { keys: ["ctrl+e"] }),
    ],
  };

  const uvView: MenuDef = {
    label: "View",
    items: [
      { id: "uv-texture", label: "Texture", checked: c.showTexture, disabled: !uv.texture, run: c.toggleTexture },
      { id: "uv-stretch", label: "Stretch", checked: c.showStretch, run: c.toggleStretch, hint: "Green is even. Blue gets fewer texture pixels than average, red more." },
      { id: "uv-fit", label: "Fit Layout", gesture: "Home", run: c.fitUv },
    ],
  };

  const uvMap: MenuDef = {
    label: "UV",
    items: [unwrap, live, "-", apply, "-", cmd("uv-menu", "UV Mapping Menu…", c.openUvMenu, { keys: ["u"] })],
  };

  const popups = {
    uvMapping: [
      { ...unwrap, accel: "u" },
      { ...mark, accel: "m" },
      { ...unmark, accel: "c" },
      "-" as const,
      { ...live, accel: "l" },
      { ...apply, accel: "a" },
    ],
    edge: [{ ...mark, accel: "s" }, { ...unmark, accel: "c" }, "-" as const, { ...loop, accel: "l" }, { ...ring, accel: "r" }],
    context: [
      { ...mark, accel: "s" },
      { ...unmark, accel: "c" },
      "-" as const,
      { ...loop, accel: "l" },
      { ...ring, accel: "r" },
      { ...linked, accel: "k" },
      { ...all, accel: "a" },
      { ...none, accel: "n" },
      "-" as const,
      { ...unwrap, accel: "u" },
    ],
  };

  const image: MenuDef = {
    label: "Image",
    items: [
      { id: "generate", label: "Generate Concept", gesture: "Enter", run: c.generate, disabled: !c.canGenerate },
      { id: "reroll", label: "Reroll", run: c.generate, disabled: !c.canReroll },
      { id: "edit-image", label: "Edit Image…", run: c.editImage, disabled: !c.hasImage },
      "-",
      { id: "make-3d", label: "Make 3D", keys: ["ctrl+enter"], run: c.makeMesh, disabled: !c.hasImage },
    ],
  };

  const global = c.tab === "concept" ? [file, edit, image, windowMenu, help] : [file, edit, windowMenu, help];
  /** the header menus of the 3D viewport in this workspace */
  const viewport = c.tab === "uv" ? [view, select, edge] : [view, objectMenu];
  const uvEditor = [uvView, uvMap];
  /** everything whose hotkeys and search results apply right now */
  const active = c.tab === "concept" ? global : c.tab === "uv" ? [...global, ...viewport, uvMap, uvView] : [...global, ...viewport];

  return {
    global,
    viewport,
    uvEditor,
    active,
    popups,
    sheet: [
      { title: "Application", menus: [file, edit, windowMenu, help] },
      { title: "Concept", menus: [image] },
      { title: "3D View", menus: [view] },
      { title: "Object Mode", menus: [objectMenu] },
      { title: "Edit Mode", menus: [select, edge, uvMap] },
    ],
  };
}

function cycle(c: StudioContext, step: number) {
  if (!c.hasModel) return;
  const i = WORKSPACES.findIndex((w) => w.id === c.tab);
  c.goTo(WORKSPACES[(i + step + WORKSPACES.length) % WORKSPACES.length].id);
}
