import { spawn, ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";

const BACKEND_PORT = 8791;
const BACKEND_URL = `http://127.0.0.1:${BACKEND_PORT}`;
const isDev = process.env.NODE_ENV === "development";
const MAX_RESTART_ATTEMPTS = 5;
const RESTART_BACKOFF_MS = 1500;

let backendProcess: ChildProcessWithoutNullStreams | null = null;
let mainWindow: BrowserWindow | null = null;
let restartAttempts = 0;
let quitting = false;
let backendLogStream: fs.WriteStream | null = null;

// dist-electron/main.js -> desktop/dist-electron -> repo root
const repoRoot = path.join(__dirname, "..", "..");
const forceSetup = process.argv.includes("--setup") || process.env.CL3D_SETUP === "1";

function backendDir(): string {
  // From a source checkout (dev or the launcher script) backend/ lives next to desktop/. A packaged build
  // would have to bundle it under resources/backend.
  return app.isPackaged ? path.join(process.resourcesPath, "backend") : path.join(repoRoot, "backend");
}

function venvPython(): string {
  return path.join(backendDir(), ".venv-hy21", "Scripts", "python.exe");
}

/** The setup wizard shows when the backend environment is missing (or when started with --setup). */
function needsSetup(): boolean {
  if (forceSetup) return true;
  if (app.isPackaged) return false;
  return !fs.existsSync(venvPython()) || !fs.existsSync(path.join(backendDir(), "vendor", "Hunyuan3D-2.1", "hy3dpaint"));
}

function backendLogPath(): string {
  // Written next to the backend's own outputs/ dir so it's easy to find
  // regardless of which terminal (or none) launched the app — the renderer
  // process's console is what's normally visible, not this child process's.
  return path.join(backendDir(), "backend.log");
}

function startBackend(): void {
  const dir = backendDir();
  // The Hunyuan3D-2.1 backend needs its own environment (Python 3.10 + its own
  // CUDA extensions); every other backend runs from the default .venv.
  const meshBackend = process.env.MESH_BACKEND ?? "hy21";
  const venvName = meshBackend === "hy21" || meshBackend === "hunyuan" ? ".venv-hy21" : ".venv";
  const pythonBin =
    process.platform === "win32"
      ? path.join(dir, venvName, "Scripts", "python.exe")
      : path.join(dir, venvName, "bin", "python");

  if (!backendLogStream) {
    backendLogStream = fs.createWriteStream(backendLogPath(), { flags: "a" });
  }
  const logLine = (line: string) => {
    const stamped = `[${new Date().toISOString()}] ${line}`;
    backendLogStream?.write(stamped.endsWith("\n") ? stamped : `${stamped}\n`);
  };
  logLine(`--- starting backend (attempt ${restartAttempts + 1}) ---`);

  backendProcess = spawn(pythonBin, ["-m", "uvicorn", "app.main:app", "--port", String(BACKEND_PORT)], {
    cwd: dir,
    env: { ...process.env, MESH_BACKEND: meshBackend },
  });

  backendProcess.stdout.on("data", (chunk) => {
    process.stdout.write(`[backend] ${chunk}`);
    backendLogStream?.write(chunk);
  });
  backendProcess.stderr.on("data", (chunk) => {
    process.stderr.write(`[backend] ${chunk}`);
    backendLogStream?.write(chunk);
  });
  backendProcess.on("exit", (code, signal) => {
    logLine(`--- backend exited (code=${code}, signal=${signal}) ---`);
    backendProcess = null;
    if (quitting) return;

    if (restartAttempts >= MAX_RESTART_ATTEMPTS) {
      logLine(`--- giving up after ${MAX_RESTART_ATTEMPTS} restart attempts ---`);
      mainWindow?.webContents.send("backend:status", {
        state: "failed",
        message: `Backend crashed ${MAX_RESTART_ATTEMPTS} times in a row. Check backend/backend.log and restart the app.`,
      });
      return;
    }

    restartAttempts += 1;
    mainWindow?.webContents.send("backend:status", {
      state: "restarting",
      message: "Backend disconnected unexpectedly — restarting…",
    });
    setTimeout(async () => {
      startBackend();
      try {
        await waitForBackend();
        restartAttempts = 0;
        mainWindow?.webContents.send("backend:status", { state: "ok", message: "" });
      } catch (err) {
        logLine(`--- restart ${restartAttempts} failed to come up: ${err} ---`);
      }
    }, RESTART_BACKOFF_MS);
  });
}

async function waitForBackend(timeoutMs = 30_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BACKEND_URL}/api/health`);
      if (res.ok) return;
    } catch {
      // backend not up yet, keep polling
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("Backend failed to start within timeout");
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    backgroundColor: "#111318",
    title: "CreativelabsStudio",
    icon: path.join(__dirname, "..", "public", "icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // The app has its own menus and Blender-style hotkeys: without this, Alt-click would bring up the native
  // menu bar and Ctrl +/- (grow and shrink selection) would zoom the page.
  if (process.platform !== "darwin" && !isDev) mainWindow.removeMenu();

  if (isDev) {
    mainWindow.loadURL("http://localhost:5173");
  } else {
    mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
}

ipcMain.handle("backend:url", () => BACKEND_URL);

// ---------------------------------------------------------------------------------------- setup wizard
let setupChild: ChildProcessWithoutNullStreams | null = null;
const setupScript = () => path.join(repoRoot, "installer", "setup.ps1");
const ALLOWED_LINKS = [
  "https://developer.nvidia.com/",
  "https://www.nvidia.com/",
  "https://www.python.org/",
  "https://git-scm.com/",
  "https://nodejs.org/",
  "https://www.blender.org/",
  "https://visualstudio.microsoft.com/",
  "https://github.com/Tencent-Hunyuan/",
  "https://huggingface.co/stabilityai/",
  "https://stability.ai/",
  "https://creativelabsgto.com",
];

function runSetup(args: string[], onLine?: (line: string) => void): Promise<{ ok: boolean; code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", setupScript(), ...args], { cwd: repoRoot });
    setupChild = child;
    let out = "";
    let pending = "";
    const feed = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      out += text;
      if (!onLine) return;
      pending += text;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? "";
      lines.forEach((l) => l.trim() && onLine(l));
    };
    child.stdout.on("data", feed);
    child.stderr.on("data", feed);
    child.on("error", (err) => resolve({ ok: false, code: -1, out: String(err) }));
    child.on("close", (code) => {
      if (onLine && pending.trim()) onLine(pending);
      setupChild = null;
      resolve({ ok: code === 0, code: code ?? -1, out });
    });
  });
}

ipcMain.handle("setup:needed", () => needsSetup());
ipcMain.handle("setup:check", async () => {
  const res = await runSetup(["-Step", "check"]);
  const line = res.out.split(/\r?\n/).reverse().find((l) => l.trim().startsWith("{"));
  try {
    return line ? JSON.parse(line) : null;
  } catch {
    return null;
  }
});
ipcMain.handle("setup:run", async (event, step: string, opts: { tool?: string; skipModels?: boolean } = {}) => {
  const allowed = ["venv", "deps", "vendor", "extensions", "models", "finish", "all", "tool"];
  if (!allowed.includes(step)) return { ok: false, code: -1, out: "unknown step" };
  const args = ["-Step", step];
  if (step === "tool" && opts.tool && /^[a-z]+$/.test(opts.tool)) args.push("-Tool", opts.tool);
  if (opts.skipModels) args.push("-SkipModels");
  return runSetup(args, (line) => event.sender.send("setup:log", line));
});
ipcMain.handle("setup:cancel", () => {
  if (setupChild?.pid) spawn("taskkill", ["/pid", String(setupChild.pid), "/T", "/F"]);
  return true;
});
ipcMain.handle("setup:open-url", (_e, url: string) => {
  if (typeof url === "string" && ALLOWED_LINKS.some((p) => url.startsWith(p))) shell.openExternal(url);
});
// ---------------------------------------------------------------------------------------- models
// Paths come from native file dialogs here, and settings are written by the local script, never over HTTP.
const modelStore = () => path.join(backendDir(), "app", "model_store.py");

function lastJson<T>(out: string): T | null {
  const line = out.split(/\r?\n/).reverse().find((l) => l.trim().startsWith("{"));
  try {
    return line ? (JSON.parse(line) as T) : null;
  } catch {
    return null;
  }
}

async function pickPath(kind: "file" | "folder", title: string): Promise<string | null> {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow!, {
    title,
    properties: [kind === "file" ? "openFile" : "openDirectory"],
    filters: kind === "file" ? [{ name: "Checkpoint", extensions: ["safetensors"] }] : undefined,
  });
  return canceled ? null : filePaths[0] ?? null;
}

ipcMain.handle("models:use-folder", async () => {
  const dir = await pickPath("folder", "Folder that already has the Hunyuan3D models (an older CreativelabsStudio folder works)");
  if (!dir) return null;
  const res = await runSetup(["-Step", "modelsdir", "-ModelsDir", dir]);
  return lastJson(res.out) ?? { ok: false, error: "Could not read that folder." };
});

ipcMain.handle("models:pick-image", (_e, kind: string) => pickPath(kind === "folder" ? "folder" : "file", "Choose your image model"));

ipcMain.handle("models:set-image", (_e, cfg: { source: string; steps: number; guidance: number }) => {
  const args = ["-I", modelStore(), "set-image", String(cfg?.source ?? ""), String(Number(cfg?.steps) || 28), String(Number(cfg?.guidance) || 0)];
  return new Promise((resolve) => {
    const child = spawn(venvPython(), args, { cwd: backendDir() });
    let out = "";
    child.stdout.on("data", (c) => (out += c.toString("utf8")));
    child.on("error", (err) => resolve({ ok: false, error: String(err) }));
    child.on("close", () => resolve(lastJson(out) ?? { ok: false, error: "Could not save the model choice." }));
  });
});

ipcMain.handle("setup:launch", async () => {
  // Setup finished: bring the backend up and let the renderer reload into the real app.
  if (!backendProcess) {
    restartAttempts = 0;
    startBackend();
  }
  try {
    await waitForBackend(60_000);
  } catch (err) {
    console.error(err);
  }
  return true;
});

ipcMain.handle("mesh:save-as", async (_event, glbData: ArrayBuffer) => {
  // Exported client-side (three.js GLTFExporter) rather than copied from the
  // backend's raw output file, so it reflects any manual gizmo adjustment
  // the user made to orientation/scale in the viewer.
  const { canceled, filePath } = await dialog.showSaveDialog({
    defaultPath: "model.glb",
    filters: [{ name: "glTF Binary", extensions: ["glb"] }],
  });
  if (canceled || !filePath) return null;
  const fsPromises = await import("node:fs/promises");
  await fsPromises.writeFile(filePath, Buffer.from(glbData));
  return filePath;
});

app.whenReady().then(async () => {
  if (needsSetup()) {
    createWindow(); // the renderer shows the setup wizard
  } else {
    startBackend();
    createWindow();
    try {
      await waitForBackend();
    } catch (err) {
      console.error(err);
    }
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  quitting = true;
  if (backendProcess) backendProcess.kill();
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  quitting = true;
  if (backendProcess) backendProcess.kill();
});
