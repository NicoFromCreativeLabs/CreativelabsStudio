"""Game-ready optimisation: runs the AI Asset Finisher Blender add-on headless
(retopology under a triangle budget -> seams/UVs -> bake maps into the new UVs -> export)."""
from __future__ import annotations

import glob
import json
import os
import queue
import re
import subprocess
import sys
import threading
from collections.abc import Callable
from pathlib import Path

CLI = Path(__file__).resolve().parent.parent.parent / "blender_addon" / "cli" / "optimize_asset.py"

# bake log lines -> progress (maps are baked in this order)
_BAKE_PROGRESS = {"basecolor": 0.60, "roughness": 0.68, "metallic": 0.76, "ao": 0.84, "normal": 0.89}


def find_blender() -> Path | None:
    explicit = os.environ.get("BLENDER_EXE")
    if explicit and Path(explicit).exists():
        return Path(explicit)
    candidates: list[str] = []
    for pattern in (
        r"C:\Program Files\Blender Foundation\Blender *\blender.exe",
        r"C:\Program Files (x86)\Blender Foundation\Blender *\blender.exe",
        "/Applications/Blender.app/Contents/MacOS/Blender",
        "/usr/bin/blender",
    ):
        candidates += glob.glob(pattern)

    def version(p: str):
        m = re.search(r"Blender (\d+)\.(\d+)", p)
        return (int(m.group(1)), int(m.group(2))) if m else (0, 0)

    candidates.sort(key=version, reverse=True)
    return Path(candidates[0]) if candidates else None


def available() -> bool:
    return CLI.exists() and find_blender() is not None


def run_optimize(
    src: Path,
    out_dir: Path,
    target_tris: int,
    max_tris: int,
    resolution: int,
    on_progress: Callable[[str, float], None],
) -> dict:
    """Blocking. `on_progress` may raise (job cancelled): the Blender process is then killed."""
    blender = find_blender()
    if blender is None or not CLI.exists():
        raise RuntimeError("Blender was not found. Install Blender 4.2+ or set BLENDER_EXE.")
    out_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        str(blender), "-b", "--factory-startup", "--python", str(CLI), "--",
        str(src), str(out_dir), str(target_tris), str(max_tris), str(resolution),
    ]
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    proc = subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace", creationflags=flags
    )
    result: dict | None = None
    tail: list[str] = []
    # Read Blender's output on a thread: the remesher can stay silent for a long time, and Cancel must still
    # work then (on_progress raises when the job is cancelled, so it is called every second regardless).
    lines: queue.Queue[str | None] = queue.Queue()

    def pump() -> None:
        assert proc.stdout is not None
        for raw in proc.stdout:
            lines.put(raw)
        lines.put(None)

    threading.Thread(target=pump, daemon=True).start()
    last = ("starting Blender", 0.02)
    try:
        while True:
            try:
                line = lines.get(timeout=1.0)
            except queue.Empty:
                on_progress(*last)
                continue
            if line is None:
                break
            line = line.rstrip()
            tail = (tail + [line])[-25:]
            if line.startswith("[STAGE] "):
                name, _, frac = line[8:].rpartition(" ")
                last = (name, float(frac))
                on_progress(*last)
            elif line.startswith("[RESULT] "):
                result = json.loads(line[9:])
            elif line.startswith("[AAF] Baking ") and "(" in line:
                key = line[len("[AAF] Baking "):].split(" ")[0]
                if key in _BAKE_PROGRESS:
                    last = (f"baking {key} map", _BAKE_PROGRESS[key])
                    on_progress(*last)
        code = proc.wait()
    except BaseException:
        # cancelled (or any error): do not leave Blender running, including its sharp-edge remesh child
        if sys.platform == "win32":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], capture_output=True, creationflags=flags)
        proc.kill()
        proc.wait()
        raise
    if code != 0 or result is None:
        raise RuntimeError("Blender optimisation failed:\n" + "\n".join(tail[-8:]))
    return result
