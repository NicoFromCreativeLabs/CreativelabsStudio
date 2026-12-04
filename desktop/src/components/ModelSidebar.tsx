import type { AngleView, SourceCleanup } from "../api";
import { shortcutOf, type Command } from "../commands";
import { SMOOTHING, SUBDIVIDE, type OptLevel } from "../studioMenus";

export type Angles = Partial<Record<AngleView, { jobId: string; url: string | null; busy: boolean }>>;

interface Props {
  textured: boolean;
  optimized: boolean;
  busy: boolean;
  /** reference photos for texturing; null when this version cannot be textured */
  photos: { angles: Angles; add: (view: AngleView, file: File) => void; remove: (view: AngleView) => void } | null;
  texture: Command | null;
  optimize: {
    level: OptLevel;
    setLevel: (v: OptLevel) => void;
    labels: Record<OptLevel, string>;
    cleanup: SourceCleanup;
    setCleanup: (change: Partial<SourceCleanup>) => void;
    run: () => void;
  } | null;
  editUvs: Command;
  exports: Command[];
}

function Choice({ label, options, value, onChange, disabled }: { label: string; options: [number, string][]; value: number; onChange: (v: number) => void; disabled: boolean }) {
  return (
    <div className="choice" role="group" aria-label={label}>
      <span>{label}</span>
      <div className="segmented">
        {options.map(([v, text]) => (
          <button key={v} className={value === v ? "on" : ""} aria-pressed={value === v} onClick={() => onChange(v)} disabled={disabled}>
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

function Action({ command, primary, label }: { command: Command; primary?: boolean; label?: string }) {
  return (
    <button className={`action ${primary ? "primary" : ""}`} onClick={command.run} disabled={command.disabled} title={command.hint}>
      <span>{label ?? command.label}</span>
      <kbd>{shortcutOf(command)}</kbd>
    </button>
  );
}

/** The sidebar of the Model workspace (N): the next steps for the version on screen, in order. */
export function ModelSidebar(p: Props) {
  return (
    <aside className="sidebar" aria-label="Model sidebar">
      {p.texture && (
        <section>
          <h3>Texture</h3>
          <Action command={p.texture} primary />
          {p.photos && (
            <>
              <p className="side-note">Optional: other photos of the same product. Each is matched to the side it shows.</p>
              <div className="angle-slots">
                {(["back", "left", "right", "top", "bottom"] as AngleView[]).map((view, slot) => {
                  const a = p.photos!.angles[view];
                  return (
                    <label key={view} className={`angle-slot ${a?.url ? "filled" : ""} ${a?.busy ? "busy" : ""}`} title="Add another photo of the product (any angle)">
                      {a?.url ? <img src={a.url} alt={view} /> : <span className="angle-plus">{a?.busy ? "" : "+"}</span>}
                      <em>Photo {slot + 1}</em>
                      <input
                        type="file"
                        accept="image/*"
                        hidden
                        disabled={a?.busy || p.busy}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) p.photos!.add(view, f);
                          e.target.value = "";
                        }}
                      />
                      {a?.url && (
                        <button
                          className="angle-x"
                          onClick={(e) => {
                            e.preventDefault();
                            p.photos!.remove(view);
                          }}
                          aria-label={`Remove photo ${slot + 1}`}
                        >
                          ×
                        </button>
                      )}
                    </label>
                  );
                })}
              </div>
            </>
          )}
        </section>
      )}

      {p.optimize && (
        <section>
          <h3>Optimize</h3>
          <select className="field" value={p.optimize.level} onChange={(e) => p.optimize!.setLevel(e.target.value as OptLevel)} disabled={p.busy} aria-label="Detail level">
            {(Object.keys(p.optimize.labels) as OptLevel[]).map((k) => (
              <option key={k} value={k}>
                {p.optimize!.labels[k]}
              </option>
            ))}
          </select>
          <h4>Source cleanup</h4>
          <label className="side-check">
            <input type="checkbox" checked={p.optimize.cleanup.shadeSmooth} onChange={(e) => p.optimize!.setCleanup({ shadeSmooth: e.target.checked })} disabled={p.busy} />
            Shade smooth
          </label>
          <Choice label="Smooth surface" options={SMOOTHING} value={p.optimize.cleanup.smoothing} onChange={(smoothing) => p.optimize!.setCleanup({ smoothing })} disabled={p.busy} />
          <Choice label="Pre-subdivide" options={SUBDIVIDE} value={p.optimize.cleanup.subdivide} onChange={(subdivide) => p.optimize!.setCleanup({ subdivide })} disabled={p.busy} />
          <p className="side-note">Keeps facets and bumps of the generated surface out of the normal map. Stronger smoothing also softens fine detail.</p>
          <button className={`action ${p.textured || !p.texture ? "primary" : ""}`} onClick={p.optimize.run} disabled={p.busy}>
            <span>Optimize</span>
          </button>
          <p className="side-note">Clean quads, UVs and baked maps (about 1-2 minutes). This version is kept.</p>
        </section>
      )}

      {p.optimized && (
        <section>
          <h3>Optimize</h3>
          <p className="side-note">This version is optimized. To try another level or source cleanup, pick the version before it above the view.</p>
        </section>
      )}

      <section>
        <h3>UVs</h3>
        <Action command={p.editUvs} primary={p.optimized} label={p.optimized ? "Edit UVs & seams" : "View UVs"} />
      </section>

      <section>
        <h3>Export</h3>
        {p.exports.map((c) => (
          <Action key={c.id} command={c} />
        ))}
        {!p.optimized && <p className="side-note">FBX and the package need an optimized version.</p>}
      </section>
    </aside>
  );
}
