import { useCallback, useEffect, useState } from "react";

/** Light / dark follows the CreativeLabsGTO brand: black on white, inverted for dark. "system" follows the OS. */
export type ThemePref = "system" | "light" | "dark";
export type Theme = "light" | "dark";

const KEY = "cl-theme";
const listeners = new Set<() => void>();

export function readPref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "light" || v === "dark") return v;
  } catch {
    /* storage blocked: fall back to the OS setting */
  }
  return "system";
}

export function applyPref(pref: ThemePref): void {
  const root = document.documentElement;
  if (pref === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", pref);
  try {
    if (pref === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

export function resolveTheme(): Theme {
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "light" || attr === "dark") return attr;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** Read a CSS color token (e.g. "--ink") for canvas drawing. */
export function cssVar(name: string, fallback = "#888"): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

export function useTheme() {
  const [pref, setPrefState] = useState<ThemePref>(readPref);
  const [theme, setTheme] = useState<Theme>(resolveTheme);

  useEffect(() => {
    const sync = () => {
      setPrefState(readPref());
      setTheme(resolveTheme());
    };
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    listeners.add(sync);
    mq.addEventListener("change", sync);
    return () => {
      listeners.delete(sync);
      mq.removeEventListener("change", sync);
    };
  }, []);

  const setPref = useCallback((p: ThemePref) => applyPref(p), []);
  const cycle = useCallback(() => {
    const order: ThemePref[] = ["system", "light", "dark"];
    applyPref(order[(order.indexOf(readPref()) + 1) % order.length]);
  }, []);
  return { pref, theme, setPref, cycle };
}
