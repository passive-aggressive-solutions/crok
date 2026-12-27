/**
 * Drawing markup in the Vault viewer: tools, a mark layer over the drawing, the mark list, and Submit.
 * Marks are kept in drawing coordinates and point at a DXF entity handle. The drawing file is never changed.
 * Every mark has its own shape, line style, and printed label. The list says the same in words.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ContextMenu, type ContextMenuItem } from "@/components/ui/context-menu";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  getMarkupStatus,
  openMarkupDraftFile,
  removeMarkupMarkFile,
  saveMarkupMarkFile,
  submitMarkupRequestFile,
} from "@/lib/engineering/api";
import {
  buildPickIndex,
  growBox,
  markAtScreen,
  markLabel,
  MARK_KINDS,
  MARK_STYLE,
  paintMarks,
  pickEntry,
  rectPoints,
  type Box,
  type MarkInput,
  type MarkKind,
  type MarkView,
  type PickEntry,
  type Pt,
  type ViewProjector,
} from "@/lib/engineering/markup-shapes";

export type MarkupFailure = { ok: false; message: string };
export type MarkupStore = {
  status: () => Promise<{ enabled: boolean }>;
  open: (drawingId: string, revisionId: string) => Promise<{ ok: true; request: { id: string; status: string }; marks: MarkView[] } | MarkupFailure>;
  save: (requestId: string, markId: string | null, mark: MarkInput | { payload: MarkInput["payload"] }) => Promise<{ ok: true; mark: MarkView } | MarkupFailure>;
  remove: (requestId: string, markId: string) => Promise<{ ok: true } | MarkupFailure>;
  submit: (requestId: string, title: string) => Promise<{ ok: true; marks: number } | MarkupFailure>;
};

const NOT_AVAILABLE = "Markup is not available.";

function failure(result: unknown): MarkupFailure {
  const message = (result as { message?: string } | null)?.message;
  return { ok: false, message: typeof message === "string" && message ? message : NOT_AVAILABLE };
}

/** The signed-in server calls. An unknown-path answer reads as not available. */
export const serverMarkupStore: MarkupStore = {
  status: async () => {
    try {
      return await getMarkupStatus();
    } catch {
      return { enabled: false };
    }
  },
  open: async (drawingId, revisionId) => {
    const r = (await openMarkupDraftFile({ data: { drawingId, revisionId } })) as { ok?: boolean; request?: { id: string; status: string }; marks?: MarkView[] };
    return r.ok && r.request ? { ok: true, request: r.request, marks: r.marks ?? [] } : failure(r);
  },
  save: async (requestId, markId, mark) => {
    const r = (await saveMarkupMarkFile({ data: { requestId, markId: markId ?? undefined, mark: mark as Record<string, unknown> } })) as { ok?: boolean; mark?: MarkView };
    return r.ok && r.mark ? { ok: true, mark: r.mark } : failure(r);
  },
  remove: async (requestId, markId) => {
    const r = (await removeMarkupMarkFile({ data: { requestId, markId } })) as { ok?: boolean };
    return r.ok ? { ok: true } : failure(r);
  },
  submit: async (requestId, title) => {
    const r = (await submitMarkupRequestFile({ data: { requestId, title } })) as { ok?: boolean; marks?: number };
    return r.ok ? { ok: true, marks: r.marks ?? 0 } : failure(r);
  },
};

type Tool = "pan" | "select" | MarkKind;
type DialogState =
  | { type: "text"; entry: PickEntry }
  | { type: "note"; at: Pt; to: Pt | null }
  | { type: "cloud"; points: Pt[] }
  | { type: "edit"; mark: MarkView }
  | { type: "submit" };

const TOOLS: { id: Tool; label: string; hint: string }[] = [
  { id: "pan", label: "Pan", hint: "Drag to pan, wheel to zoom" },
  { id: "select", label: "Select", hint: "Click a mark. Right-click for its menu" },
  { id: "change_text", label: "Change text", hint: "Click a piece of text, then type the new text" },
  { id: "delete", label: "Delete", hint: "Click an item to mark it for removal" },
  { id: "note", label: "Note", hint: "Click to place a note, or drag from an item to where the note goes" },
  { id: "cloud", label: "Cloud", hint: "Drag a rectangle around the area that changes" },
];

