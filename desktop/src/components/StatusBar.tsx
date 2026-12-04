import type { Workspace } from "../studioMenus";
import type { UvWorkspace } from "../useUvWorkspace";

type Hint = [keys: string, what: string];

/** The bar along the bottom: what the mouse and keys do right now, as in Blender. */
export function StatusBar({ tab, uv, adjusting }: { tab: Workspace; uv: UvWorkspace; adjusting: boolean }) {
  const hints: Hint[] =
    tab === "concept"
      ? [["Enter", "Generate"], ["Ctrl O", "Open image"], ["Ctrl Enter", "Make 3D"]]
      : uv.boxSelecting
        ? [["Drag", "Select box"], ["Ctrl Drag", "Deselect box"], ["Esc", "Cancel"]]
        : uv.editMode
          ? [
              ["Click", "Select edge"],
              ["Shift", "Add"],
              ["Alt Click", "Loop"],
              ["Ctrl Click", "Path"],
              ["L", "Linked"],
              ["M", "Mark seam"],
              ["Alt M", "Clear"],
              ["U", "Unwrap"],
              ["Tab", "Object mode"],
            ]
          : adjusting
            ? [["Drag", "Gizmo"], ["G R S", "Move, rotate, scale"], ["Alt G R S", "Clear"], ["Enter", "Done"]]
            : [
                ["Drag", "Orbit"],
                ["Shift Drag", "Pan"],
                ["Wheel", "Zoom"],
                ["Z", "Shading"],
                ...(tab === "model" ? ([["G R S", "Transform"], ["Tab", "Edit mode"], ["N", "Sidebar"]] as Hint[]) : ([["Tab", "Object mode"]] as Hint[])),
              ];
  return (
    <footer className="statusbar">
      <div className="hints">
        {hints.map(([keys, what]) => (
          <span key={what}>
            <kbd>{keys}</kbd>
            {what}
          </span>
        ))}
      </div>
      <div className="status-right">
        {uv.editMode && (
          <span>
            Edges {uv.selected.size.toLocaleString()}/{uv.topology!.edges.length.toLocaleString()} · Seams {uv.seams.size.toLocaleString()}
            {uv.dirty ? " · not baked" : ""}
          </span>
        )}
        <span>
          <kbd>F1</kbd>Shortcuts
        </span>
      </div>
    </footer>
  );
}
