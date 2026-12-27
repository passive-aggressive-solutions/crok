import { useEffect, useRef, useState } from "react";
import { ACCESS_LABEL, openCount } from "@/lib/link-cubby-targets-core";
import { useLinkCubby } from "./context";
import { DRAG_MIME, endItemDrag, startItemDrag } from "./Cabinet";
import { Icon, TYPE_HUE, TypeIcon } from "./icons";
import { guessType, sanitizeUrl } from "./store";
import { ITEM_TYPES, type LinkCubbyDrawer, type LinkCubbyItemType } from "./types";

/** Right-hand glass panel: the open drawer's contents + management controls. */
export function Inspector({ drawer }: { drawer: LinkCubbyDrawer | null }) {
  return (
    <aside className="lcubby-inspector" aria-label="Drawer contents" aria-live="polite">
      {drawer ? <DrawerPanel key={drawer.id} drawer={drawer} /> : <Overview />}
    </aside>
  );
}

function Overview() {
  const cubby = useLinkCubby();
  return (
    <div className="lcubby-panel-body">
      <h3 className="lcubby-panel-title">Pick a drawer</h3>
      <p className="lcubby-muted">Click any drawer to slide it open and see the links inside.</p>
      {cubby.data.drawers.every((d) => d.items.length === 0) ? (
        <p className="lcubby-muted" data-testid="link-cubby-empty">Nothing saved yet. Right-click a page and choose Add this page to Knapsack.</p>
      ) : null}
      <ul className="lcubby-overview">
        {cubby.data.drawers.map((d) => (
          <li key={d.id}>
            <button onClick={() => cubby.setOpenDrawer(d.id)}>
              <span className="lcubby-led" style={{ ["--hue" as string]: d.hue }} />
              <span className="flex-1 truncate text-left">{d.name}</span>
              <span className="lcubby-muted">{openCount(d.items)}</span>
            </button>
          </li>
        ))}
      </ul>
      <button className="lcubby-btn lcubby-btn-wide" onClick={() => cubby.addCurrentPage()}>
        {Icon.bookmarkPlus} Add current page
      </button>
    </div>
  );
}

