import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLinkCubby } from "./context";
import { Icon } from "./icons";
import type { PageRef } from "./types";

interface Props {
  x: number;
  y: number;
  link?: PageRef;
  page: PageRef;
  shortcutLabel: string | null;
  onClose(): void;
}

const prettyShortcut = (s: string | null) => (s ? s.replace(/alt/i, /Mac/.test(navigator.platform) ? "⌥" : "Alt").replace(/\+/g, " ") : "");

/** Glassy right-click menu: Open Cubby / Add current page (or hovered link) ▸ drawer. */
export function LinkCubbyMenu({ x, y, link, page, shortcutLabel, onClose }: Props) {
  const cubby = useLinkCubby();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [sub, setSub] = useState<"page" | "link" | null>(null);
  const [focus, setFocus] = useState(0);

  const rows: { id: string; label: string; hint?: string; icon: keyof typeof Icon; sub?: "page" | "link"; run?: () => void }[] = [
    { id: "open", label: "Open Knapsack", hint: prettyShortcut(shortcutLabel), icon: "cabinet", run: () => cubby.open() },
    ...(link ? [{ id: "link", label: "Add this link to Knapsack", icon: "bookmarkPlus" as const, sub: "link" as const }] : []),
    { id: "page", label: "Put in Knapsack", icon: "bookmarkPlus", sub: "page" },
  ];

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.max(8, Math.min(x, innerWidth - r.width - 8)), y: Math.max(8, Math.min(y, innerHeight - r.height - 8)) });
  }, [x, y]);

  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    const away = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const esc = () => onClose();
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("blur", esc);
    window.addEventListener("resize", esc);
    window.addEventListener("scroll", esc, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("blur", esc);
      window.removeEventListener("resize", esc);
      window.removeEventListener("scroll", esc, true);
    };
  }, [onClose]);

  const addTo = (kind: "page" | "link", drawerId: string) => {
    const src = kind === "link" && link ? link : page;
    const item = cubby.addLink(drawerId, { title: src.title, url: src.url, type: kind === "page" ? "page" : undefined });
    const name = cubby.data.drawers.find((d) => d.id === drawerId)?.name;
    cubby.toast(item ? `Added to ${name}` : "That URL can't be saved");
    onClose();
  };

  const quick = (kind: "page" | "link") => {
    const id = cubby.lastDrawerId ?? cubby.data.drawers[0]?.id;
    if (id) addTo(kind, id);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      if (sub) setSub(null);
      else onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setFocus((f) => (f + 1) % rows.length);
      setSub(null);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setFocus((f) => (f - 1 + rows.length) % rows.length);
      setSub(null);
    } else if (e.key === "ArrowRight" && rows[focus].sub) {
      e.preventDefault();
      setSub(rows[focus].sub!);
    } else if (e.key === "ArrowLeft") setSub(null);
    else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const r = rows[focus];
      if (r.run) r.run();
      else if (r.sub) quick(r.sub);
    }
  };

  const subDrawers = sub && (
    <SubMenu>
      {cubby.data.drawers.map((d) => (
        <button key={d.id} role="menuitem" className="lcubby-menu-item" onClick={() => addTo(sub, d.id)}>
          <span className="lcubby-led" style={{ ["--hue" as string]: d.hue }} />
          <span className="flex-1 truncate text-left">{d.name}</span>
          <span className="lcubby-menu-hint">{d.items.length}</span>
        </button>
      ))}
    </SubMenu>
  );

  return createPortal(
    <div
      ref={ref}
      tabIndex={-1}
      role="menu"
      aria-label="Knapsack"
      data-testid="link-cubby-menu"
      data-lcubby-theme={cubby.theme}
      data-lcubby-root
      className="lcubby-menu lcubby-menu-root"
      style={{ left: pos.x, top: pos.y }}
      onKeyDown={onKey}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="lcubby-menu-title">
        <span className="lcubby-menu-logo">{Icon.cabinet}</span> LINK CUBBY
      </div>
      {rows.map((r, i) => (
        <div key={r.id} className="relative" onMouseEnter={() => { setFocus(i); setSub(r.sub ?? null); }}>
          <button
            role="menuitem"
            aria-haspopup={r.sub ? "menu" : undefined}
            aria-expanded={r.sub ? sub === r.sub : undefined}
            aria-current={focus === i ? "true" : undefined}
            data-active={focus === i}
            className="lcubby-menu-item"
            onClick={() => (r.run ? r.run() : quick(r.sub!))}
          >
            <span className="lcubby-menu-icon">{Icon[r.icon]}</span>
            <span className="flex-1 text-left">{r.label}</span>
            {r.hint && <kbd className="lcubby-menu-hint">{r.hint}</kbd>}
            {r.sub && (
              <span className="lcubby-menu-chev" onClick={(e) => { e.stopPropagation(); setSub(r.sub!); }}>
                {Icon.chevron}
              </span>
            )}
          </button>
          {sub === r.sub && r.sub && subDrawers}
        </div>
      ))}
      <div className="lcubby-menu-foot">Shift + right-click for the browser menu</div>
    </div>,
    document.body,
  );
}

/** Drawer picker; keeps itself inside the viewport (flips left / shifts up near edges). */
function SubMenu({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<React.CSSProperties>({ visibility: "hidden" });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const parent = el.parentElement!.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const flip = parent.right + 6 + r.width > innerWidth - 8;
    const overflow = Math.max(0, parent.top - 6 + r.height - (innerHeight - 8));
    setStyle({
      left: flip ? "auto" : undefined,
      right: flip ? "calc(100% + 6px)" : undefined,
      top: -6 - Math.min(overflow, Math.max(0, parent.top - 8 + 6)),
      transformOrigin: flip ? "100% 0" : undefined,
    });
  }, []);
  return (
    <div ref={ref} className="lcubby-menu lcubby-submenu" role="menu" aria-label="Choose drawer" style={style}>
      {children}
    </div>
  );
}