const APPLY_WORDS = {
  auto: "Applied automatically after approval",
  assisted: "Applied after the reviewer confirms a warning",
  manual: "The CAD group does this by hand",
} as const;

/** Small line samples for the legend. Same dash and width as the marks. */
function LegendSample({ kind }: { kind: MarkKind }) {
  const style = MARK_STYLE[kind];
  return (
    <svg width="44" height="16" viewBox="0 0 44 16" aria-hidden="true" className="shrink-0 rounded-sm border border-border bg-white">
      {kind === "cloud" ? (
        <path d="M2 11 q3 -8 6 0 q3 -8 6 0 q3 -8 6 0 q3 -8 6 0 q3 -8 6 0 q3 -8 6 0" fill="none" stroke="#111" strokeWidth="2.2" />
      ) : kind === "change_text" ? (
        <>
          <path d="M6 3 H2 V13 H6 M38 3 H42 V13 H38" fill="none" stroke="#111" strokeWidth="2" />
          <path d="M2 14 H42" stroke="#111" strokeWidth="2" />
        </>
      ) : kind === "delete" ? (
        <>
          <rect x="3" y="2" width="38" height="12" fill="none" stroke="#111" strokeWidth="2" strokeDasharray="6 3" />
          <path d="M3 2 L41 14 M41 2 L3 14" stroke="#111" strokeWidth="1.2" />
        </>
      ) : (
        <>
          <path d="M3 2 H33 V10 H12 L5 15 L7 10 H3 Z" fill="#fff" stroke="#111" strokeWidth="1.5" />
          <path d="M33 6 H43" stroke="#111" strokeWidth="1.5" strokeDasharray="2 3" />
        </>
      )}
      <title>{style.look}</title>
    </svg>
  );
}

export function MarkupLegend() {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs" aria-label="Mark shapes" data-testid="markup-legend">
      {MARK_KINDS.map((kind) => (
        <li key={kind} className="flex items-center gap-1.5">
          <LegendSample kind={kind} />
          <span>
            <span className="font-semibold">{MARK_STYLE[kind].label}</span>: {MARK_STYLE[kind].look}
          </span>
        </li>
      ))}
    </ul>
  );
}

function countsText(marks: readonly MarkView[]): string {
  const parts = MARK_KINDS.map((kind) => [kind, marks.filter((m) => m.kind === kind).length] as const)
    .filter(([, n]) => n > 0)
    .map(([kind, n]) => `${n} ${MARK_STYLE[kind].label.toLowerCase()}`);
  return parts.join(", ") || "no marks";
}

