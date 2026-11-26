import { contextBridge, ipcRenderer } from "electron";

export interface BackendStatus {
  state: "ok" | "restarting" | "failed";
  message: string;
}

contextBridge.exposeInMainWorld("labs", {
  setup: {
    needed: (): Promise<boolean> => ipcRenderer.invoke("setup:needed"),
    check: (): Promise<unknown> => ipcRenderer.invoke("setup:check"),
    run: (step: string, opts?: { tool?: string; skipModels?: boolean }): Promise<{ ok: boolean; code: number; out: string }> =>
      ipcRenderer.invoke("setup:run", step, opts),
    cancel: (): Promise<boolean> => ipcRenderer.invoke("setup:cancel"),
    openUrl: (url: string): Promise<void> => ipcRenderer.invoke("setup:open-url", url),
    launch: (): Promise<boolean> => ipcRenderer.invoke("setup:launch"),
    onLog: (callback: (line: string) => void): (() => void) => {
      const handler = (_event: unknown, line: string) => callback(line);
      ipcRenderer.on("setup:log", handler);
      return () => ipcRenderer.removeListener("setup:log", handler);
    },
  },
  getBackendUrl: (): Promise<string> => ipcRenderer.invoke("backend:url"),
  saveMeshAs: (glbData: ArrayBuffer): Promise<string | null> => ipcRenderer.invoke("mesh:save-as", glbData),
  onBackendStatus: (callback: (status: BackendStatus) => void): (() => void) => {
    const handler = (_event: unknown, status: BackendStatus) => callback(status);
    ipcRenderer.on("backend:status", handler);
    return () => ipcRenderer.removeListener("backend:status", handler);
  },
});
