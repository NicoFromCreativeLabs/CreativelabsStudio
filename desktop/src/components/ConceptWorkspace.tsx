import type { RemeshOption } from "../api";

interface Props {
  prompt: string;
  setPrompt: (v: string) => void;
  negativePrompt: string;
  setNegativePrompt: (v: string) => void;
  artDirection: string;
  setArtDirection: (v: string) => void;
  strength: number;
  setStrength: (v: number) => void;
  /** null when the 3D backend has no remeshing */
  remesh: { option: RemeshOption; set: (v: RemeshOption) => void; vertexCount: number; setVertexCount: (v: number) => void } | null;
  imageSrc: string | null;
  generated: boolean;
  hasMesh: boolean;
  imageBusy: boolean;
  meshBusy: boolean;
  onGenerate: () => void;
  onOpenImage: () => void;
  onApplyDirection: () => void;
  onEditImage: () => void;
  onMake3d: () => void;
}

/** The first workspace: describe or open an image, adjust it, send it to 3D. */
export function ConceptWorkspace(p: Props) {
  const locked = p.imageBusy || p.meshBusy;
  const enter = (run: () => void) => (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      run();
    }
  };
  const generate = () => !p.imageBusy && p.prompt.trim() && p.onGenerate();

  return (
    <div className="concept">
      <aside className="concept-form">
        <section>
          <h3>Prompt</h3>
          <textarea
            className="field"
            rows={3}
            value={p.prompt}
            onChange={(e) => p.setPrompt(e.target.value)}
            onKeyDown={enter(generate)}
            placeholder="Describe what to generate…"
            disabled={p.imageBusy}
          />
          <input
            className="field"
            value={p.negativePrompt}
            onChange={(e) => p.setNegativePrompt(e.target.value)}
            onKeyDown={enter(generate)}
            placeholder="Avoid… (optional)"
            disabled={p.imageBusy}
          />
          <button className="action primary generate-btn" onClick={generate} disabled={p.imageBusy || !p.prompt.trim()}>
            <span>{p.imageBusy ? "Generating…" : "Generate concept"}</span>
            <kbd>Enter</kbd>
          </button>
          <button className="action" onClick={p.onOpenImage} disabled={p.imageBusy}>
            <span>Open image…</span>
            <kbd>Ctrl O</kbd>
          </button>
        </section>

        {p.imageSrc && (
          <section>
            <h3>Art direction</h3>
            <input
              className="field"
              value={p.artDirection}
              onChange={(e) => p.setArtDirection(e.target.value)}
              onKeyDown={enter(() => !locked && p.onApplyDirection())}
              placeholder="e.g. more weathered, add scratches"
              disabled={p.imageBusy}
            />
            <label className="slider">
              <span>Change amount</span>
              <input type="range" min={0.1} max={0.9} step={0.05} value={p.strength} onChange={(e) => p.setStrength(Number(e.target.value))} disabled={p.imageBusy} />
              <b>{p.strength.toFixed(2)}</b>
            </label>
            <button className="action" onClick={p.onApplyDirection} disabled={locked || !p.artDirection.trim()}>
              <span>Apply direction</span>
              <kbd>Enter</kbd>
            </button>
          </section>
        )}

        {p.imageSrc && p.remesh && (
          <section>
            <h3>Remesh</h3>
            <div className="segmented">
              {(["none", "triangle", "quad"] as const).map((option) => (
                <button key={option} className={p.remesh!.option === option ? "on" : ""} onClick={() => p.remesh!.set(option)} disabled={locked}>
                  {option}
                </button>
              ))}
            </div>
            {p.remesh.option !== "none" && (
              <label className="slider">
                <span>Target vertices (-1 = auto)</span>
                <input className="field short" type="number" value={p.remesh.vertexCount} onChange={(e) => p.remesh!.setVertexCount(Number(e.target.value))} disabled={locked} />
              </label>
            )}
          </section>
        )}
      </aside>

      <div className="concept-view">
        {p.imageSrc ? (
          <>
            <div className="concept-image">
              <img src={p.imageSrc} alt="Concept" />
            </div>
            <div className="concept-bar">
              <button className="action primary" onClick={p.onMake3d} disabled={locked}>
                <span>{p.hasMesh ? "Make 3D again" : "Make 3D"}</span>
                <kbd>Ctrl Enter</kbd>
              </button>
              <button className="action" onClick={p.onEditImage} disabled={locked} title="Mask, restore and adjust curves on this image before making 3D">
                <span>Edit image…</span>
              </button>
              {p.generated && (
                <button className="action" onClick={p.onGenerate} disabled={locked}>
                  <span>Reroll</span>
                </button>
              )}
            </div>
          </>
        ) : p.imageBusy ? (
          <div className="concept-image">
            <div className="skeleton concept-skeleton" aria-hidden="true" />
          </div>
        ) : (
          <div className="concept-empty">
            <h2>Start with an image</h2>
            <p>
              Describe an object and press <kbd>Enter</kbd>, or press <kbd>Ctrl O</kbd> to open a photo.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
