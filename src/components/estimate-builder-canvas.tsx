import {
  Background,
  getBezierPath,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { BuilderContextMenu } from "@/components/estimate-builder-menu";
import { placePoint } from "@/lib/estimate-builder-core";
import {
  builderKeyAction,
  copyDragModifier,
  menuEntries,
  placeMenu,
  type MenuAction,
} from "@/lib/estimate-builder-copy";
import {
  EMPTY_FRAME,
  clampToContents,
  contentMinimum,
  isResizeEdge,
  reparentTarget,
  resizeFrame,
  type ResizeEdge,
} from "@/lib/estimate-builder-layout";
import { FRAME_HEAD, FRAME_PAD, shellUnderPoint } from "@/lib/estimate-builder-shell";
import {
  dragTransform,
  followerIds,
  nodeKind,
  paintPlan,
  pointerGesture,
  queueDragPaint,
  refOf,
  type DragClock,
  type DragEdge,
} from "@/lib/estimate-builder-drag";
import {
  applyLockedRects,
  dragPlan,
  emptyPins,
  grabbedFrameId,
  levelIds,
  levelIsPinned,
  nestFrames,
  readPins,
  setLevelPinned,
  stillForCommit,
  togglePin,
  writePins,
  type DragHit,
  type FrameKind,
  type PinFrame,
  type PinState,
  type StillRef,
} from "@/lib/estimate-builder-pin";
import {
  BUILDER_MAX_ZOOM,
  BUILDER_MIN_ZOOM,
  OPEN_ZOOM_MARGIN,
  OPEN_ZOOM_MS,
  OVERVIEW_ZOOM_MS,
  anchorViewport,
  firstArea,
  fitViewport,
  markOpeningZoomPlayed,
  openingZoomDecision,
  openingZoomPlayed,
  stepOpeningZoom,
  viewportTransform,
  workingZoom,
  type OpeningZoom,
  type Viewport,
  type ZoomInput,
} from "@/lib/estimate-builder-zoom";

type FrameData = {
  id: string;
  kind: FrameKind;
  name: string;
  summary: string;
  editable: boolean;
  pinned: boolean;
  resizable: boolean;
  onTogglePin: (id: string) => void;
  onResizeStart: (id: string, edge: ResizeEdge, event: ReactPointerEvent<HTMLElement>) => void;
  onAutoFit: (id: string) => void;
};

const RESIZE_EDGES: readonly ResizeEdge[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

function ResizeHandles({ data }: { data: FrameData }) {
  if (!data.resizable) return null;
  return RESIZE_EDGES.map((edge) => (
    <span
      key={edge}
      data-resize-handle=""
      data-edge={edge}
      className="builder-resize"
      onPointerDown={(event) => {
        event.stopPropagation();
        event.preventDefault();
        data.onResizeStart(data.id, edge, event);
      }}
      onDoubleClick={(event) => {
        event.stopPropagation();
        event.preventDefault();
        data.onAutoFit(data.id);
      }}
    />
  ));
}

const KIND_LABEL = { area: "Area", system: "System", zone: "Zone", shell: "Shell" } as const;
const LEVELS: readonly FrameKind[] = ["area", "system", "zone", "shell"];
const LEVEL_LABEL = { area: "Pin areas", system: "Pin systems", zone: "Pin zones", shell: "Pin shells" } as const;

function PinMark({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M6.2 2.2h3.6l-.5 3.8 2 1.2v1.3H8.7v4.3H7.3V8.5H4.7V7.2l2-1.2-.5-3.8z"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.2"
      />
    </svg>
  );
}

function FramePin({ pressed, label, onToggle }: { pressed: boolean; label: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      data-frame-pin=""
      aria-pressed={pressed}
      aria-label={pressed ? `Unpin ${label}` : `Pin ${label}`}
      title={pressed ? "Unpin" : "Pin"}
      className="builder-pin"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
    >
      <PinMark filled={pressed} />
    </button>
  );
}

const FrameNode = memo(function FrameNode({ data, selected }: NodeProps<Node<FrameData, "frame">>) {
  const pin = <FramePin pressed={data.pinned} label={KIND_LABEL[data.kind]} onToggle={() => data.onTogglePin(data.id)} />;
  const ring = selected ? "ring-1 ring-trace" : "";
  if (data.kind === "shell") {
    return (
      <div
        className={`builder-frame flex h-full w-full flex-col rounded-md border border-trace bg-raised px-2 py-1 ${ring}`}
        data-kind="shell"
        data-testid="builder-shell-tile"
        data-drag-handle=""
      >
        {data.editable ? (
          <>
            <Handle type="target" position={Position.Left} className="!size-2.5 !border-trace !bg-bg" />
            <Handle type="source" position={Position.Right} className="!size-2.5 !border-trace !bg-bg" />
          </>
        ) : null}
        <div className="flex items-center gap-1">
          <span className="text-[10px] uppercase tracking-wide text-muted">Shell</span>
          <span className="ml-auto">{pin}</span>
        </div>
        <div className="truncate text-xs font-semibold text-fg">{data.name}</div>
        {data.summary ? (
          <p className="mt-0.5 line-clamp-4 whitespace-pre-line text-[10px] leading-tight text-muted">{data.summary}</p>
        ) : null}
      </div>
    );
  }
  const tone =
    data.kind === "area"
      ? "border-dashed border-border-strong"
      : data.kind === "system"
        ? "border-border-strong"
        : "border-trace/50";
  return (
    <div className={`builder-frame relative h-full w-full rounded-md border bg-bg/40 ${tone} ${ring}`} data-kind={data.kind}>
      <ResizeHandles data={data} />
      {data.editable && data.kind === "system" ? (
        <>
          <Handle type="target" position={Position.Left} className="!size-2.5 !border-trace !bg-bg" />
          <Handle type="source" position={Position.Right} className="!size-2.5 !border-trace !bg-bg" />
        </>
      ) : null}
      <div className="builder-handle flex items-center gap-1 px-2 pt-1" data-drag-handle="">
        <span className="text-[10px] uppercase tracking-wide text-muted">{KIND_LABEL[data.kind]}</span>
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-fg">{data.name}</span>
        {pin}
      </div>
    </div>
  );
});

const nodeTypes = { frame: FrameNode };

export type CanvasFrame = {
  id: string;
  kind: FrameKind;
  refId: number;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  parentId?: string | null;
  explicitW?: number | null;
  explicitH?: number | null;
  summary?: string;
};

export type CanvasClip = { kind: FrameKind; id: number };

export type CanvasFlowLink = { id: number; kind: "shell" | "system"; fromId: number; toId: number };

export type CanvasPinScope = { userId: string; estimateRef: string };

export function EstimateBuilderCanvas({
  frames = [],
  flowLinks = [],
  editable,
  selectedLinkId,
  selectedFrameId,
  pinScope,
  onSelectLink,
  onSelectFrame,
  onOpenShell,
  onMoveFrame,
  onConnectFrame,
  onDropPart,
  clipboard = null,
  onClipboard,
  onDuplicate,
  onPaste,
  onCopyDrop,
  onRename,
  onDelete,
  onResize,
  onAutoFit,
}: {
  frames?: readonly CanvasFrame[];
  flowLinks?: readonly CanvasFlowLink[];
  editable: boolean;
  selectedLinkId: number | null;
  selectedFrameId?: string | null;
  pinScope?: CanvasPinScope | null;
  onSelectLink: (id: number | null) => void;
  onSelectFrame?: (id: string | null) => void;
  onOpenShell?: (id: number) => void;
  onMoveFrame?: (kind: FrameKind, id: number, x: number, y: number, still: readonly StillRef[], parentId: number | null) => void | Promise<unknown>;
  onConnectFrame?: (kind: "shell" | "system", fromId: number, toId: number) => void;
  onDropPart: (partId: number, x: number, y: number, shellId: number | null) => void;
  clipboard?: CanvasClip | null;
  onClipboard?: (clip: CanvasClip | null) => void;
  onDuplicate?: (kind: FrameKind, id: number) => void;
  onPaste?: (target: "canvas" | FrameKind, id: number | null) => void;
  onCopyDrop?: (kind: FrameKind, id: number, x: number, y: number, target: "canvas" | FrameKind, targetId: number | null) => void;
  onRename?: (kind: FrameKind, id: number, x: number, y: number) => void;
  onDelete?: (kind: FrameKind, id: number, x: number, y: number) => void;
  onResize?: (kind: "area" | "system" | "zone", id: number, x: number, y: number, width: number, height: number) => void;
  onAutoFit?: (kind: "area" | "system" | "zone", id: number) => void;
}) {
  return (
    <ReactFlowProvider>
      <Flow
        frames={frames}
        flowLinks={flowLinks}
        editable={editable}
        selectedLinkId={selectedLinkId}
        selectedFrameId={selectedFrameId ?? null}
        pinScope={pinScope ?? null}
        onSelectLink={onSelectLink}
        onSelectFrame={onSelectFrame ?? (() => undefined)}
        onOpenShell={onOpenShell ?? (() => undefined)}
        onMoveFrame={onMoveFrame ?? (() => undefined)}
        onConnectFrame={onConnectFrame ?? (() => undefined)}
        onDropPart={onDropPart}
        clipboard={clipboard}
        onClipboard={onClipboard ?? (() => undefined)}
        onDuplicate={onDuplicate ?? (() => undefined)}
        onPaste={onPaste ?? (() => undefined)}
        onCopyDrop={onCopyDrop ?? (() => undefined)}
        onRename={onRename ?? (() => undefined)}
        onDelete={onDelete ?? (() => undefined)}
        onResize={onResize ?? (() => undefined)}
        onAutoFit={onAutoFit ?? (() => undefined)}
      />
    </ReactFlowProvider>
  );
}

type Bounds = { x: number; y: number; w: number; h: number };

type Hold = { id: string; x: number; y: number; dx: number; dy: number; followers: string[] };

type DragSession = {
  pointerId: number;
  id: string;
  kind: FrameKind;
  originX: number;
  originY: number;
  startClientX: number;
  startClientY: number;
  zoom: number;
  dx: number;
  dy: number;
  active: boolean;
  raf: number;
  clock: DragClock;
  followers: string[];
  still: StillRef[];
  /** A pinned shell can still be clicked open. It never paints a move. */
  clickOnly: boolean;
  copy: boolean;
  lockedSource: boolean;
  bounds: Map<string, Bounds>;
  edges: DragEdge[];
};

type ResizeSession = {
  id: string;
  kind: "area" | "system" | "zone";
  edge: ResizeEdge;
  box: { x: number; y: number; w: number; h: number };
  live: { x: number; y: number; w: number; h: number } | null;
  startClientX: number;
  startClientY: number;
  zoom: number;
  minW: number;
  minH: number;
};

type MenuState = { x: number; y: number; target: "canvas" | FrameKind; id: string | null };

type ZoomRun = { state: OpeningZoom; raf: number; alive: boolean };

function Flow({
  frames,
  flowLinks,
  editable,
  selectedLinkId,
  selectedFrameId,
  pinScope,
  onSelectLink,
  onSelectFrame,
  onOpenShell,
  onMoveFrame,
  onConnectFrame,
  onDropPart,
  clipboard,
  onClipboard,
  onDuplicate,
  onPaste,
  onCopyDrop,
  onRename,
  onDelete,
  onResize,
  onAutoFit,
}: {
  frames: readonly CanvasFrame[];
  flowLinks: readonly CanvasFlowLink[];
  editable: boolean;
  selectedLinkId: number | null;
  selectedFrameId: string | null;
  pinScope: CanvasPinScope | null;
  clipboard: CanvasClip | null;
  onSelectLink: (id: number | null) => void;
  onSelectFrame: (id: string | null) => void;
  onOpenShell: (id: number) => void;
  onMoveFrame: (kind: FrameKind, id: number, x: number, y: number, still: readonly StillRef[], parentId: number | null) => void | Promise<unknown>;
  onConnectFrame: (kind: "shell" | "system", fromId: number, toId: number) => void;
  onDropPart: (partId: number, x: number, y: number, shellId: number | null) => void;
  onClipboard: (clip: CanvasClip | null) => void;
  onDuplicate: (kind: FrameKind, id: number) => void;
  onPaste: (target: "canvas" | FrameKind, id: number | null) => void;
  onCopyDrop: (kind: FrameKind, id: number, x: number, y: number, target: "canvas" | FrameKind, targetId: number | null) => void;
  onRename: (kind: FrameKind, id: number, x: number, y: number) => void;
  onDelete: (kind: FrameKind, id: number, x: number, y: number) => void;
  onResize: (kind: "area" | "system" | "zone", id: number, x: number, y: number, width: number, height: number) => void;
  onAutoFit: (kind: "area" | "system" | "zone", id: number) => void;
}) {
  const { screenToFlowPosition, getViewport, setViewport, zoomIn, zoomOut, fitView } = useReactFlow();
  const rootRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragSession | null>(null);
  const resizeRef = useRef<ResizeSession | null>(null);
  const resizeStartRef = useRef<(id: string, edge: ResizeEdge, event: ReactPointerEvent<HTMLElement>) => void>(() => undefined);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const badgeRef = useRef<HTMLDivElement>(null);
  const zoomRun = useRef<ZoomRun | null>(null);
  const viewportRef = useRef<Viewport | null>(null);
  const [hold, setHold] = useState<Hold | null>(null);
  const [pins, setPins] = useState<PinState>(() =>
    pinScope && typeof window !== "undefined" ? readPins(window.localStorage, pinScope.userId, pinScope.estimateRef) : emptyPins(),
  );
  const pinKey = `${pinScope?.userId ?? ""}\n${pinScope?.estimateRef ?? ""}`;
  const pinKeyRef = useRef(pinKey);
  if (pinKeyRef.current !== pinKey) {
    pinKeyRef.current = pinKey;
    setPins(pinScope && typeof window !== "undefined" ? readPins(window.localStorage, pinScope.userId, pinScope.estimateRef) : emptyPins());
  }
  const shown = useMemo(() => applyLockedRects(frames, pins), [frames, pins]);
  const held = hold && rawPosition(hold.id, shown);
  const activeHold = hold && held && held.x === hold.x && held.y === hold.y ? null : hold;
  if (hold && !activeHold) setHold(null);
  const modelRef = useRef({ frames: shown, flowLinks, editable });
  modelRef.current = { frames: shown, flowLinks, editable };
  const pinsRef = useRef(pins);
  pinsRef.current = pins;
  const actRef = useRef({ onMoveFrame, onOpenShell, onCopyDrop, onResize, onAutoFit, setViewport, getViewport, screenToFlowPosition });
  actRef.current = { onMoveFrame, onOpenShell, onCopyDrop, onResize, onAutoFit, setViewport, getViewport, screenToFlowPosition };
  const framesRef = useRef(shown);
  framesRef.current = shown;
  const estimateRef = pinScope?.estimateRef ?? "";

  const rememberPins = useCallback(
    (next: PinState) => {
      setPins(next);
      if (!pinScope || typeof window === "undefined") return;
      writePins(window.localStorage, pinScope.userId, pinScope.estimateRef, next);
    },
    [pinScope],
  );
  const onTogglePin = useCallback(
    (id: string) => {
      const frame = framesRef.current.find((row) => row.id === id);
      if (!frame) return;
      rememberPins(togglePin(pinsRef.current, id, { x: frame.x, y: frame.y, w: frame.w, h: frame.h }));
    },
    [rememberPins],
  );

  const nodes = useMemo<Node[]>(() => {
    const frameNodes: Node<FrameData, "frame">[] = shown.map((frame) => {
      const pinned = pins.ids.includes(frame.id);
      const canDrag = editable && !pinned;
      return {
        id: frame.id,
        type: "frame",
        position: heldPoint(frame.id, frame.x, frame.y, activeHold),
        selected: frame.id === selectedFrameId,
        draggable: false,
        className: [
          "nopan",
          frame.kind === "shell" ? "builder-shell" : "builder-container",
          pinned ? "builder-pinned" : "",
          canDrag ? "builder-draggable" : "",
        ]
          .filter(Boolean)
          .join(" "),
        zIndex: frame.kind === "area" ? 0 : frame.kind === "system" ? 1 : frame.kind === "zone" ? 2 : 3,
        style: { width: frame.w, height: frame.h },
        data: {
          id: frame.id,
          kind: frame.kind,
          name: frame.name,
          summary: frame.summary ?? "",
          editable,
          pinned,
          resizable: editable && !pinned && frame.kind !== "shell",
          onTogglePin,
          onResizeStart: (id, edge, event) => resizeStartRef.current(id, edge, event),
          onAutoFit: (id: string) => {
            const kind = nodeKind(id);
            if (kind === "area" || kind === "system" || kind === "zone") actRef.current.onAutoFit(kind, refOf(id));
          },
        },
      };
    });
    return frameNodes;
  }, [shown, selectedFrameId, editable, activeHold, pins.ids, onTogglePin]);

  const edges = useMemo(() => {
    return flowLinks.map((link) => ({
      id: `flow-${link.id}`,
      source: `${link.kind}-${link.fromId}`,
      target: `${link.kind}-${link.toId}`,
      selected: selectedLinkId === link.id,
      markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: "#c8ccd4" },
      style: { stroke: "#c8ccd4", strokeWidth: 1.5 },
    }));
  }, [flowLinks, selectedLinkId]);

  const edgeRecords = useCallback((): DragEdge[] => {
    return modelRef.current.flowLinks.map((link) => ({
      id: `flow-${link.id}`,
      source: `${link.kind}-${link.fromId}`,
      target: `${link.kind}-${link.toId}`,
    }));
  }, []);

  const nodeIds = useCallback((): string[] => modelRef.current.frames.map((frame) => frame.id), []);

  const positionOf = useCallback((id: string): { x: number; y: number } | null => {
    const frame = modelRef.current.frames.find((row) => row.id === id);
    return frame ? { x: frame.x, y: frame.y } : null;
  }, []);

  const paintCopyGhost = useCallback((session: DragSession) => {
    const root = rootRef.current;
    const viewport = root?.querySelector(".react-flow__viewport");
    if (!root || !(viewport instanceof HTMLElement)) return;
    const found = viewport.querySelector("[data-copy-ghost]");
    const bounds = session.bounds.get(session.id);
    if (!session.copy || !bounds) {
      found?.remove();
      return;
    }
    const ghost = found instanceof HTMLElement ? found : document.createElement("div");
    if (ghost !== found) {
      ghost.setAttribute("data-copy-ghost", "");
      ghost.className = "builder-copy-ghost";
      viewport.appendChild(ghost);
    }
    ghost.style.width = `${bounds.w}px`;
    ghost.style.height = `${bounds.h}px`;
    ghost.style.transform = dragTransform(bounds.x + session.dx, bounds.y + session.dy);
  }, []);

  const paintDrag = useCallback((session: DragSession) => {
    const root = rootRef.current;
    if (!root || !session.active) return;
    root.classList.toggle("builder-copying", session.copy);
    if (session.copy) {
      paintCopyGhost(session);
      return;
    }
    root.querySelector("[data-copy-ghost]")?.remove();
    const plan = paintPlan({
      nodeIds: nodeIds(),
      edges: session.edges,
      dragId: session.id,
      followerIds: session.followers,
    });
    for (const id of plan.paintNodeIds) {
      const bounds = session.bounds.get(id);
      const el = root.querySelector(`.react-flow__node[data-id="${id}"]`);
      if (!bounds || !(el instanceof HTMLElement)) continue;
      el.style.transform = dragTransform(bounds.x + session.dx, bounds.y + session.dy);
    }
    for (const edgeId of plan.paintEdgeIds) {
      const edge = session.edges.find((row) => row.id === edgeId);
      const path = edge ? edgePath(edge, session) : null;
      const el = root.querySelector(`.react-flow__edge[data-id="${edgeId}"] .react-flow__edge-path`);
      if (path && el) el.setAttribute("d", path);
    }
  }, [nodeIds, paintCopyGhost]);

  const stopDrag = useCallback((commit: boolean, clientX = 0, clientY = 0) => {
    const session = dragRef.current;
    if (!session) return;
    dragRef.current = null;
    if (session.raf) cancelAnimationFrame(session.raf);
    session.clock.paint = null;
    session.clock.queued = false;
    rootRef.current?.classList.remove("builder-copying");
    rootRef.current?.querySelector("[data-copy-ghost]")?.remove();
    if (badgeRef.current) badgeRef.current.hidden = true;
    if (!commit || !session.active || !modelRef.current.editable) return;
    const point = placePoint(session.originX + session.dx, session.originY + session.dy);
    const flow = actRef.current.screenToFlowPosition({ x: clientX, y: clientY });
    const framesNow = modelRef.current.frames;
    const parentId =
      session.kind === "area"
        ? null
        : reparentTarget({
            kind: session.kind,
            x: flow.x,
            y: flow.y,
            selfId: session.id,
            frames: framesNow,
          });
    if (session.copy) {
      const target = session.kind === "shell" ? "zone" : session.kind === "zone" ? "system" : session.kind === "system" ? "area" : "canvas";
      actRef.current.onCopyDrop(session.kind, refOf(session.id), point.x, point.y, target, parentId);
      return;
    }
    const dx = point.x - session.originX;
    const dy = point.y - session.originY;
    if (dx !== 0 || dy !== 0) {
      setHold({ id: session.id, x: point.x, y: point.y, dx, dy, followers: session.followers });
    }
    const pending = actRef.current.onMoveFrame(session.kind, refOf(session.id), point.x, point.y, session.still, parentId);
    void Promise.resolve(pending).catch(() => setHold(null));
  }, []);

  const paintZoom = useCallback((viewport: Viewport) => {
    viewportRef.current = viewport;
    const el = rootRef.current?.querySelector(".react-flow__viewport");
    if (!(el instanceof HTMLElement)) return;
    el.style.willChange = "transform";
    el.style.transform = viewportTransform(viewport);
  }, []);

  const settleZoom = useCallback((viewport: Viewport) => {
    viewportRef.current = viewport;
    const el = rootRef.current?.querySelector(".react-flow__viewport");
    if (el instanceof HTMLElement) el.style.willChange = "";
    void actRef.current.setViewport(viewport);
  }, []);

  const stopZoom = useCallback(
    (input: ZoomInput | null) => {
      const run = zoomRun.current;
      if (!run?.alive) return;
      if (run.raf) cancelAnimationFrame(run.raf);
      const next = input ? stepOpeningZoom(run.state, performance.now(), input) : { ...run.state, phase: "done" as const };
      run.alive = false;
      run.state = next;
      zoomRun.current = null;
      settleZoom(next.viewport);
    },
    [settleZoom],
  );

  const playZoom = useCallback(
    (from: Viewport, to: Viewport, duration: number, reduced: boolean) => {
      const previous = zoomRun.current;
      if (previous?.raf) cancelAnimationFrame(previous.raf);
      if (previous) previous.alive = false;
      if (reduced) {
        zoomRun.current = null;
        settleZoom(to);
        return;
      }
      const run: ZoomRun = {
        alive: true,
        raf: 0,
        state: { phase: "running", from, to, started: performance.now(), duration, reduced: false, viewport: from },
      };
      zoomRun.current = run;
      const tick = (now: number) => {
        if (!run.alive) return;
        const step = stepOpeningZoom(run.state, now, null);
        run.state = step;
        paintZoom(step.viewport);
        if (step.phase !== "running") {
          run.alive = false;
          if (zoomRun.current === run) zoomRun.current = null;
          settleZoom(step.viewport);
          return;
        }
        run.raf = requestAnimationFrame(tick);
      };
      paintZoom(from);
      run.raf = requestAnimationFrame(tick);
    },
    [paintZoom, settleZoom],
  );

  const playZoomRef = useRef(playZoom);
  playZoomRef.current = playZoom;
  const settleZoomRef = useRef(settleZoom);
  settleZoomRef.current = settleZoom;
  const stopZoomRef = useRef(stopZoom);
  stopZoomRef.current = stopZoom;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
      const el = event.target;
      if (el instanceof HTMLElement && el.closest("input, textarea, select, [contenteditable='true']")) return;
      const action = builderKeyAction(event);
      if (!action) return;
      const selected = framesRef.current.find((frame) => frame.id === selectedFrameId);
      if (action === "copy") {
        if (!selected) return;
        event.preventDefault();
        onClipboard({ kind: selected.kind, id: selected.refId });
        return;
      }
      if (!editable) return;
      event.preventDefault();
      if (action === "duplicate" && selected) onDuplicate(selected.kind, selected.refId);
      if (action === "paste") onPaste(selected ? selected.kind : "canvas", selected ? selected.refId : null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editable, onClipboard, onDuplicate, onPaste, selectedFrameId]);

  useEffect(() => {
    return () => {
      const session = dragRef.current;
      if (session?.raf) cancelAnimationFrame(session.raf);
      dragRef.current = null;
      const run = zoomRun.current;
      if (run?.raf) cancelAnimationFrame(run.raf);
      if (run) run.alive = false;
    };
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onWheel = () => stopZoomRef.current("wheel");
    const onKey = () => stopZoomRef.current("key");
    root.addEventListener("wheel", onWheel, { capture: true, passive: true });
    window.addEventListener("keydown", onKey, true);
    return () => {
      root.removeEventListener("wheel", onWheel, { capture: true });
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);

  useLayoutEffect(() => {
    const ref = estimateRef;
    const box = rootRef.current;
    if (!ref || !box) return;
    let dead = false;
    const run = () => {
      if (dead || box.clientWidth < 40 || box.clientHeight < 40) return;
      const shownNow = framesRef.current;
      const overview = fitViewport({
        frames: shownNow,
        viewWidth: box.clientWidth,
        viewHeight: box.clientHeight,
        margin: OPEN_ZOOM_MARGIN,
        minZoom: BUILDER_MIN_ZOOM,
        maxZoom: BUILDER_MAX_ZOOM,
      });
      if (openingZoomPlayed(ref)) {
        if (overview) settleZoomRef.current(overview);
        return;
      }
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const decision = openingZoomDecision({ played: false, frameCount: shownNow.length, reduced });
      markOpeningZoomPlayed(ref);
      if (decision === "skip" || !overview) return;
      const shell = shownNow.find((frame) => frame.kind === "shell") ?? shownNow[0];
      if (!shell) return;
      const zoom = workingZoom({
        overviewZoom: overview.zoom,
        shellWidth: shell.w,
        shellHeight: shell.h,
        viewWidth: box.clientWidth,
        viewHeight: box.clientHeight,
        minZoom: BUILDER_MIN_ZOOM,
        maxZoom: BUILDER_MAX_ZOOM,
      });
      const area = firstArea(shownNow);
      const working = anchorViewport({
        anchorX: area?.x ?? shell.x,
        anchorY: area?.y ?? shell.y,
        zoom,
        margin: OPEN_ZOOM_MARGIN,
      });
      if (decision === "jump") {
        settleZoomRef.current(working);
        return;
      }
      playZoomRef.current(overview, working, OPEN_ZOOM_MS, false);
    };
    if (box.clientWidth >= 40 && box.clientHeight >= 40) run();
    const observer = new ResizeObserver(() => {
      if (!openingZoomPlayed(ref)) run();
    });
    observer.observe(box);
    return () => {
      dead = true;
      observer.disconnect();
    };
  }, [estimateRef]);

  useLayoutEffect(() => {
    const run = zoomRun.current;
    if (run?.alive) paintZoom(run.state.viewport);
  });

  const drop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      if (!editable) return;
      const raw = event.dataTransfer.getData("application/crok-part") || event.dataTransfer.getData("text/plain");
      const partId = Number(raw);
      if (!Number.isInteger(partId) || partId <= 0) return;
      const point = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      const shellId = shellUnderPoint(modelRef.current.frames, point.x, point.y);
      onDropPart(partId, point.x - 76, point.y - 22, shellId);
    },
    [editable, onDropPart, screenToFlowPosition],
  );

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    stopZoomRef.current("pointer");
    setMenu(null);
    if (event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest(".react-flow__handle, .builder-zoom, .builder-level-pins, .react-flow__attribution, [data-frame-pin], [data-resize-handle], .builder-menu")) return;
    const root = rootRef.current;
    if (!root) return;
    const id = grabbedFrameId(frameHits(root, event.clientX, event.clientY));
    if (!id) return;
    const kind = nodeKind(id);
    if (kind !== "area" && kind !== "system" && kind !== "zone" && kind !== "shell") return;
    if (!modelRef.current.editable && kind !== "shell") return;
    const origin = positionOf(id);
    if (!origin) return;
    const rows = modelRef.current.frames.map((frame) => ({
      id: frame.id,
      kind: frame.kind,
      refId: frame.refId,
      x: frame.x,
      y: frame.y,
      w: frame.w,
      h: frame.h,
    }));
    const plan = dragPlan({ dragId: id, frames: nestFrames(rows), pinned: pinsRef.current.ids });
    const copying = copyDragModifier(event) && modelRef.current.editable;
    if (!plan && !copying && kind !== "shell") return;
    event.stopPropagation();
    dragRef.current = {
      pointerId: event.pointerId,
      id,
      kind: plan?.kind ?? kind,
      originX: origin.x,
      originY: origin.y,
      startClientX: event.clientX,
      startClientY: event.clientY,
      zoom: (viewportRef.current?.zoom ?? getViewport().zoom) || 1,
      dx: 0,
      dy: 0,
      active: false,
      raf: 0,
      clock: { queued: false, paint: null },
      followers: [],
      still: plan ? stillForCommit(plan, nestFrames(rows), pinsRef.current.ids) : [],
      clickOnly: !plan && !copying,
      copy: copying,
      lockedSource: !plan,
      bounds: new Map(),
      edges: [],
    };
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const session = dragRef.current;
    if (!session || event.pointerId !== session.pointerId) return;
    if (!modelRef.current.editable) return;
    const screenDx = event.clientX - session.startClientX;
    const screenDy = event.clientY - session.startClientY;
    session.copy = copyDragModifier(event) && modelRef.current.editable;
    if (session.lockedSource && !session.copy) {
      dragRef.current = null;
      rootRef.current?.classList.remove("builder-copying");
      rootRef.current?.querySelector("[data-copy-ghost]")?.remove();
      if (badgeRef.current) badgeRef.current.hidden = true;
      return;
    }
    if (session.clickOnly) {
      if (pointerGesture(screenDx, screenDy) === "drag") dragRef.current = null;
      return;
    }
    if (!session.active) {
      if (pointerGesture(screenDx, screenDy) === "click") return;
      const model = modelRef.current;
      const rows = model.frames.map((frame) => ({
        id: frame.id,
        kind: frame.kind,
        refId: frame.refId,
        x: frame.x,
        y: frame.y,
        w: frame.w,
        h: frame.h,
      }));
      const plan = dragPlan({ dragId: session.id, frames: nestFrames(rows), pinned: pinsRef.current.ids });
      if (!plan && !session.copy) {
        dragRef.current = null;
        return;
      }
      session.active = true;
      if (plan) {
        session.kind = plan.kind;
        session.still = stillForCommit(plan, nestFrames(rows), pinsRef.current.ids);
        const moving = new Set(plan.moveIds);
        session.followers = session.copy
          ? []
          : [
              ...plan.moveIds.filter((fid) => fid !== session.id),
              ...followerIds({ dragId: session.id, frames: rows, items: [], muscles: [] }).filter((fid) => {
                const followerKind = nodeKind(fid);
                return (followerKind === "item" || followerKind === "muscle") && moving.has(session.id);
              }),
            ];
      }
      session.edges = edgeRecords();
      session.bounds = measureBounds(rootRef.current, session, nodeIds(), positionOf);
      rootRef.current?.setPointerCapture(event.pointerId);
    }
    if (badgeRef.current) {
      badgeRef.current.hidden = !session.copy;
      badgeRef.current.style.left = `${event.clientX + 14}px`;
      badgeRef.current.style.top = `${event.clientY + 14}px`;
    }
    session.dx = screenDx / session.zoom;
    session.dy = screenDy / session.zoom;
    queueDragPaint(session.clock, () => paintDrag(session), (run) => {
      session.raf = requestAnimationFrame(() => {
        session.raf = 0;
        run();
      });
    });
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const session = dragRef.current;
    if (!session || event.pointerId !== session.pointerId) return;
    if (session.clickOnly) {
      const gesture = pointerGesture(event.clientX - session.startClientX, event.clientY - session.startClientY);
      dragRef.current = null;
      if (gesture === "click") actRef.current.onOpenShell(refOf(session.id));
      return;
    }
    const gesture = pointerGesture(event.clientX - session.startClientX, event.clientY - session.startClientY);
    const open = session.kind === "shell" && gesture === "click" && !session.copy;
    const shellId = refOf(session.id);
    stopDrag(!open, event.clientX, event.clientY);
    if (open) actRef.current.onOpenShell(shellId);
  }

  resizeStartRef.current = (id, edge, event) => {
    if (!modelRef.current.editable || !isResizeEdge(edge)) return;
    const frame = framesRef.current.find((row) => row.id === id);
    if (!frame || frame.kind === "shell" || pinsRef.current.ids.includes(id)) return;
    const kids = framesRef.current.filter((row) => row.parentId === id);
    const min = contentMinimum(kids, FRAME_PAD, FRAME_HEAD, EMPTY_FRAME[frame.kind]);
    const session: ResizeSession = {
      id,
      kind: frame.kind,
      edge,
      box: { x: frame.x, y: frame.y, w: frame.w, h: frame.h },
      live: null,
      startClientX: event.clientX,
      startClientY: event.clientY,
      zoom: (viewportRef.current?.zoom ?? getViewport().zoom) || 1,
      minW: min.minW,
      minH: min.minH,
    };
    resizeRef.current = session;
    const move = (ev: PointerEvent) => {
      const current = resizeRef.current;
      if (!current) return;
      const dx = (ev.clientX - current.startClientX) / current.zoom;
      const dy = (ev.clientY - current.startClientY) / current.zoom;
      const children = framesRef.current.filter((row) => row.parentId === current.id);
      const sized = resizeFrame({ edge: current.edge, box: current.box, dx, dy, minW: current.minW, minH: current.minH });
      const clamped = clampToContents(sized, children, FRAME_PAD, FRAME_HEAD, EMPTY_FRAME[current.kind].w, EMPTY_FRAME[current.kind].h);
      current.live = clamped;
      const el = rootRef.current?.querySelector(`.react-flow__node[data-id="${current.id}"]`);
      if (el instanceof HTMLElement) {
        el.style.width = `${clamped.w}px`;
        el.style.height = `${clamped.h}px`;
        el.style.transform = dragTransform(clamped.x, clamped.y);
      }
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const current = resizeRef.current;
      resizeRef.current = null;
      if (!current?.live) return;
      const travel = Math.abs(ev.clientX - current.startClientX) + Math.abs(ev.clientY - current.startClientY);
      if (travel < 3) return;
      actRef.current.onResize(current.kind, refOf(current.id), current.live.x, current.live.y, current.live.w, current.live.h);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  function onContextMenu(event: ReactMouseEvent<HTMLDivElement>) {
    event.preventDefault();
    const root = rootRef.current;
    if (!root) return;
    const hit = frameHits(root, event.clientX, event.clientY)[0];
    const target = hit?.kind ?? "canvas";
    const id = hit?.id ?? null;
    if (id) onSelectFrame(id);
    const entries = menuEntries({
      editable,
      target,
      pinned: id ? pinsRef.current.ids.includes(id) : false,
      clip: clipboard?.kind ?? null,
    });
    if (!entries.length) {
      setMenu(null);
      return;
    }
    const placed = placeMenu({
      x: event.clientX,
      y: event.clientY,
      menuWidth: 188,
      menuHeight: entries.length * 32 + 12 + 80,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    });
    setMenu({ ...placed, target, id });
  }

  function chooseMenu(action: MenuAction) {
    const current = menu;
    setMenu(null);
    if (!current) return;
    const kind = current.target === "canvas" ? null : current.target;
    const id = current.id ? refOf(current.id) : null;
    if (action === "copy" && kind && id != null) onClipboard({ kind, id });
    if (action === "paste") onPaste(current.target, id);
    if (action === "duplicate" && kind && id != null) onDuplicate(kind, id);
    if (action === "rename" && kind && id != null) onRename(kind, id, current.x, current.y);
    if (action === "pin" && current.id) onTogglePin(current.id);
    if (action === "autofit" && kind && kind !== "shell" && id != null) onAutoFit(kind, id);
    if (action === "delete" && kind && id != null) onDelete(kind, id, current.x, current.y);
  }

  function showOverview() {
    stopZoomRef.current("control");
    const box = rootRef.current;
    const shownNow = framesRef.current;
    if (!box || shownNow.length === 0) return;
    const fit = fitViewport({
      frames: shownNow,
      viewWidth: box.clientWidth,
      viewHeight: box.clientHeight,
      margin: OPEN_ZOOM_MARGIN,
      minZoom: BUILDER_MIN_ZOOM,
      maxZoom: BUILDER_MAX_ZOOM,
    });
    if (!fit) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const from = viewportRef.current ?? getViewport();
    playZoomRef.current(from, fit, OVERVIEW_ZOOM_MS, reduced);
  }

  const pinFrames: PinFrame[] = shown.map((frame) => ({
    id: frame.id,
    kind: frame.kind,
    refId: frame.refId,
    x: frame.x,
    y: frame.y,
    w: frame.w,
    h: frame.h,
  }));

  return (
    <div
      ref={rootRef}
      className="builder-flow absolute inset-0 overflow-hidden"
      data-testid="builder-canvas"
      onDragOver={(event) => {
        if (!editable) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDrop={drop}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onContextMenu={onContextMenu}
    >
      <div ref={badgeRef} className="builder-copy-badge" hidden aria-hidden="true">
        +
      </div>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        minZoom={BUILDER_MIN_ZOOM}
        maxZoom={BUILDER_MAX_ZOOM}
        nodesDraggable={false}
        nodesConnectable={editable}
        elementsSelectable
        elevateNodesOnSelect={false}
        panOnScroll={false}
        zoomOnScroll
        zoomOnPinch
        deleteKeyCode={null}
        proOptions={{ hideAttribution: false }}
        onNodeClick={(_, node) => {
          onSelectLink(null);
          onSelectFrame(node.id);
        }}
        onEdgeClick={(_, edge) => {
          onSelectFrame(null);
          if (edge.id.startsWith("flow-")) onSelectLink(Number(edge.id.slice(5)));
        }}
        onPaneClick={() => {
          onSelectLink(null);
          onSelectFrame(null);
          setMenu(null);
        }}
        onConnect={(connection: Connection) => {
          if (!editable || !connection.source || !connection.target) return;
          const sourceKind = nodeKind(connection.source);
          const targetKind = nodeKind(connection.target);
          if ((sourceKind === "shell" || sourceKind === "system") && sourceKind === targetKind) {
            onConnectFrame(sourceKind, refOf(connection.source), refOf(connection.target));
          }
        }}
        isValidConnection={(connection) => connection.source !== connection.target}
      >
        <Background color="#3a424c" gap={18} size={1} />
      </ReactFlow>
      <div className="builder-level-pins" role="group" aria-label="Pin levels" data-testid="builder-level-pins">
        {LEVELS.map((kind) => {
          const ids = levelIds(pinFrames, kind);
          const pressed = levelIsPinned(pins, ids);
          return (
            <button
              key={kind}
              type="button"
              aria-pressed={pressed}
              disabled={ids.length === 0}
              data-testid={`builder-level-pin-${kind}`}
              onClick={() => rememberPins(setLevelPinned(pins, pinFrames, kind, !pressed))}
            >
              {LEVEL_LABEL[kind]}
            </button>
          );
        })}
      </div>
      <div className="builder-zoom" role="group" aria-label="Canvas zoom">
        <button
          type="button"
          title="Zoom in"
          aria-label="Zoom in"
          onClick={() => {
            stopZoomRef.current("control");
            void zoomIn();
          }}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 3.5v9M3.5 8h9" />
          </svg>
        </button>
        <button
          type="button"
          title="Zoom out"
          aria-label="Zoom out"
          onClick={() => {
            stopZoomRef.current("control");
            void zoomOut();
          }}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 8h9" />
          </svg>
        </button>
        <button
          type="button"
          title="Fit view"
          aria-label="Fit view"
          onClick={() => {
            stopZoomRef.current("control");
            void fitView({ padding: 0.15 });
          }}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 6.5V3.5h3M12.5 6.5V3.5h-3M3.5 9.5v3h3M12.5 9.5v3h-3" />
          </svg>
        </button>
        <button type="button" title="Overview" aria-label="Overview" onClick={showOverview}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 3.5h9v9h-9zM6 6h4v4H6z" />
          </svg>
        </button>
      </div>
      {menu ? (
        <BuilderContextMenu
          x={menu.x}
          y={menu.y}
          entries={menuEntries({
            editable,
            target: menu.target,
            pinned: menu.id ? pins.ids.includes(menu.id) : false,
            clip: clipboard?.kind ?? null,
          })}
          onChoose={chooseMenu}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}

function frameHits(root: HTMLElement, x: number, y: number): DragHit[] {
  const stack = document.elementsFromPoint(x, y);
  const hits: DragHit[] = [];
  const seen = new Set<string>();
  for (const el of stack) {
    if (!(el instanceof Element) || !root.contains(el)) continue;
    const node = el.closest(".react-flow__node");
    if (!(node instanceof HTMLElement)) continue;
    const id = node.dataset.id ?? "";
    if (!id || seen.has(id)) continue;
    const kind = nodeKind(id);
    if (kind !== "area" && kind !== "system" && kind !== "zone" && kind !== "shell") continue;
    seen.add(id);
    hits.push({ id, kind, handle: kind === "shell" || Boolean(el.closest("[data-drag-handle]")) });
  }
  return hits;
}

function heldPoint(id: string, x: number, y: number, hold: Hold | null): { x: number; y: number } {
  if (!hold || (id !== hold.id && !hold.followers.includes(id))) return { x, y };
  return { x: x + hold.dx, y: y + hold.dy };
}

function rawPosition(id: string, frames: readonly CanvasFrame[]): { x: number; y: number } | null {
  const frame = frames.find((row) => row.id === id);
  return frame ? { x: frame.x, y: frame.y } : null;
}

function measureBounds(
  root: HTMLElement | null,
  session: DragSession,
  ids: readonly string[],
  positionOf: (id: string) => { x: number; y: number } | null,
): Map<string, Bounds> {
  const bounds = new Map<string, Bounds>();
  if (!root) return bounds;
  const plan = paintPlan({
    nodeIds: ids,
    edges: session.edges,
    dragId: session.id,
    followerIds: session.followers,
  });
  const needed = new Set<string>(plan.paintNodeIds);
  for (const edge of session.edges) {
    if (!plan.paintEdgeIds.includes(edge.id)) continue;
    needed.add(edge.source);
    needed.add(edge.target);
  }
  for (const id of needed) {
    const pos = positionOf(id);
    const el = root.querySelector(`.react-flow__node[data-id="${id}"]`);
    if (!pos || !(el instanceof HTMLElement)) continue;
    bounds.set(id, { x: pos.x, y: pos.y, w: el.offsetWidth, h: el.offsetHeight });
  }
  return bounds;
}

function edgePath(edge: DragEdge, session: DragSession): string | null {
  const source = liveBounds(edge.source, session);
  const target = liveBounds(edge.target, session);
  if (!source || !target) return null;
  const [path] = getBezierPath({
    sourceX: source.x + source.w,
    sourceY: source.y + source.h / 2,
    sourcePosition: Position.Right,
    targetX: target.x,
    targetY: target.y + target.h / 2,
    targetPosition: Position.Left,
  });
  return path;
}

function liveBounds(id: string, session: DragSession): Bounds | null {
  const bounds = session.bounds.get(id);
  if (!bounds) return null;
  if (id !== session.id && !session.followers.includes(id)) return bounds;
  return { ...bounds, x: bounds.x + session.dx, y: bounds.y + session.dy };
}
