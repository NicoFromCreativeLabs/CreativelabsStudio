"""GPU thermal awareness.

Laptop GPUs throttle hard when hot (e.g. 930 MHz instead of 2100 MHz), which makes a 7 minute texture
job take 20-30 minutes. Reading the state lets the UI say so honestly, and lets heavy jobs wait for
the GPU to cool first, which is faster overall than running throttled.
"""
from __future__ import annotations

import shutil
import subprocess
import time
from typing import Callable

COOL_TARGET_C = 74  # start heavy jobs at or below this
HOT_C = 80  # above this (or when clocks are low) a heavy job is better off waiting
MAX_COOL_WAIT_S = 240

_QUERY = "temperature.gpu,clocks.sm,clocks.max.sm,power.draw,clocks_throttle_reasons.active"


def read() -> dict | None:
    """{temp_c, sm_mhz, max_mhz, speed (0..1), power_w, throttled} or None without an NVIDIA GPU."""
    exe = shutil.which("nvidia-smi")
    if not exe:
        return None
    try:
        out = subprocess.run(
            [exe, f"--query-gpu={_QUERY}", "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=5
        ).stdout.strip().splitlines()[0]
        t, sm, mx, pw, reasons = [x.strip() for x in out.split(",")]
        sm_f, mx_f = float(sm), float(mx)
        mask = int(reasons, 16) if reasons.lower().startswith("0x") else int(reasons or 0)
        # 0x20 software thermal slowdown, 0x40 hardware thermal slowdown, 0x80 hw power brake, 0x4 sw power cap
        throttled = bool(mask & (0x20 | 0x40 | 0x80 | 0x4)) and sm_f < 0.8 * mx_f
        return {
            "temp_c": int(float(t)),
            "sm_mhz": int(sm_f),
            "max_mhz": int(mx_f),
            "speed": round(sm_f / mx_f, 2) if mx_f else 1.0,
            "power_w": round(float(pw), 1),
            "throttled": throttled,
        }
    except Exception:  # noqa: BLE001 - monitoring must never break a job
        return None


def wait_until_cool(set_stage: Callable[[str], None], cancelled: Callable[[], bool]) -> None:
    """Block until the GPU is cool (or MAX_COOL_WAIT_S passed / job cancelled), reporting progress."""
    state = read()
    if state is None or not (state["temp_c"] >= HOT_C or state["throttled"]):
        return
    start = time.time()
    while time.time() - start < MAX_COOL_WAIT_S and not cancelled():
        state = read()
        if state is None or (state["temp_c"] <= COOL_TARGET_C and not state["throttled"]):
            return
        set_stage(f"cooling the GPU first ({state['temp_c']}°C)")
        time.sleep(3)


PAUSE_ABOVE_C = 86  # mid-job: pause above this ...
RESUME_BELOW_C = 79  # ... until the GPU is back below this
MAX_PAUSE_S = 120


class Governor:
    """Called at every progress checkpoint of a heavy job. Pausing a few seconds before the thermal cliff
    keeps clocks high; running through it drops the clock to a fraction and the job crawls (or stalls)."""

    def __init__(self) -> None:
        self._last = 0.0

    def check(self, set_stage: Callable[[str], None], cancelled: Callable[[], bool]) -> None:
        now = time.time()
        if now - self._last < 6:  # nvidia-smi costs ~100ms: sample every few seconds
            return
        self._last = now
        state = read()
        if state is None or state["temp_c"] < PAUSE_ABOVE_C:
            return
        start = time.time()
        while time.time() - start < MAX_PAUSE_S and not cancelled():
            state = read()
            if state is None or state["temp_c"] <= RESUME_BELOW_C:
                break
            set_stage(f"pausing to cool the GPU ({state['temp_c']}°C), continues automatically")
            time.sleep(3)
        self._last = time.time()