function DrawerPanel({ drawer }: { drawer: LinkCubbyDrawer }) {
  const cubby = useLinkCubby();
  const [name, setName] = useState(drawer.name);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [type, setType] = useState<LinkCubbyItemType | "auto">("auto");
  const [err, setErr] = useState("");
  const [confirmDel, setConfirmDel] = useState(false);
  const urlRef = useRef<HTMLInputElement>(null);

  useEffect(() => setName(drawer.name), [drawer.name]);
  useEffect(() => {
    if (adding) urlRef.current?.focus();
  }, [adding]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = sanitizeUrl(url);
    if (!clean) {
      setErr("Enter a valid http(s) link, mailto: address or /app/path");
      return;
    }
    cubby.addLink(drawer.id, { title, url: clean, type: type === "auto" ? guessType(clean) : type });
    setTitle("");
    setUrl("");
    setType("auto");
    setErr("");
    setAdding(false);
  };

  return (
    <div className="lcubby-panel-body">
      <div className="lcubby-panel-head">
        <span className="lcubby-led lcubby-led-lg" style={{ ["--hue" as string]: drawer.hue }} />
        <label className="lcubby-rename">
          <span className="sr-only">Rename drawer</span>
          <input
            value={name}
            maxLength={28}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => (name.trim() ? cubby.renameDrawer(drawer.id, name) : setName(drawer.name))}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") {
                e.stopPropagation();
                setName(drawer.name);
                (e.target as HTMLInputElement).blur();
              }
            }}
          />
          <span className="lcubby-rename-icon">{Icon.pencil}</span>
        </label>
        <button className="lcubby-btn lcubby-btn-icon lcubby-btn-sm" onClick={() => cubby.setOpenDrawer(null)} aria-label="Close drawer">
          {Icon.close}
        </button>
      </div>

      <ul className="lcubby-list" onDragOver={(e) => e.preventDefault()}>
        {drawer.items.length === 0 && (
          <li className="lcubby-empty" data-testid="link-cubby-drawer-empty">
            Nothing here yet. Add a link below, or right-click a page and choose Add this page to Knapsack.
          </li>
        )}
        {drawer.items.map((it) => (
          <li
            key={it.id}
            className="lcubby-row"
            data-locked={it.access && it.access !== "open" ? it.access : undefined}
            draggable
            onDragStart={(e) => startItemDrag(e, it.id)}
            onDragEnd={endItemDrag}
            data-mime={DRAG_MIME}
          >
            <span className="lcubby-grip" aria-hidden="true">{Icon.grip}</span>
            <button
              className="lcubby-row-main"
              onClick={() => cubby.openLink(it)}
              title={it.access && it.access !== "open" ? ACCESS_LABEL[it.access] : "Open link"}
              aria-disabled={it.access && it.access !== "open" ? true : undefined}
            >
              <span className="lcubby-chip" style={{ ["--hue" as string]: TYPE_HUE[it.type] }}>
                <TypeIcon type={it.type} />
              </span>
              <span className="min-w-0 flex-1 text-left">
                <span className="lcubby-row-title">
                  {it.title}
                </span>
                <span className="lcubby-row-url">
                  {it.access && it.access !== "open" ? (
                    <>
                      {it.type} · <span className="lcubby-lock-tag" data-testid="link-cubby-lock-label">{ACCESS_LABEL[it.access]}</span>
                    </>
                  ) : (
                    <>
                      {it.type} · {it.url.replace(/^https?:\/\//, "")}
                    </>
                  )}
                </span>
              </span>
              <span className="lcubby-row-ext">{Icon.external}</span>
            </button>
            <select
              className="lcubby-move"
              aria-label={`Move “${it.title}” to another drawer`}
              value=""
              onChange={(e) => e.target.value && cubby.moveItem(it.id, e.target.value)}
            >
              <option value="">Move…</option>
              {cubby.data.drawers
                .filter((d) => d.id !== drawer.id)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
            </select>
            <button className="lcubby-icon-btn" aria-label={`Remove “${it.title}”`} onClick={() => cubby.removeItem(drawer.id, it.id)}>
              {Icon.trash}
            </button>
          </li>
        ))}
      </ul>

      {adding ? (
        <form className="lcubby-form" onSubmit={submit} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setAdding(false))}>
          <input ref={urlRef} className="lcubby-input" placeholder="https://… or /estimates/123" aria-label="Link URL" value={url} onChange={(e) => setUrl(e.target.value)} />
          <input className="lcubby-input" placeholder="Title (optional)" aria-label="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <div className="flex gap-2">
            <select className="lcubby-input flex-1" aria-label="Type" value={type} onChange={(e) => setType(e.target.value as LinkCubbyItemType | "auto")}>
              <option value="auto">Type: auto-detect</option>
              {ITEM_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
            <button type="submit" className="lcubby-btn lcubby-btn-primary">Add</button>
            <button type="button" className="lcubby-btn" onClick={() => setAdding(false)}>Cancel</button>
          </div>
          {err && <p className="lcubby-error" role="alert">{err}</p>}
        </form>
      ) : (
        <div className="lcubby-actions">
          <button className="lcubby-btn lcubby-btn-primary" onClick={() => setAdding(true)}>
            {Icon.plus} Add link
          </button>
          <button className="lcubby-btn" onClick={() => cubby.addCurrentPage(drawer.id)}>
            {Icon.bookmarkPlus} Add this page
          </button>
          <span className="flex-1" />
          {confirmDel ? (
            <button
              className="lcubby-btn lcubby-btn-danger"
              onClick={() => cubby.removeDrawer(drawer.id)}
              onBlur={() => setConfirmDel(false)}
              autoFocus
            >
              Delete {drawer.items.length ? `+ ${drawer.items.length} links` : ""}?
            </button>
          ) : (
            <button className="lcubby-icon-btn" aria-label="Delete drawer" onClick={() => (drawer.items.length ? setConfirmDel(true) : cubby.removeDrawer(drawer.id))}>
              {Icon.trash}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
