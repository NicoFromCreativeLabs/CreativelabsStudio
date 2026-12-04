import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { allCommands, isSubmenu, shortcutOf, type Command, type MenuDef, type MenuItem } from "../commands";
import "./menus.css";

/** Nudges a menu back inside the window when it would hang over the right or bottom edge. */
function useOnScreen() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.translate = "";
    const r = el.getBoundingClientRect();
    const x = Math.min(0, window.innerWidth - 8 - r.right);
    const y = Math.min(0, window.innerHeight - 8 - r.bottom);
    if (x || y) el.style.translate = `${x}px ${y}px`;
  });
  return ref;
}

function MenuList({ items, onDone }: { items: MenuItem[]; onDone: () => void }) {
  const [sub, setSub] = useState<number | null>(null);
  const ref = useOnScreen();
  return (
    <div className="menu-list" role="menu" ref={ref}>
      {items.map((item, i) => {
        if (item === "-") return <hr key={i} />;
        if (isSubmenu(item))
          return (
            <div key={item.label} className="menu-sub" onPointerEnter={() => setSub(i)} onPointerLeave={() => setSub(null)}>
              <button role="menuitem" aria-haspopup="menu" disabled={item.disabled} onClick={() => setSub(sub === i ? null : i)}>
                <i />
                <span>{item.label}</span>
                <kbd>▸</kbd>
              </button>
              {sub === i && !item.disabled && (
                <div className="menu-fly">
                  <MenuList items={item.items} onDone={onDone} />
                </div>
              )}
            </div>
          );
        return <MenuButton key={item.id} command={item} onDone={onDone} onEnter={() => setSub(null)} />;
      })}
    </div>
  );
}