export function MarkupSurface({
  drawingId,
  revisionId,
  dxfText,
  getProjector,
  hiddenLayers,
  store = serverMarkupStore,
  viewportHeight,
  children,
}: {
  drawingId: string;
  revisionId: string;
  dxfText: string | null;
  getProjector: () => ViewProjector | null;
  hiddenLayers: ReadonlySet<string>;
  store?: MarkupStore;
  /** Pixel height of the drawing view. When omitted, the previous fixed height is used. */
  viewportHeight?: number;
  children: ReactNode;
}) {
  const [enabled, setEnabled] = useState(false);
  const [on, setOn] = useState(false);
  const [tool, setTool] = useState<Tool>("select");
  const [request, setRequest] = useState<{ id: string; status: string } | null>(null);
  const [marks, setMarks] = useState<MarkView[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const wrap = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const live = useRef({ marks, selected, hover: null as Box | null, pending: null as { a: Pt; b: Pt } | null, version: 0 });
  live.current.marks = marks;
  live.current.selected = selected;
  const drag = useRef<{ x: number; y: number; world: Pt } | null>(null);

  useEffect(() => {
    let dead = false;
    void store.status().then((s) => {
      if (!dead) setEnabled(s.enabled);
    });
    return () => {
      dead = true;
    };
  }, [store, drawingId]);

  const index = useMemo<PickEntry[]>(() => (on && dxfText ? buildPickIndex(dxfText) : []), [on, dxfText]);

  const draft = request?.status === "draft";

  async function turnOn() {
    setOn(true);
    setNote("");
    setBusy(true);
    try {
      const r = await store.open(drawingId, revisionId);
      if (r.ok) {
        setRequest(r.request);
        setMarks(r.marks);
      } else {
        setRequest(null);
        setMarks([]);
        setNote(r.message);
      }
    } catch {
      setNote("Could not open markup.");
    } finally {
      setBusy(false);
    }
  }

  function turnOff() {
    setOn(false);
    setDialog(null);
    setMenu(null);
    setSelected(null);
    live.current.hover = null;
    live.current.pending = null;
  }

  // Paint the mark layer. It follows the viewer by watching where two drawing points land on the canvas.
  useEffect(() => {
    if (!on) return;
    let frame = 0;
    let last = "";
    const loop = () => {
      frame = requestAnimationFrame(loop);
      const canvas = overlay.current;
      const box = wrap.current;
      const view = getProjector();
      if (!canvas || !box || !view) return;
      const w = box.clientWidth;
      const h = box.clientHeight;
      const a = view.toScreen(0, 0);
      const b = view.toScreen(1000, 1000);
      const s = live.current;
      const sig = `${w}x${h}|${a.x.toFixed(2)},${a.y.toFixed(2)}|${b.x.toFixed(2)},${b.y.toFixed(2)}|${s.marks.length}:${s.version}|${s.selected}|${JSON.stringify(s.hover)}|${JSON.stringify(s.pending)}`;
      if (sig === last) return;
      last = sig;
      const ratio = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
        canvas.width = Math.round(w * ratio);
        canvas.height = Math.round(h * ratio);
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, w, h);
      paintMarks(ctx, s.marks, view, { selectedId: s.selected, hoverBox: s.hover, pendingRect: s.pending });
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [on, getProjector]);

  // The wheel still zooms the drawing while a mark tool holds the pointer.
  useEffect(() => {
    const canvas = overlay.current;
    if (!on || !canvas) return;
    const pass = (event: WheelEvent) => {
      const under = wrap.current?.querySelector("canvas:not([data-markup-layer])");
      if (!under) return;
      event.preventDefault();
      under.dispatchEvent(new WheelEvent("wheel", event));
    };
    canvas.addEventListener("wheel", pass, { passive: false });
    return () => canvas.removeEventListener("wheel", pass);
  }, [on, tool]);

  const pxToWorld = useCallback(
    (view: ViewProjector, px: number) => {
      const a = view.toWorld(0, 0);
      const b = view.toWorld(px, 0);
      return Math.hypot(b.x - a.x, b.y - a.y);
    },
    [],
  );

  const pointOf = (event: { clientX: number; clientY: number }) => {
    const rect = overlay.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  async function saveNew(input: MarkInput) {
    if (!request) return;
    setBusy(true);
    try {
      const r = await store.save(request.id, null, input);
      if (r.ok) {
        setMarks((list) => [...list, r.mark]);
        setSelected(r.mark.id);
        setNote(`Added ${markLabel(r.mark)}.`);
      } else setNote(r.message);
    } catch {
      setNote("Could not save the mark.");
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(mark: MarkView, payload: MarkInput["payload"]) {
    if (!request) return;
    setBusy(true);
    try {
      const r = await store.save(request.id, mark.id, { payload });
      if (r.ok) {
        setMarks((list) => list.map((m) => (m.id === mark.id ? r.mark : m)));
        setNote(`Updated ${markLabel(r.mark)}.`);
      } else setNote(r.message);
    } catch {
      setNote("Could not save the mark.");
    } finally {
      setBusy(false);
    }
  }

  async function removeMark(mark: MarkView) {
    if (!request) return;
    setBusy(true);
    try {
      const r = await store.remove(request.id, mark.id);
      if (r.ok) {
        setMarks((list) => list.filter((m) => m.id !== mark.id));
        setSelected((id) => (id === mark.id ? null : id));
        setNote(`Removed #${mark.seq}.`);
      } else setNote(r.message);
    } catch {
      setNote("Could not remove the mark.");
    } finally {
      setBusy(false);
    }
  }

  function markEntity(entry: PickEntry, kind: "delete") {
    void saveNew({
      kind,
      handle: entry.handle,
      entityType: entry.type,
      entityLayer: entry.layer,
      fingerprint: entry.fingerprint,
      geometry: { box: entry.box },
      payload: {},
    });
  }

  function onPointerDown(event: React.PointerEvent<HTMLCanvasElement>) {
    if (event.button !== 0) return;
    const view = getProjector();
    if (!view) return;
    const p = pointOf(event);
    drag.current = { x: p.x, y: p.y, world: view.toWorld(p.x, p.y) };
    overlay.current?.setPointerCapture?.(event.pointerId);
  }

  function onPointerMove(event: React.PointerEvent<HTMLCanvasElement>) {
    const view = getProjector();
    if (!view) return;
    const p = pointOf(event);
    const d = drag.current;
    if (d) {
      if (tool === "cloud" || tool === "note") {
        live.current.pending = tool === "cloud" ? { a: d.world, b: view.toWorld(p.x, p.y) } : null;
        live.current.version += 1;
      }
      return;
    }
    if ((tool === "change_text" || tool === "delete") && draft) {
      const at = view.toWorld(p.x, p.y);
      const hit = pickEntry(index, at.x, at.y, pxToWorld(view, 8), tool === "change_text" ? "text" : "any", hiddenLayers);
      const next = hit ? growBox(hit.box, pxToWorld(view, 2)) : null;
      if (JSON.stringify(next) !== JSON.stringify(live.current.hover)) live.current.hover = next;
    } else if (live.current.hover) live.current.hover = null;
  }

  function onPointerUp(event: React.PointerEvent<HTMLCanvasElement>) {
    const d = drag.current;
    drag.current = null;
    live.current.pending = null;
    live.current.version += 1;
    const view = getProjector();
    if (!d || !view) return;
    const p = pointOf(event);
    const moved = Math.hypot(p.x - d.x, p.y - d.y);
    const world = view.toWorld(p.x, p.y);
    if (tool === "select") {
      setSelected(markAtScreen(marks, view, p.x, p.y)?.id ?? null);
      return;
    }
    if (!draft) {
      setNote(request ? "This request was already submitted." : note);
      return;
    }
    const tol = pxToWorld(view, 8);
    if (tool === "change_text") {
      const hit = pickEntry(index, world.x, world.y, tol, "text", hiddenLayers);
      if (hit) setDialog({ type: "text", entry: hit });
      else setNote("Click on a piece of text.");
    } else if (tool === "delete") {
      const hit = pickEntry(index, world.x, world.y, tol, "any", hiddenLayers);
      if (hit) markEntity(hit, "delete");
      else setNote("Click on a drawing item to mark it for removal.");
    } else if (tool === "note") {
      setDialog(moved > 10 ? { type: "note", at: world, to: d.world } : { type: "note", at: world, to: null });
    } else if (tool === "cloud") {
      if (moved < 10) setNote("Drag a rectangle around the area.");
      else setDialog({ type: "cloud", points: rectPoints(d.world, world) });
    }
  }

  function onContextMenu(event: React.MouseEvent<HTMLCanvasElement>) {
    event.preventDefault();
    const view = getProjector();
    if (!view) return;
    const p = pointOf(event);
    const mark = markAtScreen(marks, view, p.x, p.y);
    const world = view.toWorld(p.x, p.y);
    const tol = pxToWorld(view, 8);
    const items: ContextMenuItem[] = [];
    if (mark) {
      setSelected(mark.id);
      items.push(
        { id: "edit", label: "Edit mark", hidden: !draft || mark.kind === "delete", onSelect: () => setDialog({ type: "edit", mark }) },
        { id: "remove", label: "Remove mark", hidden: !draft, onSelect: () => void removeMark(mark) },
      );
    } else {
      const text = pickEntry(index, world.x, world.y, tol, "text", hiddenLayers);
      const any = pickEntry(index, world.x, world.y, tol, "any", hiddenLayers);
      items.push(
        { id: "change", label: "Change text…", hidden: !draft || !text, onSelect: () => text && setDialog({ type: "text", entry: text }) },
        { id: "delete", label: "Mark for delete", hidden: !draft || !any, onSelect: () => any && markEntity(any, "delete") },
        { id: "note", label: "Add note here…", hidden: !draft, onSelect: () => setDialog({ type: "note", at: world, to: null }) },
      );
    }
    if (items.every((item) => item.hidden)) return;
    setMenu({ x: event.clientX, y: event.clientY, items });
  }

  async function doSubmit(title: string) {
    if (!request) return;
    setBusy(true);
    try {
      const r = await store.submit(request.id, title);
      if (r.ok) {
        setDialog(null);
        setNote(`Request sent to the CAD group with ${r.marks} mark${r.marks === 1 ? "" : "s"}. Your drawing file was not changed.`);
        const next = await store.open(drawingId, revisionId);
        if (next.ok) {
          setRequest(next.request);
          setMarks(next.marks);
          setSelected(null);
        }
      } else {
        setDialog(null);
        setNote(r.message);
      }
    } catch {
      setNote("Could not submit.");
    } finally {
      setBusy(false);
    }
  }

  const canvasLive = on && tool !== "pan";
  const toolHint = TOOLS.find((t) => t.id === tool)?.hint ?? "";

  return (
    <div className="flex flex-col gap-2" data-testid="markup-surface">
      {enabled ? (
        <div className="flex flex-wrap items-center gap-2" data-testid="markup-toolbar">
          <Button
            type="button"
            size="sm"
            variant={on ? "primary" : "secondary"}
            aria-pressed={on}
            data-testid="markup-toggle"
            onClick={() => (on ? turnOff() : void turnOn())}
          >
            {on ? "Markup: On" : "Markup: Off"}
          </Button>
          {on ? (
            <>
              <div role="toolbar" aria-label="Markup tools" className="flex flex-wrap items-center gap-1">
                {TOOLS.map((t) => (
                  <Button
                    key={t.id}
                    type="button"
                    size="sm"
                    variant="secondary"
                    aria-pressed={tool === t.id}
                    disabled={t.id !== "pan" && t.id !== "select" && !draft}
                    title={t.hint}
                    data-testid={`markup-tool-${t.id}`}
                    className={tool === t.id ? "border-2 border-fg font-bold underline underline-offset-4" : ""}
                    onClick={() => setTool(t.id)}
                  >
                    {tool === t.id ? `● ${t.label}` : t.label}
                  </Button>
                ))}
              </div>
              <Button
                type="button"
                size="sm"
                variant="primary"
                disabled={!draft || marks.length === 0 || busy}
                data-testid="markup-submit"
                onClick={() => setDialog({ type: "submit" })}
              >
                Submit to the CAD group ({marks.length})
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
      {on ? <MarkupLegend /> : null}
      <div ref={wrap} className={`relative w-full ${viewportHeight ? "" : on ? "h-[30rem]" : "h-80"}`} style={viewportHeight ? { height: viewportHeight } : undefined}>
        {children}
        {on ? (
          <canvas
            ref={overlay}
            data-markup-layer=""
            data-testid="markup-layer"
            aria-label="Markup layer"
            className="absolute inset-0 h-full w-full"
            style={{ pointerEvents: canvasLive ? "auto" : "none", cursor: tool === "select" ? "default" : "crosshair", touchAction: "none" }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onContextMenu={onContextMenu}
          />
        ) : null}
      </div>
      {on ? (
        <div className="flex flex-col gap-2" data-testid="markup-panel">
          <p className="text-xs text-muted">{toolHint}</p>
          <p className="min-h-5 text-sm" role="status" aria-live="polite" data-testid="markup-note">
            {note}
          </p>
          <ol className="flex flex-col gap-1" aria-label="Marks on this drawing" data-testid="markup-list">
            {marks.length === 0 ? <li className="text-sm text-muted">No marks yet. Pick a tool and click the drawing.</li> : null}
            {marks.map((m) => (
              <li
                key={m.id}
                className={`flex flex-wrap items-center gap-2 border-l-4 px-2 py-1 text-sm ${m.id === selected ? "border-fg bg-raised font-semibold" : "border-border"}`}
              >
                <button type="button" className="flex flex-wrap items-center gap-2 text-left" onClick={() => setSelected(m.id)}>
                  <span className="inline-flex size-5 items-center justify-center border border-fg text-[10px] font-bold" aria-hidden="true">
                    {MARK_STYLE[m.kind].badge}
                  </span>
                  <span>{markLabel(m)}</span>
                </button>
                <span className="text-xs text-muted">{APPLY_WORDS[m.applyClass]}</span>
                {draft ? (
                  <span className="ml-auto flex gap-1">
                    {m.kind !== "delete" ? (
                      <Button type="button" size="sm" variant="ghost" onClick={() => setDialog({ type: "edit", mark: m })}>
                        Edit
                      </Button>
                    ) : null}
                    <Button type="button" size="sm" variant="ghost" onClick={() => void removeMark(m)}>
                      Remove
                    </Button>
                  </span>
                ) : null}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} testId="markup-menu" /> : null}
      {dialog?.type === "text" ? (
        <TextDialog
          entry={dialog.entry}
          onCancel={() => setDialog(null)}
          onSave={(newText) => {
            const e = dialog.entry;
            setDialog(null);
            void saveNew({
              kind: "change_text",
              handle: e.handle,
              entityType: e.type,
              entityLayer: e.layer,
              fingerprint: e.fingerprint,
              geometry: { box: e.box },
              payload: { oldText: e.text ?? "", newText },
            });
          }}
        />
      ) : null}
      {dialog?.type === "note" ? (
        <NoteDialog
          title="Add note"
          initial={{ text: "", placeInDrawing: false }}
          onCancel={() => setDialog(null)}
          onSave={(text, placeInDrawing) => {
            const d = dialog;
            setDialog(null);
            void saveNew({
              kind: "note",
              handle: null,
              entityType: null,
              entityLayer: null,
              fingerprint: null,
              geometry: d.to ? { at: d.at, to: d.to } : { at: d.at },
              payload: { text, placeInDrawing },
            });
          }}
        />
      ) : null}
      {dialog?.type === "cloud" ? (
        <CloudDialog
          initial={{ tag: "", text: "" }}
          onCancel={() => setDialog(null)}
          onSave={(tag, text) => {
            const d = dialog;
            setDialog(null);
            void saveNew({
              kind: "cloud",
              handle: null,
              entityType: null,
              entityLayer: null,
              fingerprint: null,
              geometry: { points: d.points },
              payload: { tag, text },
            });
          }}
        />
      ) : null}
      {dialog?.type === "edit" && dialog.mark.kind === "change_text" ? (
        <TextDialog
          entry={null}
          oldText={dialog.mark.payload.oldText ?? ""}
          initial={dialog.mark.payload.newText ?? ""}
          onCancel={() => setDialog(null)}
          onSave={(newText) => {
            const m = dialog.mark;
            setDialog(null);
            void saveEdit(m, { newText });
          }}
        />
      ) : null}
      {dialog?.type === "edit" && dialog.mark.kind === "note" ? (
        <NoteDialog
          title="Edit note"
          initial={{ text: dialog.mark.payload.text ?? "", placeInDrawing: dialog.mark.payload.placeInDrawing === true }}
          onCancel={() => setDialog(null)}
          onSave={(text, placeInDrawing) => {
            const m = dialog.mark;
            setDialog(null);
            void saveEdit(m, { text, placeInDrawing });
          }}
        />
      ) : null}
      {dialog?.type === "edit" && dialog.mark.kind === "cloud" ? (
        <CloudDialog
          initial={{ tag: dialog.mark.payload.tag ?? "", text: dialog.mark.payload.text ?? "" }}
          onCancel={() => setDialog(null)}
          onSave={(tag, text) => {
            const m = dialog.mark;
            setDialog(null);
            void saveEdit(m, { tag, text });
          }}
        />
      ) : null}
      {dialog?.type === "submit" ? (
        <SubmitDialog summary={countsText(marks)} busy={busy} onCancel={() => setDialog(null)} onSubmit={(title) => void doSubmit(title)} />
      ) : null}
    </div>
  );
}

function Actions({ onCancel, saveLabel, disabled }: { onCancel: () => void; saveLabel: string; disabled?: boolean }) {
  return (
    <div className="flex justify-end gap-2">
      <Button type="button" size="sm" variant="secondary" onClick={onCancel}>
        Cancel
      </Button>
      <Button type="submit" size="sm" disabled={disabled}>
        {saveLabel}
      </Button>
    </div>
  );
}

function TextDialog({
  entry,
  oldText,
  initial,
  onCancel,
  onSave,
}: {
  entry: PickEntry | null;
  oldText?: string;
  initial?: string;
  onCancel: () => void;
  onSave: (newText: string) => void;
}) {
  const was = entry?.text ?? oldText ?? "";
  const [value, setValue] = useState(initial ?? was);
  const same = value.trim() === was.trim() || value.trim() === "";
  return (
    <Dialog label="Change text" onClose={onCancel}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!same) onSave(value.trim());
        }}
      >
        <p className="font-semibold">Change text</p>
        <p className="text-xs text-muted">
          Now: <span className="break-all text-fg">{was || "(empty)"}</span>
        </p>
        <label className="flex flex-col gap-1 text-xs text-muted">
          New text
          <Input value={value} maxLength={500} onChange={(event) => setValue(event.target.value)} data-testid="markup-text-input" />
        </label>
        <Actions onCancel={onCancel} saveLabel="Save mark" disabled={same} />
      </form>
    </Dialog>
  );
}

function NoteDialog({
  title,
  initial,
  onCancel,
  onSave,
}: {
  title: string;
  initial: { text: string; placeInDrawing: boolean };
  onCancel: () => void;
  onSave: (text: string, placeInDrawing: boolean) => void;
}) {
  const [text, setText] = useState(initial.text);
  const [place, setPlace] = useState(initial.placeInDrawing);
  return (
    <Dialog label={title} onClose={onCancel}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) onSave(text.trim(), place);
        }}
      >
        <p className="font-semibold">{title}</p>
        <label className="flex flex-col gap-1 text-xs text-muted">
          Note
          <Input value={text} maxLength={500} onChange={(event) => setText(event.target.value)} data-testid="markup-note-input" />
        </label>
        <label className="flex h-11 w-fit items-center gap-2 text-sm">
          <input type="checkbox" checked={place} onChange={(event) => setPlace(event.target.checked)} />
          Place this note in the drawing
        </label>
        <p className="text-xs text-muted">Off, the note stays a comment for the CAD group.</p>
        <Actions onCancel={onCancel} saveLabel="Save mark" disabled={!text.trim()} />
      </form>
    </Dialog>
  );
}

function CloudDialog({
  initial,
  onCancel,
  onSave,
}: {
  initial: { tag: string; text: string };
  onCancel: () => void;
  onSave: (tag: string, text: string) => void;
}) {
  const [tag, setTag] = useState(initial.tag);
  const [text, setText] = useState(initial.text);
  return (
    <Dialog label="Revision cloud" onClose={onCancel}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          onSave(tag.trim(), text.trim());
        }}
      >
        <p className="font-semibold">Revision cloud</p>
        <label className="flex w-fit flex-col gap-1 text-xs text-muted">
          Revision tag
          <Input className="w-28" value={tag} maxLength={12} placeholder="R2" onChange={(event) => setTag(event.target.value)} data-testid="markup-cloud-tag" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted">
          What changes here (optional)
          <Input value={text} maxLength={500} onChange={(event) => setText(event.target.value)} data-testid="markup-cloud-text" />
        </label>
        <Actions onCancel={onCancel} saveLabel="Save mark" />
      </form>
    </Dialog>
  );
}

function SubmitDialog({
  summary,
  busy,
  onCancel,
  onSubmit,
}: {
  summary: string;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (title: string) => void;
}) {
  const [title, setTitle] = useState("");
  return (
    <Dialog label="Submit to the CAD group" onClose={onCancel}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit(title);
        }}
      >
        <p className="font-semibold">Submit to the CAD group</p>
        <p className="text-sm">You are sending {summary}. The CAD group reviews them. Your drawing file is not changed.</p>
        <label className="flex flex-col gap-1 text-xs text-muted">
          Short title (optional)
          <Input value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} data-testid="markup-submit-title" />
        </label>
        <Actions onCancel={onCancel} saveLabel={busy ? "Sending…" : "Submit"} disabled={busy} />
      </form>
    </Dialog>
  );
}
