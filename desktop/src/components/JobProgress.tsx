import { useEffect, useRef, useState } from "react";
import { LogoForge } from "./LogoForge";
import { getGpu, type GpuState, type JobStatus } from "../api";

// Perceived-performance UX for long GPU jobs: show WHAT is happening (named phases), HOW LONG it
// usually takes (typical durations + elapsed), never look frozen (continuous motion + a slow-job
// notice), and keep the user company (rotating explanations).

export type JobOp = "image" | "upload" | "shape" | "texture" | "optimize" | "unwrap";

interface Phase {
  label: string;
  test: RegExp;
}

const PHASES: Record<JobOp, Phase[]> = {
  image: [
    { label: "Load model", test: /load/ },
    { label: "Draw concept", test: /generat|apply|direction|seed|edit/ },
    { label: "Cut out subject", test: /background|remov/ },
    { label: "Finish", test: /final|done/ },
  ],
  upload: [
    { label: "Prepare", test: /prepar|preproc|load/ },
    { label: "Cut out subject", test: /background|remov/ },
    { label: "Finish", test: /final|done/ },
  ],
  shape: [
    { label: "Load model", test: /load/ },
    { label: "Sculpt shape", test: /denois/ },
    { label: "Extract surface", test: /extract|clean|plate|final/ },
  ],
  texture: [
    { label: "Prepare mesh", test: /load|simplif|unwrap|guide/ },
    { label: "Paint views", test: /paint/ },
    { label: "Upscale", test: /upscal/ },
    { label: "Bake texture", test: /bak|fill|saving|packag/ },
  ],
  optimize: [
    { label: "Import", test: /start|import/ },
    { label: "Retopology", test: /retopo|remesh|quad/ },
    { label: "UV layout", test: /seam|uv/ },
    { label: "Bake maps", test: /bak/ },
    { label: "Export", test: /export|done/ },
  ],
  unwrap: [
    { label: "Load", test: /start|import|load/ },
    { label: "Unwrap", test: /unwrap/ },
    { label: "Bake maps", test: /bak/ },
    { label: "Export", test: /export|done/ },
  ],
};

export const OP_TITLE: Record<JobOp, string> = {
  image: "Creating your concept image",
  upload: "Preparing your image",
  shape: "Sculpting the 3D shape",
  texture: "Painting textures",
  optimize: "Optimizing for games",
  unwrap: "Unwrapping along your seams",
};

/** Typical duration on a cool GPU, in seconds. */
export const OP_TYPICAL: Record<JobOp, number> = { image: 25, upload: 10, shape: 150, texture: 420, optimize: 100, unwrap: 30 };

const TIPS: Record<JobOp, string[]> = {
  image: [
    "Negative prompts such as “blurry” or “extra legs” steer the result away from what you don’t want.",
    "Not happy? Reroll keeps your prompt and tries a new variation.",
    "A plain background and a clear silhouette give the best 3D results.",
  ],
  upload: ["A side-on product photo with a plain background works best.", "You can erase leftovers and adjust curves in Edit Image before making 3D."],
  shape: [
    "The model sculpts the whole object at once from your image, not slice by slice.",
    "A clean cut-out with no shadow under the object gives a cleaner shape.",
    "Fast pass first, then “Finer shape” if you want more surface detail.",
    "The ground plate some models invent is removed automatically at the end.",
  ],
  texture: [
    "Six views are painted together so colors and logos line up all around the object.",
    "The texture comes with metallic and roughness maps, ready for PBR engines.",
    "This is the longest step. A good moment for a coffee ☕",
    "Sides your photo never showed are filled in by the model, so check the back.",
  ],
  optimize: [
    "Retopology rebuilds the mesh as clean quads, light enough for games (under 15K triangles).",
    "Baking transfers the fine detail of the heavy mesh onto the light one, so it still looks detailed.",
    "You’ll get GLB, FBX, OBJ and PNG maps in one zip. FBX and OBJ keep the quads.",
  ],
  unwrap: ["The maps are baked again from the detailed mesh into your new UV layout.", "Your previous version is kept: switch back from the bar at the top."],
};

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

interface Props {
  op: JobOp;
  status: JobStatus;
  stage: string;
  progress: number;
  startedAt: number;
  queueAhead: number;
  blocker?: string | null;
  onCancel: () => void;
  onSkipQueue: () => void;
}