function MenuButton({ command, onDone, onEnter, accel }: { command: Command; onDone: () => void; onEnter?: () => void; accel?: boolean }) {
  const key = accel ? (command.accel?.toUpperCase() ?? "") : shortcutOf(command);
  return (
    <button
      role={command.checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={command.checked}
      disabled={command.disabled}
      title={command.hint}
      onPointerEnter={onEnter}
      onClick={() => {
        onDone();
        command.run();
      }}
    >
      <i>{command.checked ? "✓" : ""}</i>
      <span>{command.label}</span>
      <kbd>{key}</kbd>
    </button>
  );
}

/** A row of header menus, Blender style: click to open, then hover moves between them. */
export function MenuBar({ menus, className = "" }: { menus: MenuDef[]; className?: string }) {
  const [open, setOpen] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open === null) return;
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
      else if (e.key === "ArrowRight") setOpen((open + 1) % menus.length);
      else if (e.key === "ArrowLeft") setOpen((open + menus.length - 1) % menus.length);
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key);
    };
  }, [open, menus.length]);

  return (
    <div className={`menubar ${className}`} ref={ref}>
      {menus.map((m, i) => (
        <div className="menu-slot" key={i}>
          <button
            className={open === i ? "open" : ""}
            aria-haspopup="menu"
            aria-expanded={open === i}
            onClick={() => setOpen(open === i ? null : i)}
            onPointerEnter={() => open !== null && setOpen(i)}
          >
            {m.label}
          </button>
          {open === i && (
            <div className="menu-drop popup-layer">
              <MenuList items={m.items} onDone={() => setOpen(null)} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export interface Popup {
  title: string;
  items: (Command | "-")[];
  x: number;
  y: number;
}

/** A menu opened at the pointer (U, Ctrl+E, right click). Its letters pick items, as in Blender. */
export function PopupMenu({ popup, onClose }: { popup: Popup; onClose: () => void }) {
  const ref = useOnScreen();
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.key === "Escape") return onClose();
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const hit = popup.items.find((i): i is Command => i !== "-" && i.accel === e.key.toLowerCase());
      if (!hit) return;
      e.preventDefault();
      if (hit.disabled) return;
      onClose();
      hit.run();
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", onClose);
    };
  }, [popup, onClose, ref]);

  return (
    <div className="menu-popup popup-layer" ref={ref} style={{ left: popup.x - 24, top: popup.y - 12 }} onContextMenu={(e) => e.preventDefault()}>
      <div className="menu-list" role="menu" aria-label={popup.title}>
        <p>{popup.title}</p>
        {popup.items.map((item, i) => (item === "-" ? <hr key={i} /> : <MenuButton key={item.id} command={item} onDone={onClose} accel />))}
      </div>
    </div>
  );
}

/** F3: type to find any command of the current workspace. */
export function CommandSearch({ menus, onClose }: { menus: MenuDef[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const seen = new Set<string>();
  const found = allCommands(menus).filter(({ command, path }) => {
    if (command.id === "search" || seen.has(command.id)) return false;
    seen.add(command.id);
    const text = `${path} ${command.label}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  found.sort((a, b) => Number(a.command.disabled ?? false) - Number(b.command.disabled ?? false));
  const run = (c: Command) => {
    if (c.disabled) return;
    onClose();
    c.run();
  };
  return (
    <div className="dialog-layer popup-layer" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="search-box" role="dialog" aria-label="Search commands">
        <input
          autoFocus
          value={query}
          placeholder="Search commands…"
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") setIndex((i) => Math.min(i + 1, found.length - 1));
            else if (e.key === "ArrowUp") setIndex((i) => Math.max(i - 1, 0));
            else if (e.key === "Enter" && found[index]) run(found[index].command);
            else return;
            e.preventDefault();
          }}
        />
        <ul>
          {found.map(({ command, path }, i) => (
            <li key={command.id}>
              <button
                className={i === index ? "on" : ""}
                ref={i === index ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                disabled={command.disabled}
                onPointerMove={() => setIndex(i)}
                onClick={() => run(command)}
              >
                <em>{path}</em>
                <span>{command.label}</span>
                <kbd>{shortcutOf(command)}</kbd>
              </button>
            </li>
          ))}
          {!found.length && <li className="none">Nothing matches.</li>}
        </ul>
      </div>
    </div>
  );
}

const MOUSE: [string, string][] = [
  ["Orbit", "Drag (left or middle)"],
  ["Pan", "Shift drag"],
  ["Zoom", "Wheel"],
  ["Shading pie", "Z over the viewport"],
  ["Select edge", "Click"],
  ["Add or remove", "Shift Click"],
  ["Edge loop", "Alt Click (Shift Alt Click adds)"],
  ["Edge ring", "Ctrl Alt Click"],
  ["Shortest path", "Ctrl Click"],
  ["Context menu", "Right click"],
  ["Box deselect", "B, then Ctrl drag"],
];

/** F1: every key, read from the menus themselves so the list cannot go stale. */
export function ShortcutSheet({ groups, onClose }: { groups: { title: string; menus: MenuDef[] }[]; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => (e.key === "Escape" || e.key === "F1") && (e.preventDefault(), onClose());
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <div className="dialog-layer popup-layer" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-label="Keyboard shortcuts">
        <header>
          <h2>Shortcuts</h2>
          <button onClick={onClose}>Close</button>
        </header>
        <div className="sheet-columns">
          <section>
            <h3>Mouse</h3>
            {MOUSE.map(([what, how]) => (
              <p key={what}>
                <span>{what}</span>
                <kbd>{how}</kbd>
              </p>
            ))}
          </section>
          {groups.map((g) => {
            const seen = new Set<string>();
            const rows = allCommands(g.menus).filter(({ command }) => command.keys?.length && !seen.has(command.id) && seen.add(command.id));
            return (
              <section key={g.title}>
                <h3>{g.title}</h3>
                {rows.map(({ command }) => (
                  <p key={command.id}>
                    <span>{command.label}</span>
                    <kbd>{shortcutOf({ ...command, gesture: undefined })}</kbd>
                  </p>
                ))}
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
