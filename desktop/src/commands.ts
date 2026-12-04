/** One action, wherever it is offered: a header menu, a popup at the pointer, the F3 search or a hotkey. */
export interface Command {
  id: string;
  label: string;
  run: () => void;
  /** key combos such as "ctrl+e", "alt+a", "numpad1"; the first one is shown in menus */
  keys?: string[];
  /** shown in place of a key, for mouse gestures such as "Alt Click" */
  gesture?: string;
  disabled?: boolean;
  checked?: boolean;
  hint?: string;
  /** letter that picks the item while a popup menu is open */
  accel?: string;
}

export interface Submenu {
  label: string;
  items: MenuItem[];
  disabled?: boolean;
}

export type MenuItem = Command | Submenu | "-";

export interface MenuDef {
  label: string;
  items: MenuItem[];
}

export const isSubmenu = (i: MenuItem): i is Submenu => i !== "-" && "items" in i;

export function allCommands(menus: MenuDef[]): { command: Command; path: string }[] {
  const out: { command: Command; path: string }[] = [];
  const walk = (items: MenuItem[], path: string) => {
    for (const i of items) {
      if (i === "-") continue;
      if (isSubmenu(i)) walk(i.items, `${path} › ${i.label}`);
      else out.push({ command: i, path });
    }
  };
  menus.forEach((m) => walk(m.items, m.label));
  return out;
}

const CODE_KEYS: Record<string, string> = {
  NumpadAdd: "plus",
  NumpadSubtract: "minus",
  Equal: "plus",
  Minus: "minus",
  NumpadDecimal: "numpaddecimal",
};

/** The combo of a key press, e.g. "ctrl+shift+z". Letters follow the keyboard layout (AZERTY works as in Blender). */
export function comboOf(e: KeyboardEvent): string {
  let key = CODE_KEYS[e.code] ?? (/^Numpad\d$/.test(e.code) ? e.code.toLowerCase() : e.key.toLowerCase());
  if (/^Digit\d$/.test(e.code)) key = e.code.slice(5); // the number row works without Shift on AZERTY too
  if (key === " ") key = "space";
  if (key === ",") key = "comma";
  const shift = e.shiftKey && key !== "plus";
  return [e.ctrlKey || e.metaKey ? "ctrl" : "", e.altKey ? "alt" : "", shift ? "shift" : "", key].filter(Boolean).join("+");
}

const KEY_NAMES: Record<string, string> = {
  ctrl: "Ctrl",
  alt: "Alt",
  shift: "Shift",
  tab: "Tab",
  escape: "Esc",
  enter: "Enter",
  home: "Home",
  pageup: "PgUp",
  pagedown: "PgDn",
  plus: "+",
  minus: "-",
  comma: ",",
  numpaddecimal: "Num .",
};

export function keyLabel(combo: string): string {
  return combo
    .split("+")
    .map((k) => KEY_NAMES[k] ?? (k.startsWith("numpad") ? `Num ${k.slice(6)}` : k.toUpperCase()))
    .join(" ");
}

export const shortcutOf = (c: Command) => c.gesture ?? (c.keys?.[0] ? keyLabel(c.keys[0]) : "");

export function isTyping(target: EventTarget | null): boolean {
  const t = target as HTMLElement | null;
  if (!t || !t.tagName) return false;
  if (t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable) return true;
  return t.tagName === "INPUT" && !["checkbox", "radio", "range", "button", "file"].includes((t as HTMLInputElement).type);
}
