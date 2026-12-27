import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { itemKind } from "@/lib/link-cubby-core";
import { bayPage, captureScreenSet, planFileOpen, livePanePins, planScreenSet, orderBayItems, orderBays, recordUse, searchSaved, togglePin } from "@/lib/link-cubby-saucer-core";
import type { StoredDrawer, StoredItem } from "@/lib/link-cubby-core";
import { readSplitParams } from "@/lib/page-split-core";
import { useLinkCubby } from "./context";

/** No per-user Windows seat count exists yet, so a screen set gets one Windows pane. */
const WINDOWS_LOGINS = 1;
import { lastPointer, playKnapsack, readSaucerPrefs, syncSaucerPrefs, writeSaucerPrefs } from "./saucer-prefs";
import { usePrefersReducedMotion } from "./springs";
import type { LinkCubbyItem } from "./types";

const BAY_COLORS = ["#27b5a3", "#f0a624", "#ee6a58", "#8a63e8", "#6fae3a", "#3b95e0"];
const SIZE = 340;
const pt = (r: number, a: number, c = 280) => {
  const t = ((a - 90) * Math.PI) / 180;
  return [c + r * Math.cos(t), c + r * Math.sin(t)] as const;
};
const KIND_LABEL: Record<string, string> = { link: "link", place: "place", file: "file", screenset: "screen set" };

