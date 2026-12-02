import { useTheme } from "../theme";

const LABEL = { system: "AUTO", light: "LIGHT", dark: "DARK" } as const;

/** Pill that cycles AUTO (follow the OS) -> LIGHT -> DARK. */
export function ThemeToggle() {
  const { pref, theme, cycle } = useTheme();
  return (
    <button
      className="theme-toggle"
      onClick={cycle}
      title={`Theme: ${LABEL[pref].toLowerCase()}${pref === "system" ? ` (currently ${theme})` : ""}. Click to change.`}
      aria-label={`Theme ${LABEL[pref]}`}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M8 1.8a6.2 6.2 0 0 1 0 12.4z" fill="currentColor" />
      </svg>
      {LABEL[pref]}
    </button>
  );
}
