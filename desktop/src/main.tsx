import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { Setup } from "./components/Setup";
import "@fontsource/anton/400.css";
import "@fontsource/jetbrains-mono/400.css";
import "./styles.css";

// `?setup=demo` previews the wizard in a plain browser with a simulated installer (no changes are made).
const demo = new URLSearchParams(location.search).get("setup") === "demo";

const demoApi = (): NonNullable<Window["labs"]>["setup"] => {
  const listeners = new Set<(l: string) => void>();
  const emit = (l: string) => listeners.forEach((f) => f(l));
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let toolsInstalled = false;
  return {
    needed: async () => true,
    check: async () => {
      await sleep(700);
      return {
        gpu: { name: "NVIDIA GeForce RTX 3080 Laptop GPU", vram_mb: 8192, driver: "555.99" },
        min_vram_mb: 7500,
        disk_free_gb: 120,
        disk_needed_gb: 45,
        python310: "C:/Python310/python.exe",
        git: "C:/Program Files/Git/bin/git.exe",
        node: "C:/Program Files/nodejs/node.exe",
        vs_build_tools: toolsInstalled ? "C:/VS/vcvarsall.bat" : null,
        cuda118: "C:/Program Files/NVIDIA GPU Computing Toolkit/CUDA/v11.8",
        blender: null,
        winget: "winget",
        venv: false,
        vendor: false,
        installed: false,
        root: "demo",
      };
    },
    run: async (step) => {
      if (step === "tool") {
        await sleep(1200);
        toolsInstalled = true;
      }
      const ids = ["venv", "deps", "vendor", "extensions", "models", "finish"];
      if (step === "all") {
        for (let i = 0; i < ids.length; i++) {
          emit(`== ${ids[i]} (${i + 1}/${ids.length})`);
          for (let k = 1; k <= 4; k++) {
            emit(`demo: ${ids[i]} working ${k}/4`);
            if (ids[i] === "models") emit(`##PROGRESS ${k / 4}`);
            await sleep(500);
          }
        }
      }
      return { ok: true, code: 0, out: "" };
    },
    cancel: async () => true,
    openUrl: async () => {},
    launch: async () => true,
    onLog: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
};

function Root() {
  const [needed, setNeeded] = React.useState<boolean | null>(demo ? true : window.labs ? null : false);
  React.useEffect(() => {
    if (!demo && window.labs) window.labs.setup.needed().then(setNeeded, () => setNeeded(false));
  }, []);
  if (needed === null) return null;
  if (needed) {
    const api = demo ? demoApi() : window.labs!.setup;
    return <Setup api={api} onDone={() => (demo ? setNeeded(false) : location.reload())} />;
  }
  return <App />;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