/** The Knapsack saucer: opens at the pointer, six bays per page, tray of items beside it. */
export function Saucer({ closing, onClosed, glass }: { closing: boolean; onClosed(): void; glass: "full" | "lite" | "off" }) {
  const cubby = useLinkCubby();
  const reduced = usePrefersReducedMotion();
  const [prefs, setPrefs] = useState(readSaucerPrefs);
  const [page, setPage] = useState(0);
  const [bay, setBay] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [mobile] = useState(() => typeof window !== "undefined" && window.matchMedia?.("(max-width: 640px)").matches);
  const lite = glass !== "full";
  const now = Date.now();
  const path = typeof location === "undefined" ? "/" : location.pathname;

  const drawers = cubby.data.drawers as unknown as StoredDrawer[];
  const bays = useMemo(() => orderBays(drawers, path), [drawers, path]);
  const shown = bayPage(bays, page);
  const current = shown.bays[bay];
  const items: StoredItem[] = query.trim()
    ? searchSaved(bays, query, prefs, now).map((h) => h.item)
    : current
      ? orderBayItems(current.items, prefs, now)
      : [];

  const [places, setPlaces] = useState<{ title: string; url: string }[]>([]);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setPlaces([]);
      return;
    }
    let live = true;
    const t = window.setTimeout(() => {
      void import("@/lib/link-cubby")
        .then((m) => m.searchKnapsackPlaces({ data: { q } }))
        .then((rows) => {
          if (live) setPlaces(rows);
        })
        .catch(() => {});
    }, 180);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [query]);
  const savedUrls = new Set(items.map((i) => i.url));
  const extra = places.filter((p) => !savedUrls.has(p.url));

  const pos = useMemo(() => {
    const p = lastPointer();
    const vw = typeof window === "undefined" ? 1200 : window.innerWidth;
    const vh = typeof window === "undefined" ? 800 : window.innerHeight;
    const trayW = 300;
    const x = Math.min(Math.max(8, (p?.x ?? vw / 2) - SIZE / 2), vw - SIZE - trayW - 16);
    const y = Math.min(Math.max(8, (p?.y ?? vh / 2) - SIZE / 2), vh - SIZE - 8);
    return { x: Math.max(8, x), y };
  }, []);

  useEffect(() => {
    playKnapsack("open", prefs.muted);
    rootRef.current?.focus();
    void syncSaucerPrefs().then(setPrefs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!closing) return;
    playKnapsack("close", prefs.muted);
    const t = window.setTimeout(onClosed, reduced ? 0 : 160);
    return () => window.clearTimeout(t);
  }, [closing, reduced, onClosed, prefs.muted]);

  const save = (next: typeof prefs) => {
    setPrefs(next);
    writeSaucerPrefs(next);
  };
  const openItem = (it: StoredItem, newTab = false) => {
    if (it.access && it.access !== "open") return;
    save(recordUse(prefs, it.id, Date.now()));
    playKnapsack("pull", prefs.muted);
    const file = planFileOpen(it);
    if (file?.request) {
      void import("@/lib/office-open")
        .then((m) => m.requestOfficeOpen(file.request!.kind, file.request!.docId, file.request!.name))
        .catch(() => {})
        .finally(() => {
          if (newTab) window.open(file.href, "_blank", "noopener");
          else window.location.assign(file.href);
          cubby.close();
        });
      return;
    }
    const plan = planScreenSet(it, WINDOWS_LOGINS);
    if (plan) {
      if (plan.unavailable.length) cubby.toast(`${plan.unavailable.length} Windows pane needs another Windows login; the rest opened`);
      if (newTab) window.open(plan.href, "_blank", "noopener");
      else window.location.assign(plan.href);
      cubby.close();
      return;
    }
    if (newTab) window.open(it.url, "_blank", "noopener");
    else cubby.openLink(it as LinkCubbyItem);
    cubby.close();
  };

  const splitPanes = typeof location === "undefined" ? [] : readSplitParams(location.search);
  const saveScreenSet = () => {
    if (!splitPanes.length) return;
    const id = current?.id ?? cubby.lastDrawerId;
    if (!id) return;
    const entries: (string | null)[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith("crok-page-split:")) entries.push(localStorage.getItem(k));
      }
    } catch {
      /* no storage: no pins */
    }
    const main = `${location.pathname}${location.search}`.replace(/([?&])split=[^&]*/g, "$1").replace(/[?&]$/, "");
    const set = captureScreenSet(main, splitPanes, livePanePins(entries, splitPanes));
    const title = `${document.title.replace(/\s*-\s*CROK$/, "") || "Screen"} + ${splitPanes.length}`;
    if (cubby.addLink(id, { title, url: set.url, type: "page", kind: "screenset", panes: set.panes, pins: set.pins })) {
      playKnapsack("drop", prefs.muted);
      cubby.toast("Screen set saved");
    }
  };

  const onKey = (e: ReactKeyboardEvent) => {
    const inSearch = e.target === searchRef.current;
    if (e.key === "Escape") {
      e.preventDefault();
      if (query) setQuery("");
      else cubby.close();
      return;
    }
    if (!inSearch && /^[1-6]$/.test(e.key)) {
      setBay(Number(e.key) - 1);
      setCursor(0);
      return;
    }
    if (!inSearch && e.key === "/") {
      e.preventDefault();
      searchRef.current?.focus();
      return;
    }
    if (!inSearch && (e.key === "s" || e.key === "S")) {
      e.preventDefault();
      if (cubby.addCurrentPage(current?.id)) playKnapsack("drop", prefs.muted);
      return;
    }
    if (!inSearch && (e.key === "w" || e.key === "W")) {
      e.preventDefault();
      saveScreenSet();
      return;
    }
    if (!inSearch && e.key === "PageDown") {
      e.preventDefault();
      setPage((p) => p + 1);
      return;
    }
    if (!inSearch && e.key === "PageUp") {
      e.preventDefault();
      setPage((p) => p - 1);
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      e.preventDefault();
      setCursor((c) => Math.min(items.length - 1, c + 1));
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      e.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (e.key === "Enter" && items[cursor]) {
      e.preventDefault();
      openItem(items[cursor]!, e.ctrlKey || e.metaKey);
    }
  };

  const onDrop = (bayId: string | undefined, e: React.DragEvent) => {
    e.preventDefault();
    const url = e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain");
    if (!url) return;
    const title = e.dataTransfer.getData("text/x-title") || url;
    const id = bayId ?? current?.id ?? cubby.lastDrawerId;
    if (id && cubby.addLink(id, { title, url: url.startsWith(location.origin) ? url.slice(location.origin.length) : url })) {
      playKnapsack("drop", prefs.muted);
    }
  };

  const style: CSSProperties = mobile ? {} : { left: pos.x, top: pos.y };
  const ui = (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="dialog"
      aria-label="Knapsack"
      data-testid="knapsack-saucer"
      className={`ksk-root${mobile ? " ksk-mobile" : ""}${lite ? " ksk-lite" : ""}${reduced ? " ksk-still" : ""}${closing ? " ksk-closing" : ""}`}
      onKeyDown={onKey}
    >
      <div className="ksk-scrim" onClick={() => cubby.close()} />
      <div className="ksk-craft-wrap" style={style}>
        <svg className="ksk-craft" viewBox="0 0 560 560" width={mobile ? 240 : SIZE} height={mobile ? 240 : SIZE} aria-hidden="true">
          <defs>
            <linearGradient id="ksk-rim" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="var(--ksk-rim-a)" />
              <stop offset=".35" stopColor="var(--ksk-rim-b)" />
              <stop offset=".6" stopColor="var(--ksk-rim-a)" />
              <stop offset="1" stopColor="var(--ksk-rim-c)" />
            </linearGradient>
            <radialGradient id="ksk-face" cx="45%" cy="35%" r="75%">
              <stop offset="0" stopColor="var(--ksk-face-a)" />
              <stop offset=".6" stopColor="var(--ksk-face-b)" />
              <stop offset="1" stopColor="var(--ksk-face-c)" />
            </radialGradient>
            <radialGradient id="ksk-dome" cx="38%" cy="30%" r="80%">
              <stop offset="0" stopColor="#8fa9c4" />
              <stop offset=".35" stopColor="#2d3d54" />
              <stop offset="1" stopColor="#0a1322" />
            </radialGradient>
            {!lite && (
              <filter id="ksk-glow" x="-30%" y="-30%" width="160%" height="160%">
                <feGaussianBlur stdDeviation="7" result="b" />
                <feMerge>
                  <feMergeNode in="b" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            )}
          </defs>
          <circle cx="280" cy="280" r="272" fill="url(#ksk-rim)" stroke="#fff" strokeOpacity=".7" strokeWidth="2" />
          <circle cx="280" cy="280" r="252" fill="url(#ksk-face)" stroke="#6d788c" strokeOpacity=".55" strokeWidth="2" />
          {Array.from({ length: 24 }, (_, i) => {
            const [x, y] = pt(262, i * 15);
            return <circle key={i} className="ksk-light" style={{ animationDelay: `${i * 60}ms` }} cx={x} cy={y} r="3.2" fill="#fffdf2" filter={lite ? undefined : "url(#ksk-glow)"} />;
          })}
          {Array.from({ length: 6 }, (_, i) => {
            const d = shown.bays[i];
            const on = i === bay && !query;
            const [cx, cy] = pt(162, i * 60);
            const out = on ? 12 : 0;
            const ox = out * Math.cos(((i * 60 - 90) * Math.PI) / 180);
            const oy = out * Math.sin(((i * 60 - 90) * Math.PI) / 180);
            return (
              <g
                key={i}
                className="ksk-bay"
                transform={`translate(${ox} ${oy}) translate(${cx} ${cy}) rotate(${i * 60})`}
                onClick={() => {
                  setBay(i);
                  setCursor(0);
                  setQuery("");
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => onDrop(d?.id, e)}
                opacity={d ? 1 : 0.35}
              >
                <rect x="-70" y="-56" width="140" height="112" rx="44" fill={BAY_COLORS[i]} fillOpacity=".88" stroke="#fff" strokeOpacity={on ? 1 : 0.75} strokeWidth={on ? 4 : 2.5} filter={on && !lite ? "url(#ksk-glow)" : undefined} />
                <ellipse cx="-14" cy="-30" rx="38" ry="12" fill="#fff" opacity=".4" />
              </g>
            );
          })}
          <g
            className="ksk-hub"
            onClick={() => setPage((p) => p + 1)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.stopPropagation();
                setPage((p) => p + 1);
              }
            }}
            role="button"
            tabIndex={0}
            aria-label="Next six bays (Page Down)"
          >
            <circle cx="280" cy="280" r="104" fill="url(#ksk-rim)" />
            <circle cx="280" cy="280" r="92" fill="var(--ksk-hub-ring)" />
            <circle cx="280" cy="280" r="84" fill="url(#ksk-dome)" stroke="#dce6f2" strokeOpacity=".7" strokeWidth="2" />
            <path d="M222 252 A66 66 0 0 1 300 214" stroke="#fff" strokeOpacity=".55" strokeWidth="6" fill="none" strokeLinecap="round" />
            {shown.pages > 1 && (
              <text x="280" y="300" textAnchor="middle" fill="#ffe3b0" fontSize="34" fontWeight="600">
                {shown.page + 1}/{shown.pages}
              </text>
            )}
          </g>
        </svg>
        <div className="ksk-labels" aria-hidden="true">
          {shown.bays.map((d, i) => {
            const [x, y] = pt(162, i * 60);
            const k = (mobile ? 240 : SIZE) / 560;
            return (
              <span key={d.id} className="ksk-lab" style={{ left: x * k, top: y * k }}>
                <b>{i + 1}</b>
                {d.name}
              </span>
            );
          })}
        </div>
      </div>
      <div className="ksk-tray" style={mobile ? {} : { left: pos.x + SIZE + 8, top: pos.y }} onDragOver={(e) => e.preventDefault()} onDrop={(e) => onDrop(current?.id, e)}>
        <input
          ref={searchRef}
          className="ksk-search"
          placeholder="Search your Knapsack"
          aria-label="Search your Knapsack"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(0);
          }}
        />
        <div className="ksk-tray-head">{query ? "Matches" : (current?.name ?? "Empty bay")}</div>
        <ul className="ksk-items" role="listbox" aria-label="Knapsack items">
          {items.length === 0 && extra.length === 0 && <li className="ksk-empty">Press S to save this page, or drag a link here.</li>}
          {items.map((it, i) => {
            const locked = Boolean(it.access && it.access !== "open");
            const kind = locked ? "locked" : KIND_LABEL[itemKind(it)];
            return (
              <li
                key={it.id}
                role="option"
                aria-selected={i === cursor}
                className={`ksk-item${i === cursor ? " is-sel" : ""}${locked ? " is-lock" : ""}`}
                onClick={(e) => openItem(it, e.ctrlKey || e.metaKey)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  save(togglePin(prefs, it.id));
                }}
                title={locked ? "No access" : "Click to open. Right-click to pin."}
              >
                {prefs.pins.includes(it.id) && <span className="ksk-pin" aria-label="Pinned">★</span>}
                <span className="ksk-badge">{kind}</span>
                <span className="ksk-title">{it.title}</span>
                {it.panes && <small>{it.panes.length + 1} panes</small>}
              </li>
            );
          })}
          {query && extra.length > 0 && <li className="ksk-sub">In CROK</li>}
          {query &&
            extra.map((p) => (
              <li
                key={p.url}
                role="option"
                aria-selected={false}
                className="ksk-item"
                onClick={(e) => {
                  playKnapsack("pull", prefs.muted);
                  if (e.ctrlKey || e.metaKey) window.open(p.url, "_blank", "noopener");
                  else window.location.assign(p.url);
                  cubby.close();
                }}
              >
                <span className="ksk-badge">place</span>
                <span className="ksk-title">{p.title}</span>
              </li>
            ))}
        </ul>
        {splitPanes.length > 0 && (
          <button type="button" className="ksk-setbtn" onClick={saveScreenSet} data-testid="knapsack-save-set">
            Save this screen set (W)
          </button>
        )}
        <label className="ksk-mute">
          <input type="checkbox" checked={prefs.muted} onChange={(e) => save({ ...prefs, muted: e.target.checked })} /> Mute sounds
        </label>
      </div>
    </div>
  );
  return typeof document === "undefined" ? null : createPortal(ui, document.body);
}
