export {};

interface BackendStatus {
  state: "ok" | "restarting" | "failed";
  message: string;
}

declare global {
interface ModelStatus {
    models_dir: string;
    source: string;
    models: { key: string; label: string; size_gb: number; found: boolean; path: string | null }[];
    missing_gb: number;
  }

  interface ImageModelChoice {
    source: string;
    steps: number;
    guidance: number;
  }

interface SetupCheck {
    gpu: { name: string; vram_mb: number; driver: string } | null;
    min_vram_mb: number;
    disk_free_gb: number;
    disk_needed_gb: number;
    python310: string | null;
    git: string | null;
    node: string | null;
    vs_build_tools: string | null;
    cuda118: string | null;
    blender: string | null;
    winget: string | null;
    venv: boolean;
    vendor: boolean;
    installed: boolean;
    root: string;
    models: ModelStatus | null;
  }

  interface Window {
    labs?: {
      setup: {
        needed: () => Promise<boolean>;
        check: () => Promise<SetupCheck | null>;
        run: (step: string, opts?: { tool?: string; skipModels?: boolean }) => Promise<{ ok: boolean; code: number; out: string }>;
        cancel: () => Promise<boolean>;
        openUrl: (url: string) => Promise<void>;
        launch: () => Promise<boolean>;
        onLog: (callback: (line: string) => void) => () => void;
      };
      models: {
        useFolder: () => Promise<{ ok: boolean; error?: string } | null>;
        pickImage: (kind: "file" | "folder") => Promise<string | null>;
        setImage: (cfg: ImageModelChoice) => Promise<{ ok: boolean; error?: string }>;
      };
      getBackendUrl: () => Promise<string>;
      saveMeshAs: (glbData: ArrayBuffer) => Promise<string | null>;
      onBackendStatus: (callback: (status: BackendStatus) => void) => () => void;
    };
  }
}
