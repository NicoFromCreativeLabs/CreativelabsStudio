import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import logoUrl from "../assets/logo.svg";
import { ThemeToggle } from "./ThemeToggle";
import { ModelList } from "./ModelList";
import "./setup.css";

type Api = NonNullable<Window["labs"]>["setup"];

interface Props {
  api: Api;
  onDone: () => void;
}

const MARQUEE = "• INNOVATION • DESIGN • TECHNOLOGY • CODE • STRATEGY • ART • ";
const STEPS = ["Welcome", "System", "Licenses", "Install", "Done"];
const INSTALL_STAGES = [
  { id: "venv", label: "Python environment" },
  { id: "deps", label: "Packages (PyTorch, diffusers…)" },
  { id: "vendor", label: "Hunyuan3D-2.1 source + patches" },
  { id: "extensions", label: "CUDA rasterizer build" },
  { id: "models", label: "Model weights" },
  { id: "finish", label: "Shortcut & finish" },
];

type Status = "ok" | "missing" | "warn" | "optional";

interface Row {
  key: string;
  label: string;
  detail: string;
  status: Status;
  tool?: string; // winget id handled by the installer
  link?: string;
  linkLabel?: string;
}

function rowsFor(c: SetupCheck): Row[] {
  const vramGb = c.gpu ? c.gpu.vram_mb / 1024 : 0;
  return [
    {
      key: "gpu",
      label: "NVIDIA graphics card",
      detail: c.gpu ? `${c.gpu.name} · ${vramGb.toFixed(0)} GB · driver ${c.gpu.driver}` : "No NVIDIA GPU found. CreativelabsStudio needs one (8 GB or more).",
      status: !c.gpu ? "missing" : c.gpu.vram_mb >= c.min_vram_mb ? "ok" : "warn",
      link: "https://www.nvidia.com/Download/index.aspx",
      linkLabel: "Update driver",
    },
    {
      key: "disk",
      label: "Free disk space",
      detail: `${c.disk_free_gb} GB free · about ${c.disk_needed_gb} GB needed with the models`,
      status: c.disk_free_gb >= c.disk_needed_gb ? "ok" : "warn",
    },
    {
      key: "python",
      label: "Python 3.10",
      detail: c.python310 ?? "Not found",
      status: c.python310 ? "ok" : "missing",
      tool: c.winget ? "python" : undefined,
      link: "https://www.python.org/downloads/release/python-31011/",
      linkLabel: "Download",
    },
    {
      key: "git",
      label: "Git",
      detail: c.git ?? "Not found",
      status: c.git ? "ok" : "missing",
      tool: c.winget ? "git" : undefined,
      link: "https://git-scm.com/download/win",
      linkLabel: "Download",
    },
    {
      key: "vs",
      label: "Visual Studio C++ Build Tools",
      detail: c.vs_build_tools ? "Found" : "Needed once, to compile the CUDA rasterizer",
      status: c.vs_build_tools ? "ok" : "missing",
      tool: c.winget ? "vs" : undefined,
      link: "https://visualstudio.microsoft.com/visual-cpp-build-tools/",
      linkLabel: "Download",
    },
    {
      key: "cuda",
      label: "CUDA Toolkit 11.8",
      detail: c.cuda118 ?? "Needed once, to compile the CUDA rasterizer (install only the Development parts)",
      status: c.cuda118 ? "ok" : "missing",
      link: "https://developer.nvidia.com/cuda-11-8-0-download-archive",
      linkLabel: "Download",
    },
    {
      key: "blender",
      label: "Blender 3.6 or newer",
      detail: c.blender ?? "Optional. Needed only for the Optimize step (retopology, UVs, bakes)",
      status: c.blender ? "ok" : "optional",
      tool: c.winget ? "blender" : undefined,
      link: "https://www.blender.org/download/",
      linkLabel: "Download",
    },
  ];
}