export function JobProgress({ op, status, stage, progress, startedAt, queueAhead, blocker, onCancel, onSkipQueue }: Props) {
  const [now, setNow] = useState(Date.now());
  const [shown, setShown] = useState(0); // smoothed progress, so the bar always creeps forward
  const [tip, setTip] = useState(0);
  const lastChange = useRef({ key: "", at: Date.now() });
  const phaseRef = useRef(0);
  const [gpu, setGpu] = useState<GpuState | null>(null);

  // real GPU temperature/clock, so warnings and ETAs reflect what the hardware is doing
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      const g = await getGpu();
      if (alive) setGpu(g);
    };
    poll();
    const t = setInterval(poll, 4000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  // optimistic creep: ease toward (reported + a little) without ever passing the next likely boundary
  useEffect(() => {
    setShown((s) => {
      if (progress >= 1) return 1;
      const ceiling = Math.min(progress + 0.04, 0.985);
      const target = Math.max(s, progress);
      return target < ceiling ? target + (ceiling - target) * 0.04 : target;
    });
  }, [now, progress]);

  useEffect(() => {
    const t = setInterval(() => setTip((i) => i + 1), 7000);
    return () => clearInterval(t);
  }, []);

  const key = `${stage}|${Math.round(progress * 100)}`;
  if (lastChange.current.key !== key) lastChange.current = { key, at: Date.now() };

  const phases = PHASES[op];
  const text = stage.toLowerCase();
  let idx = -1;
  phases.forEach((p, i) => {
    if (p.test.test(text)) idx = i;
  });
  if (idx >= 0) phaseRef.current = Math.max(phaseRef.current, idx);
  const current = Math.min(phaseRef.current, phases.length - 1);

  const queued = status === "queued" && queueAhead > 0;
  const elapsed = Math.max(0, (now - startedAt) / 1000);
  const typical = OP_TYPICAL[op];
  // A hot laptop GPU runs at a fraction of its clock: stretch the typical duration by that factor.
  const slowdown = gpu?.throttled ? Math.min(3, 1 / Math.max(gpu.speed, 0.34)) : 1;
  const expected = typical * slowdown;
  // Early progress is a poor predictor (model loading, mesh prep): rely on typical durations there and
  // only trust the measured pace once the job is well underway.
  const measured = progress > 0.3 ? (elapsed / progress) * (1 - progress) : Infinity;
  const remaining = Math.max(5, progress > 0.3 ? 0.7 * measured + 0.3 * expected * (1 - progress) : expected * (1 - progress) - (progress > 0 ? 0 : elapsed));
  const cooling = /cool(ing)? the gpu/i.test(stage);
  const idleFor = (now - lastChange.current.at) / 1000;
  const hot = !!gpu && (gpu.throttled || gpu.temp_c >= 85);
  const slow = !queued && !cooling && status === "running" && (hot || elapsed > typical * 3 || idleFor > 420);
  const tips = TIPS[op];

  return (
    <section className={`job ${queued ? "queued" : ""} ${slow ? "slow" : ""}`} aria-live="polite">
      <div className="job-head">
        <div className="job-orb" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <div className="job-title">
          <strong>{queued ? "Waiting for the GPU" : OP_TITLE[op]}</strong>
          <span className="job-stage">
            {queued ? `${queueAhead} job${queueAhead > 1 ? "s" : ""} ahead${blocker ? ` · ${blocker}` : ""}` : stage || "starting"}
          </span>
        </div>
        <div className="job-time">
          {!queued && (
            <>
              <span className="job-elapsed">{fmt(elapsed)}</span>
              <span className="job-eta">
                {remaining > 20 ? `about ${remaining >= 90 ? `${Math.round(remaining / 60)} min` : `${Math.round(remaining)} s`} left` : "almost there"}
              </span>
            </>
          )}
        </div>
        {queued ? (
          <button className="job-btn" onClick={onSkipQueue} title="Stop the job(s) running ahead so this one starts now. Their progress is lost.">
            Stop other job &amp; start this one
          </button>
        ) : (
          <button className="job-btn" onClick={onCancel} title="Stop this job (takes effect within a few seconds)">
            Cancel
          </button>
        )}
      </div>

      {!queued && (
        <ol className="job-phases">
          {phases.map((p, i) => (
            <li key={p.label} className={i < current ? "done" : i === current ? "active" : ""}>
              <i aria-hidden="true">{i < current ? "✓" : i + 1}</i>
              {p.label}
            </li>
          ))}
        </ol>
      )}

      <div className="job-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(shown * 100)}>
        <div className="job-fill" style={{ width: `${Math.max(2, shown * 100)}%` }} />
      </div>

      <div className="job-foot">
        {cooling ? (
          <p className="job-tip">
            The GPU is hot{gpu ? ` (${gpu.temp_c}°C)` : ""}. Letting it cool first, because a hot laptop GPU runs 2-3x slower. Starting automatically in a moment.
          </p>
        ) : slow ? (
          <p className="job-warn">
            {gpu && hot
              ? `Your GPU is at ${gpu.temp_c}°C and running at ${Math.round(gpu.speed * 100)}% speed because of heat, so this will take about ${Math.round(slowdown * 10) / 10}x longer than usual. It is still working. Plugged in, with the vents clear (a cooling pad helps), it runs full speed.`
              : "This is taking longer than usual, but it is still working. You can cancel and retry."}
          </p>
        ) : (
          <p key={tip % tips.length} className="job-tip">
            {queued ? "Your job starts automatically as soon as the GPU is free." : tips[tip % tips.length]}
          </p>
        )}
        {!queued && typical >= 100 && <p className="job-keep">Keep this window open until it finishes.</p>}
      </div>
    </section>
  );
}

/** Full-viewport ambient animation while a job runs. Without a model yet, it is the CL mark: a toy you can spin. */
export function BusyOverlay({ hasModel, op, progress = 0 }: { hasModel: boolean; op: JobOp; progress?: number }) {
  if (hasModel) {
    return (
      <div className={`busy-overlay busy-${op}`} aria-hidden="true">
        <div className="scan-beam" />
      </div>
    );
  }
  return (
    <div className="busy-overlay forming">
      <LogoForge progress={progress} label={op === "shape" ? "Shaping your object…" : "Working…"} />
    </div>
  );
}
