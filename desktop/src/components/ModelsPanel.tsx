import { useCallback, useEffect, useState } from "react";
import { getModels } from "../api";
import { ModelList } from "./ModelList";

const DEFAULTS = { steps: 28, guidance: 6 };

/** Which model files are on this PC, and which text-to-image model makes the concepts. */
export function ModelsPanel({ onClose }: { onClose: () => void }) {
  const [info, setInfo] = useState<ModelStatus | null>(null);
  const [own, setOwn] = useState(false);
  const [source, setSource] = useState("");
  const [steps, setSteps] = useState(DEFAULTS.steps);
  const [guidance, setGuidance] = useState(DEFAULTS.guidance);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const bridge = window.labs?.models;

  const load = useCallback(async () => {
    try {
      const data = await getModels();
      setInfo(data);
      if (data.image_model) {
        setOwn(true);
        setSource(data.image_model.source);
        setSteps(data.image_model.steps);
        setGuidance(data.image_model.guidance);
      }
    } catch {
      setNote({ ok: false, text: "The local server is not answering yet. Try again in a moment." });
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function browse(kind: "file" | "folder") {
    const picked = await bridge?.pickImage(kind);
    if (picked) {
      setSource(picked);
      setNote(null);
    }
  }

  async function save() {
    if (!bridge) return;
    setBusy(true);
    setNote(null);
    const res = await bridge.setImage({ source: own ? source : "", steps, guidance });
    setBusy(false);
    setNote(
      res.ok
        ? { ok: true, text: own ? "Saved. The next concept uses your model." : "Saved. Concepts use SDXL Turbo." }
        : { ok: false, text: res.error ?? "Could not save." },
    );
  }

  return (
    <div className="models-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <section className="models-panel" role="dialog" aria-label="Models">
        <header>
          <h2>Models</h2>
          <button onClick={onClose}>Close</button>
        </header>

        <h3>Text to image</h3>
        <p>Makes the concept picture from your prompt, and applies art direction.</p>
        <label className="model-choice">
          <input type="radio" checked={!own} onChange={() => setOwn(false)} disabled={!bridge} />
          <span>SDXL Turbo (default, very fast)</span>
        </label>
        <label className="model-choice">
          <input type="radio" checked={own} onChange={() => setOwn(true)} disabled={!bridge} />
          <span>My own Stable Diffusion or SDXL model</span>
        </label>
        {own && (
          <div className="model-own">
            <input
              value={source}
              onChange={(e) => setSource(e.target.value)}
              placeholder="C:\ComfyUI\models\checkpoints\model.safetensors, a diffusers folder, or owner/name"
              spellCheck={false}
            />
            <div className="model-row">
              <button onClick={() => browse("file")}>Checkpoint file…</button>
              <button onClick={() => browse("folder")}>Model folder…</button>
            </div>
            <div className="model-row">
              <label>
                Steps
                <input type="number" min={1} max={100} value={steps} onChange={(e) => setSteps(Number(e.target.value))} />
              </label>
              <label>
                Guidance
                <input type="number" min={0} max={20} step={0.5} value={guidance} onChange={(e) => setGuidance(Number(e.target.value))} />
              </label>
              <span>Normal models: 25 to 30 steps, guidance 5 to 7. Turbo or Lightning: 4 steps, guidance 0 to 1.</span>
            </div>
            <p>
              Only .safetensors weights are loaded. An owner/name is downloaded from Hugging Face on first use, and a checkpoint file may fetch a few
              small settings files then. Your model&apos;s license applies to what you make with it.
            </p>
          </div>
        )}
        {bridge ? (
          <button className="primary" onClick={save} disabled={busy || (own && !source.trim())}>
            {busy ? "Checking…" : "Save"}
          </button>
        ) : (
          <p>Choosing a model needs the desktop app.</p>
        )}
        {note && <p className={note.ok ? "model-ok" : "model-error"}>{note.text}</p>}

        <h3>Shape and texture</h3>
        <p>Hunyuan3D-2.1. Other 3D models cannot be swapped in yet.</p>
        {info && (
          <>
            <ModelList models={info.models} />
            <p className="model-dir">Models folder: {info.models_dir}</p>
          </>
        )}
      </section>
    </div>
  );
}