export function Setup({ api, onDone }: Props) {
  const [step, setStep] = useState(0);
  const [check, setCheck] = useState<SetupCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [busyTool, setBusyTool] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [outsideTerritory, setOutsideTerritory] = useState(false);
  const [withModels, setWithModels] = useState(true);
  const [modelsNote, setModelsNote] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [stage, setStage] = useState(-1);
  const [progress, setProgress] = useState(0);
  const [log, setLog] = useState<string[]>([]);
  const [showLog, setShowLog] = useState(false);
  const logRef = useRef<HTMLPreElement>(null);

  const runCheck = useCallback(async () => {
    setChecking(true);
    try {
      setCheck(await api.check());
    } finally {
      setChecking(false);
    }
  }, [api]);

  useEffect(() => {
    runCheck();
  }, [runCheck]);

  useEffect(() => {
    return api.onLog((line) => {
      const m = line.match(/^==\s+(\w+)\s+\((\d+)\/(\d+)\)/);
      if (m) {
        const idx = INSTALL_STAGES.findIndex((s) => s.id === m[1]);
        if (idx >= 0) {
          setStage(idx);
          setProgress(0);
        }
      }
      const p = line.match(/^##PROGRESS\s+([\d.]+)/);
      if (p) {
        setProgress(parseFloat(p[1]));
        return;
      }
      setLog((l) => [...l.slice(-400), line]);
    });
  }, [api]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [log, showLog]);

  const rows = useMemo(() => (check ? rowsFor(check) : []), [check]);
  const blocking = rows.filter((r) => r.status === "missing");
  const canContinue = !!check && blocking.length === 0;

  const models = check?.models ?? null;

  async function useModelsFolder() {
    setModelsNote(null);
    const res = await window.labs?.models.useFolder();
    if (!res) return;
    if (res.ok) await runCheck();
    else setModelsNote(res.error ?? "No models were found in that folder.");
  }

  async function installTool(tool: string) {
    setBusyTool(tool);
    setLog([]);
    try {
      await api.run("tool", { tool });
    } finally {
      setBusyTool(null);
      runCheck();
    }
  }

  async function install() {
    setRunning(true);
    setFailed(null);
    setStage(0);
    setProgress(0);
    setLog([]);
    const res = await api.run("all", { skipModels: !withModels });
    setRunning(false);
    if (res.ok) {
      setStage(INSTALL_STAGES.length);
      setStep(4);
    } else {
      const lastError = [...res.out.split(/\r?\n/)].reverse().find((l) => l.startsWith("ERROR:"));
      setFailed(lastError ?? `The installer stopped (code ${res.code}).`);
    }
  }

  async function launch() {
    await api.launch();
    onDone();
  }

  // overall bar: each stage owns an equal slice; the model download reports progress inside its slice
  const bar = stage >= INSTALL_STAGES.length ? 1 : stage < 0 || !running ? 0 : (stage + Math.min(progress, 0.99)) / INSTALL_STAGES.length;

  return (
    <div className="setup">
      <header className="setup-top">
        <div className="setup-wordmark">
          <img src={logoUrl} alt="" />
          <span>CREATIVELABSGTO</span>
        </div>
        <ThemeToggle />
        <ol className="setup-steps" aria-label="Setup progress">
          {STEPS.map((s, i) => (
            <li key={s} className={i === step ? "now" : i < step ? "done" : ""}>
              <i>{i < step ? "✓" : String(i + 1).padStart(2, "0")}</i>
              {s}
            </li>
          ))}
        </ol>
      </header>

      <main className="setup-main" key={step}>
        {step === 0 && (
          <section className="setup-hero">
            <h1>
              <span>IMAGE</span>
              <span>TO 3D</span>
              <span>LOCALLY</span>
            </h1>
            <div className="setup-pills">
              <span className="pill">MEXICO, PARIS</span>
              <span className="pill solid">EST. 2024</span>
              <span className="rule" />
            </div>
            <p className="lead">
              CreativelabsStudio turns product photos and prompts into textured, game-ready 3D assets on your own graphics card. Nothing is uploaded;
              there are no credits to buy. This wizard prepares your computer in a few minutes of clicking, plus some waiting while models download.
            </p>
            <div className="setup-actions">
              <button className="btn solid" onClick={() => setStep(1)}>
                BEGIN SETUP →
              </button>
            </div>
          </section>
        )}

        {step === 1 && (
          <section>
            <h2>SYSTEM CHECK</h2>
            <p className="lead small">Everything below is needed once. Missing tools can usually be installed from here with Windows’ package manager.</p>
            <ul className="checks">
              {!check && <li className="check skeleton">Looking at your computer…</li>}
              {rows.map((r) => (
                <li key={r.key} className={`check ${r.status}`}>
                  <span className="dot" aria-hidden="true">
                    {r.status === "ok" ? "✓" : r.status === "missing" ? "✕" : r.status === "warn" ? "!" : "–"}
                  </span>
                  <div className="check-text">
                    <strong>{r.label}</strong>
                    <span>{r.detail}</span>
                  </div>
                  {r.status !== "ok" && (
                    <div className="check-actions">
                      {r.tool && (
                        <button className="btn small" disabled={!!busyTool} onClick={() => installTool(r.tool!)}>
                          {busyTool === r.tool ? "INSTALLING…" : "INSTALL"}
                        </button>
                      )}
                      {r.link && (
                        <button className="btn small ghost" onClick={() => api.openUrl(r.link!)}>
                          {r.linkLabel ?? "OPEN"} ↗
                        </button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {busyTool && log.length > 0 && <pre className="setup-log mini">{log.slice(-6).join("\n")}</pre>}
            {check?.gpu && check.gpu.vram_mb < check.min_vram_mb && (
              <p className="note">This card has less than 8 GB of video memory. Shape generation may fail or be very slow.</p>
            )}
            <div className="setup-actions">
              <button className="btn ghost" onClick={() => setStep(0)}>
                ← BACK
              </button>
              <button className="btn ghost" onClick={runCheck} disabled={checking}>
                {checking ? "CHECKING…" : "CHECK AGAIN"}
              </button>
              <button className="btn solid" disabled={!canContinue} onClick={() => setStep(2)} title={canContinue ? "" : "Install the missing items first"}>
                CONTINUE →
              </button>
            </div>
          </section>
        )}

        {step === 2 && (
          <section>
            <h2>MODELS &amp; LICENSES</h2>
            <p className="lead small">
              The app itself is ours. The AI models are downloaded from their authors and keep their own licenses. Please read them before you continue.
            </p>
            <div className="territory-warning" role="alert">
              <strong>Not available in the EU, the UK and South Korea.</strong>
              <span>
                The shape and texture model (Hunyuan3D-2.1) is only licensed for use outside those territories, and that covers the 3D assets it generates. If you are
                in one of them, you are not licensed to use it. Companies with more than 1 million monthly active users need a separate license from Tencent.
              </span>
            </div>
            <ul className="licenses">
              <li>
                <strong>Hunyuan3D-2.1 (Tencent)</strong>
                <span>Shape and texture. Its community license has territory and usage limits (it excludes the EU, UK and South Korea, among other terms). You may not use the models or their output to train or improve other AI models.</span>
                <button className="link" onClick={() => api.openUrl("https://github.com/Tencent-Hunyuan/Hunyuan3D-2.1/blob/main/LICENSE")}>
                  Read the license ↗
                </button>
              </li>
              <li>
                <strong>SDXL Turbo (Stability AI)</strong>
                <span>Text to image. Powered by Stability AI, under the Stability AI Community License: free for non-commercial use and below US$1M yearly revenue; commercial use requires registering with Stability AI.</span>
                <button className="link" onClick={() => api.openUrl("https://huggingface.co/stabilityai/sdxl-turbo/blob/main/LICENSE.md")}>
                  Read the license ↗
                </button>
              </li>
              <li>
                <strong>DINOv2 (Meta), Real-ESRGAN, U²-Net</strong>
                <span>Image encoder, upscaler and background remover, under permissive open licenses.</span>
              </li>
            </ul>
            <p className="provider-note">
              CreativelabsStudio is provided by CreativeLabsGTO. Tencent is not affiliated with, associated with, sponsoring or endorsing CreativelabsStudio or
              CreativeLabsGTO.
            </p>
            <label className="accept">
              <input type="checkbox" checked={outsideTerritory} onChange={(e) => setOutsideTerritory(e.target.checked)} />
              <span>I am located outside the European Union, the United Kingdom and South Korea, and I will use the models and their output only there.</span>
            </label>
            <label className="accept">
              <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
              <span>I have read these licenses and I am allowed to use the models for my purpose.</span>
            </label>
            {models && (
              <div className="model-status">
                <strong>{models.missing_gb === 0 ? "All models are already on this PC" : "Models on this PC"}</strong>
                <ModelList models={models.models} />
                <span className="model-dir">Models folder: {models.models_dir}</span>
                {window.labs?.models && (
                  <button className="btn small ghost" onClick={useModelsFolder} disabled={checking}>
                    {checking ? "CHECKING…" : "USE MODELS FROM ANOTHER FOLDER…"}
                  </button>
                )}
                {modelsNote && <span className="model-error">{modelsNote}</span>}
              </div>
            )}
            {models?.missing_gb !== 0 && (
              <label className="accept">
                <input type="checkbox" checked={withModels} onChange={(e) => setWithModels(e.target.checked)} />
                <span>Download the {models ? `missing models now (about ${models.missing_gb} GB)` : "models now (about 25 GB)"}. Otherwise they download the first time you generate.</span>
              </label>
            )}
            <div className="setup-actions">
              <button className="btn ghost" onClick={() => setStep(1)}>
                ← BACK
              </button>
              <button className="btn solid" disabled={!accepted || !outsideTerritory} onClick={() => setStep(3)}>
                CONTINUE →
              </button>
            </div>
          </section>
        )}

        {step === 3 && (
          <section>
            <h2>{running ? "INSTALLING" : failed ? "SOMETHING STOPPED" : "READY TO INSTALL"}</h2>
            <p className="lead small">
              {running
                ? "This can take 20 to 60 minutes depending on your connection. You can leave it running; it is safe to stop and start again."
                : failed
                  ? failed
                  : "The installer sets up Python, the packages, the Hunyuan3D source with our patches, and builds the CUDA rasterizer."}
            </p>
            <ol className="stages">
              {INSTALL_STAGES.map((s, i) => (
                <li key={s.id} className={i < stage ? "done" : i === stage && running ? "active" : i === stage && failed ? "failed" : ""}>
                  <i>{i < stage ? "✓" : i === stage && failed ? "✕" : String(i + 1).padStart(2, "0")}</i>
                  {s.label}
                  {i === stage && running && <b className="spin" aria-hidden="true" />}
                </li>
              ))}
            </ol>
            <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(bar * 100)}>
              <div className={running ? "fill moving" : "fill"} style={{ width: `${Math.max(running ? 3 : 0, bar * 100)}%` }} />
            </div>
            <button className="link" onClick={() => setShowLog((v) => !v)}>
              {showLog ? "Hide details" : "Show details"}
            </button>
            {showLog && (
              <pre className="setup-log" ref={logRef}>
                {log.join("\n") || "Waiting for output…"}
              </pre>
            )}
            <div className="setup-actions">
              <button className="btn ghost" disabled={running} onClick={() => setStep(2)}>
                ← BACK
              </button>
              {running ? (
                <button className="btn ghost" onClick={() => api.cancel()}>
                  STOP
                </button>
              ) : (
                <button className="btn solid" onClick={install}>
                  {failed ? "TRY AGAIN" : "INSTALL"}
                </button>
              )}
            </div>
          </section>
        )}

        {step === 4 && (
          <section className="setup-hero">
            <h1>
              <span>ALL</span>
              <span>SET.</span>
            </h1>
            <p className="lead">
              CreativelabsStudio is installed. A shortcut is on your desktop. For the fastest, most reliable texturing: plug the laptop in, keep the vents
              clear, and give the GPU a minute to cool between big jobs.
            </p>
            <div className="setup-actions">
              <button className="btn solid" onClick={launch}>
                OPEN CREATIVELABS STUDIO →
              </button>
            </div>
          </section>
        )}
      </main>

      <footer className="setup-marquee" aria-hidden="true">
        <div>
          <span>{MARQUEE.repeat(6)}</span>
          <span>{MARQUEE.repeat(6)}</span>
        </div>
      </footer>
    </div>
  );
}
