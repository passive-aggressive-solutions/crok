import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import type { DxfViewer } from "dxf-viewer";
import { DrawingLayers } from "@/components/drawing-layers";
import { Button } from "@/components/ui/button";
import { useViewerHeight, ViewerResizeHandle } from "@/components/viewer-resize";
import { compareDrawingFiles } from "@/lib/engineering/api";
import { CompareCanvas, ViewStore, type Painter } from "@/lib/engineering/compare-canvas";
import {
  CompareSession,
  needsDiff,
  type CompareClient,
  type CompareMode,
} from "@/lib/engineering/compare-protocol";
import {
  dxfViewerWorker,
  inlineCompareClient,
  startCompareWorker,
} from "@/lib/engineering/compare-workers";
import {
  overlayWords,
  paintOverlay,
  unionBounds,
  type OverlayCanvas,
  type OverlayPart,
} from "@/lib/engineering/dxf-compare";
import {
  fitView,
  paintFlatScene,
  type Bounds,
  type Canvas2D,
  type FlatScene,
} from "@/lib/engineering/dxf-flat";
import {
  entityBounds,
  extentsForFit,
  FIT_MARGIN,
  headerExtents,
} from "@/lib/engineering/dxf-extents";
import { loadZoomLink, mirroredView, saveZoomLink } from "@/lib/engineering/compare-zoom";
import { isEngineeringNotFound } from "@/lib/engineering/gate";
import {
  hideAllLayers,
  isLayerVisible,
  layerStorageKey,
  layerSwatch,
  parseHidden,
  showAllLayers,
  soloLayer,
  toggleLayer,
  serializeHidden,
  type LayerInfo,
  type LayerVisibility,
} from "@/lib/engineering/layer-visibility";
import { OVERLAY_STYLE } from "@/lib/engineering/overlay-style";
import { viewerFontUrls } from "@/lib/engineering/viewer-fonts";
import { webglAvailable } from "@/lib/engineering/webgl-support";

type Mode = CompareMode;

function OverlayLegend() {
  const rows = [
    { key: "removed", ...OVERLAY_STYLE.removed },
    { key: "added", ...OVERLAY_STYLE.added },
    { key: "same", ...OVERLAY_STYLE.same },
  ] as const;
  return (
    <ul
      className="mb-1 flex flex-wrap gap-x-4 gap-y-1 text-xs"
      aria-label="Overlay legend"
      data-testid="compare-overlay-legend"
    >
      {rows.map((row) => (
        <li key={row.key} className="flex w-fit items-center gap-1">
          <svg width="36" height="10" aria-hidden="true">
            <line
              x1="1"
              y1="5"
              x2="35"
              y2="5"
              stroke="currentColor"
              strokeWidth={row.width}
              strokeDasharray={row.dash.length ? row.dash.join(" ") : undefined}
            />
          </svg>
          <span>
            {row.label} ({row.look})
          </span>
        </li>
      ))}
    </ul>
  );
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

const LAYER_FALLBACK_COLOR = "#9ca3af";

const STAGE_CLASS = "w-full border border-border bg-[#f4f1ea]";

/**
 * One 2D canvas (Overlay, or Side by side without WebGL). The canvas owns pan and zoom through the
 * shared ViewStore. React only hands it a new painter when layers, swap, or the scene change.
 */
function Stage({
  label,
  testId,
  store,
  painter,
  height,
}: {
  label: string;
  testId: string;
  store: ViewStore;
  painter: Painter;
  height: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<CompareCanvas | null>(null);
  useEffect(() => {
    if (!host.current) return;
    const created = new CompareCanvas(host.current, store, painter, label, testId);
    view.current = created;
    return () => {
      created.Destroy();
      view.current = null;
    };
    // The canvas is created once per store. Painter changes go through setPainter below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);
  useEffect(() => {
    view.current?.setPainter(painter);
  }, [painter]);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <p className="text-xs text-muted">{label}</p>
      <div ref={host} data-stage-host className={STAGE_CLASS} style={{ height }} />
    </div>
  );
}

/** Drawing-coordinate box of the geometry, with #31's outlier guard. */
function sceneBox(flat: FlatScene): Bounds | null {
  const b = entityBounds(flat) ?? flat.bounds;
  const o = flat.origin ?? { x: 0, y: 0 };
  return b
    ? { minX: b.minX + o.x, maxX: b.maxX + o.x, minY: b.minY + o.y, maxY: b.maxY + o.y }
    : null;
}

/** Shift a flat scene's view so both sides line up in drawing coordinates. */
function shiftedPainter(flat: FlatScene, hidden: ReadonlySet<string>): Painter {
  const o = flat.origin ?? { x: 0, y: 0 };
  return (ctx, view, width, height) =>
    paintFlatScene(
      ctx as unknown as Canvas2D,
      flat,
      { ...view, cx: view.cx - o.x, cy: view.cy - o.y },
      width,
      height,
      hidden,
    );
}

type WebglHandle = { fit: () => void; sync: () => void };

/**
 * Side by side on WebGL: two DxfViewers like Preview, each parsed in dxf-viewer's own worker.
 * Linked: pan or zoom one and the other follows on the next animation frame. Independent: each keeps
 * its own view. Swap A/B only reorders them.
 */
function WebglPair({
  left,
  right,
  swapped,
  leftLabel,
  rightLabel,
  hidden,
  linked,
  onLayers,
  onFail,
  handle,
  height,
}: {
  height: number;
  left: string;
  right: string;
  swapped: boolean;
  leftLabel: string;
  rightLabel: string;
  hidden: ReadonlySet<string>;
  linked: boolean;
  onLayers: (layers: LayerInfo[]) => void;
  onFail: () => void;
  handle: RefObject<WebglHandle | null>;
}) {
  const hostL = useRef<HTMLDivElement>(null);
  const hostR = useRef<HTMLDivElement>(null);
  const viewers = useRef<DxfViewer[]>([]);
  const [loading, setLoading] = useState(true);
  const failRef = useRef(onFail);
  const layersRef = useRef(onLayers);
  failRef.current = onFail;
  layersRef.current = onLayers;
  const linkedRef = useRef(linked);
  linkedRef.current = linked;

  useEffect(() => {
    if (!hostL.current || !hostR.current) return;
    let dead = false;
    let raf = 0;
    let applying = false;
    let pending: DxfViewer | null = null;
    const created: DxfViewer[] = [];
    const urls = [left, right].map((text) =>
      URL.createObjectURL(new Blob([text], { type: "application/dxf" })),
    );
    setLoading(true);
    void (async () => {
      try {
        const [{ DxfViewer: Viewer }, THREE] = await Promise.all([
          import("dxf-viewer"),
          import("three"),
        ]);
        if (dead || !hostL.current || !hostR.current) return;
        const make = (host: HTMLDivElement) => {
          const viewer = new Viewer(host, {
            autoResize: true,
            antialias: true,
            clearColor: new THREE.Color("#f4f1ea"),
          });
          created.push(viewer);
          return viewer;
        };
        const pair = [make(hostL.current), make(hostR.current)];
        const load = async (viewer: DxfViewer, url: string) => {
          try {
            // Parse and build in a same-origin worker. If that worker cannot start, load on the page.
            await viewer.Load({
              url,
              fonts: viewerFontUrls(),
              workerFactory: dxfViewerWorker as unknown as () => Worker,
            });
          } catch (err) {
            if (dead) return;
            if (/webgl/i.test(err instanceof Error ? err.message : String(err))) throw err;
            await viewer.Load({ url, fonts: viewerFontUrls(), workerFactory: null });
          }
        };
        await Promise.all([load(pair[0]!, urls[0]!), load(pair[1]!, urls[1]!)]);
        if (dead) return;
        viewers.current = pair;
        const infos = new Map<string, LayerInfo>();
        for (const viewer of pair) {
          for (const layer of viewer.GetLayers(false)) {
            viewer.ShowLayer(layer.name, true);
            if (!infos.has(layer.name)) {
              infos.set(layer.name, { name: layer.name, color: layerSwatch(layer.color) });
            }
          }
        }
        layersRef.current([...infos.values()]);
        const apply = () => {
          raf = 0;
          const from = pending;
          pending = null;
          if (!from || dead || !linkedRef.current) return;
          const cam = from.GetCamera();
          const width = Math.abs(cam.right - cam.left) / (cam.zoom || 1);
          const fo = from.GetOrigin() ?? { x: 0, y: 0 };
          applying = true;
          try {
            for (const to of pair) {
              if (to === from) continue;
              const to0 = to.GetOrigin() ?? { x: 0, y: 0 };
              const view = mirroredView({ x: cam.position.x, y: cam.position.y, width }, fo, to0);
              to.SetView(new THREE.Vector3(view.x, view.y, 0), view.width);
              to.Render();
            }
          } finally {
            applying = false;
          }
        };
        for (const viewer of pair) {
          viewer.Subscribe("viewChanged", () => {
            if (applying || !linkedRef.current) return;
            pending = viewer;
            if (!raf) raf = requestAnimationFrame(apply);
          });
        }
        // Fit to the drawing extents (#31): geometry, checked against the header's EXTMIN/EXTMAX.
        let geometry: Bounds | null = null;
        for (const viewer of pair) geometry = unionBounds(geometry, viewer.GetBounds());
        const box =
          extentsForFit(geometry, unionBounds(headerExtents(left), headerExtents(right))) ??
          geometry;
        let auto = true;
        const fit = () => {
          if (!box) return;
          auto = true;
          applying = true;
          try {
            for (const viewer of pair) {
              const o = viewer.GetOrigin() ?? { x: 0, y: 0 };
              viewer.FitView(
                box.minX - o.x,
                box.maxX - o.x,
                box.minY - o.y,
                box.maxY - o.y,
                FIT_MARGIN,
              );
              viewer.Render();
            }
          } finally {
            applying = false;
          }
        };
        for (const viewer of pair) {
          viewer.Subscribe("viewChanged", () => {
            if (!applying) auto = false;
          });
          // The resize handle or the window changed the box: refit unless the person moved the view.
          viewer.Subscribe("resized", () => {
            if (auto) fit();
          });
        }
        // Turning Link zoom back on: the second pane takes the first pane's view.
        const sync = () => {
          pending = pair[0]!;
          apply();
        };
        handle.current = { fit, sync };
        fit();
        setLoading(false);
      } catch {
        if (!dead) failRef.current();
      }
    })();
    return () => {
      dead = true;
      if (raf) cancelAnimationFrame(raf);
      for (const viewer of created) viewer.Destroy();
      viewers.current = [];
      handle.current = null;
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [left, right, handle]);

  useEffect(() => {
    if (linked) handle.current?.sync();
  }, [linked, handle, loading]);

  useEffect(() => {
    for (const viewer of viewers.current) {
      for (const layer of viewer.GetLayers(false))
        viewer.ShowLayer(layer.name, !hidden.has(layer.name));
      viewer.Render();
    }
  }, [hidden, loading]);

  return (
    <div className="flex flex-col gap-1">
      {loading ? <p className="text-xs text-muted">Loading both drawings…</p> : null}
      <div className="flex flex-wrap gap-3" data-testid="compare-side-webgl">
        <div className="flex min-w-0 flex-1 flex-col gap-1" style={{ order: swapped ? 2 : 1 }}>
          <p className="text-xs text-muted">{swapped ? `B · ${leftLabel}` : `A · ${leftLabel}`}</p>
          <div ref={hostL} className={STAGE_CLASS} style={{ height }} />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1" style={{ order: swapped ? 1 : 2 }}>
          <p className="text-xs text-muted">
            {swapped ? `A · ${rightLabel}` : `B · ${rightLabel}`}
          </p>
          <div ref={hostR} className={STAGE_CLASS} style={{ height }} />
        </div>
      </div>
    </div>
  );
}

export function DrawingCompare({
  leftDrawingId,
  leftRevisionId,
  rightDrawingId,
  rightRevisionId,
  onBack,
}: {
  leftDrawingId: string;
  leftRevisionId?: string;
  rightDrawingId?: string;
  rightRevisionId?: string;
  onBack: () => void;
}) {
  const query = useQuery({
    queryKey: ["drawing-compare", leftDrawingId, leftRevisionId, rightDrawingId, rightRevisionId],
    queryFn: () =>
      compareDrawingFiles({
        data: { leftDrawingId, leftRevisionId, rightDrawingId, rightRevisionId },
      }),
  });
  const [mode, setMode] = useState<Mode>("side");
  const [swapped, setSwapped] = useState(false);
  const route = useRouteContext({ strict: false }) as { sessionUser?: { id?: string } | null };
  const userId = route.sessionUser?.id ?? "";
  // One Layers choice covers A and B. It is remembered for this person and this pair of files.
  const layerFile = useMemo(
    () =>
      `compare:${[
        `${leftDrawingId}@${leftRevisionId ?? ""}`,
        `${rightDrawingId ?? leftDrawingId}@${rightRevisionId ?? ""}`,
      ]
        .sort()
        .join("|")}`,
    [leftDrawingId, leftRevisionId, rightDrawingId, rightRevisionId],
  );
  const [visibility, setVisibility] = useState<LayerVisibility>(showAllLayers());
  const visibilityRef = useRef(visibility);
  visibilityRef.current = visibility;
  // Link zoom starts on (server and first paint agree), then takes this person's saved choice.
  const [linked, setLinked] = useState(true);
  useEffect(() => {
    try {
      setLinked(loadZoomLink(localStorage, userId));
    } catch {
      setLinked(true);
    }
  }, [userId]);
  useEffect(() => {
    let next = showAllLayers();
    try {
      const raw = localStorage.getItem(layerStorageKey(userId, layerFile));
      next = { hidden: parseHidden(raw), solo: null, before: null };
    } catch {
      next = showAllLayers();
    }
    visibilityRef.current = next;
    setVisibility(next);
  }, [userId, layerFile]);
  const [page, setPage] = useState(0);
  const [flatError, setFlatError] = useState("");
  const [webgl, setWebgl] = useState(() => webglAvailable());
  const [client, setClient] = useState<CompareClient | null>(null);
  const [texts, setTexts] = useState<{ left: string; right: string } | null>(null);
  const [flats, setFlats] = useState<{ a: FlatScene; b: FlatScene } | null>(null);
  const [overlay, setOverlay] = useState<OverlayPart[] | null>(null);
  const [viewerLayers, setViewerLayers] = useState<LayerInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const webglHandle = useRef<WebglHandle | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const data = query.data && "left" in query.data ? query.data : null;

  // One worker per open Compare. It parses and diffs; the page only draws.
  useEffect(() => {
    const started = startCompareWorker() ?? inlineCompareClient();
    setClient(started);
    return () => started.close();
  }, []);

  const session = useMemo(() => {
    if (!client || !data?.available || !data.leftDxfBase64 || !data.rightDxfBase64) return null;
    return new CompareSession(client, "left", "right", data.leftDxfBase64, data.rightDxfBase64);
  }, [client, data]);

  useEffect(() => {
    if (!session) {
      setTexts(null);
      setFlats(null);
      setOverlay(null);
      return;
    }
    let dead = false;
    setFlatError("");
    setBusy(true);
    void (async () => {
      try {
        const got = await session.forMode(mode, webgl, swapped);
        const t = await session.texts();
        if (dead) return;
        setTexts(t);
        if (got.flats) setFlats(got.flats);
        if (got.overlay) setOverlay(got.overlay);
      } catch (err) {
        if (dead) return;
        // The worker could not start (or its script was refused). Run the same steps on the page.
        if (client && client.failed) {
          setClient(inlineCompareClient());
          return;
        }
        setFlatError(err instanceof Error ? err.message : "Could not draw those drawings.");
      } finally {
        if (!dead) setBusy(false);
      }
    })();
    return () => {
      dead = true;
    };
  }, [session, client, mode, webgl, swapped]);

  // A swap changes which flat scene is A. Drop the stale pair so the canvases never show it.
  useEffect(() => {
    setFlats(null);
    setOverlay(null);
  }, [swapped, session]);

  // The union of A's and B's layers, each with its drawing color when one is known.
  const layerInfos = useMemo(() => {
    const infos = new Map<string, LayerInfo>();
    const add = (name: string, color?: string) => {
      const have = infos.get(name);
      if (!have) infos.set(name, { name, color: color ?? LAYER_FALLBACK_COLOR });
      else if (color && have.color === LAYER_FALLBACK_COLOR) have.color = color;
    };
    for (const layer of viewerLayers) add(layer.name, layer.color);
    for (const layer of flats?.a.layers ?? []) add(layer.name, layer.color);
    for (const layer of flats?.b.layers ?? []) add(layer.name, layer.color);
    for (const part of overlay ?? []) add(part.layer);
    return [...infos.values()];
  }, [viewerLayers, flats, overlay]);
  const layerNames = useMemo(() => layerInfos.map((layer) => layer.name), [layerInfos]);
  const hiddenSet = useMemo(() => new Set(visibility.hidden), [visibility.hidden]);
  const commitLayers = useCallback(
    (next: LayerVisibility) => {
      visibilityRef.current = next;
      setVisibility(next);
      try {
        localStorage.setItem(layerStorageKey(userId, layerFile), serializeHidden(next));
      } catch {
        // The drawings still update when this browser refuses storage.
      }
    },
    [userId, layerFile],
  );

  // 2D views share one pan and zoom store. Fit uses the union of both drawings.
  // Linked: pane B draws from the same store as pane A. Independent: B has its own.
  const store = useMemo(() => new ViewStore({ cx: 0, cy: 0, scale: 1 }), []);
  const storeB = useMemo(() => new ViewStore({ cx: 0, cy: 0, scale: 1 }), []);
  const box = useMemo(() => {
    if (mode === "side") {
      if (!flats) return null;
      const geometry = unionBounds(sceneBox(flats.a), sceneBox(flats.b));
      const header = texts
        ? unionBounds(headerExtents(texts.left), headerExtents(texts.right))
        : null;
      return extentsForFit(geometry, header) ?? geometry;
    }
    if (overlay) {
      let b: Bounds | null = null;
      for (const part of overlay) {
        for (const arr of [part.lines, part.triangles, part.points]) {
          for (let i = 0; i + 1 < arr.length; i += 2) {
            const x = arr[i]!;
            const y = arr[i + 1]!;
            b = b
              ? {
                  minX: Math.min(b.minX, x),
                  maxX: Math.max(b.maxX, x),
                  minY: Math.min(b.minY, y),
                  maxY: Math.max(b.maxY, y),
                }
              : { minX: x, maxX: x, minY: y, maxY: y };
          }
        }
      }
      return b;
    }
    return null;
  }, [mode, flats, overlay, texts]);
  const { height, available, setHeight, resetHeight, anchorRef } = useViewerHeight();
  // Fit fits both panes. A pane the person has moved is only refitted by the Fit button.
  const fit2d = useCallback(
    (onlyAuto = false) => {
      const hosts = root.current?.querySelectorAll<HTMLElement>(
        "[data-compare-stage] [data-stage-host]",
      );
      const first = hosts?.[0];
      const second = hosts?.[1] ?? first;
      const fitOne = (target: ViewStore, host: HTMLElement | undefined) => {
        if (onlyAuto && !target.auto) return;
        target.fit(
          fitView(box, host?.clientWidth || 640, host?.clientHeight || height, FIT_MARGIN),
        );
      };
      fitOne(store, first);
      fitOne(storeB, second);
    },
    [box, store, storeB, height],
  );
  useEffect(() => {
    if (box) fit2d();
  }, [box, fit2d]);
  // A new height or page width refits, unless the person has panned or zoomed since the last Fit.
  useEffect(() => {
    const hosts = root.current?.querySelectorAll<HTMLElement>(
      "[data-compare-stage] [data-stage-host]",
    );
    if (!hosts?.length || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (box) fit2d(true);
    });
    hosts.forEach((host) => ro.observe(host));
    return () => ro.disconnect();
  }, [box, fit2d, mode, linked]);
  function chooseLinked(next: boolean) {
    // Going independent: pane B starts where the shared view is. Going linked: B follows A.
    if (!next) {
      storeB.set(store.get());
      storeB.auto = store.auto;
    }
    setLinked(next);
    try {
      saveZoomLink(localStorage, userId, next);
    } catch {
      // The choice still applies for this visit when storage is refused.
    }
  }

  const changes = (overlay ?? []).filter((part) => part.kind !== "both");
  const pageCount = Math.max(1, Math.ceil(changes.length / 8));
  const shown = changes.slice(page * 8, page * 8 + 8);
  const leftLabel = swapped ? data?.right.filename : data?.left.filename;
  const rightLabel = swapped ? data?.left.filename : data?.right.filename;

  // Side by side lines both drawings up in drawing coordinates. Overlay draws the cached diff.
  const paintA = useMemo<Painter | null>(
    () => (flats ? shiftedPainter(flats.a, hiddenSet) : null),
    [flats, hiddenSet],
  );
  const paintB = useMemo<Painter | null>(
    () => (flats ? shiftedPainter(flats.b, hiddenSet) : null),
    [flats, hiddenSet],
  );
  const paintBoth = useMemo<Painter | null>(() => {
    if (!overlay) return null;
    return (ctx, view, width, height) =>
      paintOverlay(ctx as unknown as OverlayCanvas, overlay, view, width, height, hiddenSet);
  }, [overlay, hiddenSet]);

  return (
    <div ref={root} className="flex flex-col gap-3" data-testid="drawing-compare">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={onBack}>
          Back
        </Button>
        <div role="tablist" aria-label="Compare" className="flex gap-1">
          {(
            [
              ["side", "Side by side"],
              ["overlay", "Overlay"],
              ["changes", "Changes"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={mode === id}
              className="h-8 rounded-sm border border-border px-2 text-xs aria-selected:font-semibold aria-selected:underline"
              onClick={() => {
                setMode(id);
                setPage(0);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => {
            if (mode === "side" && webgl) webglHandle.current?.fit();
            else fit2d();
          }}
        >
          Fit
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => setSwapped((value) => !value)}
        >
          Swap A/B
        </Button>
        {mode === "side" ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            aria-pressed={linked}
            title={
              linked
                ? "Zoom and pan move both drawings together. Click for independent zoom."
                : "Each drawing zooms and pans on its own. Click to link them."
            }
            data-testid="compare-link-zoom"
            onClick={() => chooseLinked(!linked)}
          >
            {linked ? "Link zoom: on" : "Link zoom: off"}
          </Button>
        ) : null}
        <DrawingLayers
          layers={layerInfos.map((layer) => ({
            name: layer.name,
            color: layer.color,
            on: isLayerVisible(visibility, layer.name),
            solo: visibility.solo === layer.name,
          }))}
          onToggle={(name) => commitLayers(toggleLayer(visibilityRef.current, name))}
          onSolo={(name) => commitLayers(soloLayer(visibilityRef.current, name, layerNames))}
          onAll={() => commitLayers(showAllLayers())}
          onNone={() => commitLayers(hideAllLayers(layerNames))}
        />
      </div>
      {query.isError ? (
        <p className="text-sm text-danger">Could not compare those drawings.</p>
      ) : null}
      {isEngineeringNotFound(query.data) ? <p className="text-sm">Not found</p> : null}
      {query.data && "message" in query.data && query.data.message ? (
        <p className="text-sm">{query.data.message}</p>
      ) : null}
      {flatError ? <p className="text-sm text-danger">{flatError}</p> : null}
      {data ? (
        <p className="text-sm">
          A {leftLabel} · {formatBytes(swapped ? data.right.size : data.left.size)} · B {rightLabel}{" "}
          · {formatBytes(swapped ? data.left.size : data.right.size)}
        </p>
      ) : null}
      {busy && needsDiff(mode) && !overlay ? (
        <p className="text-xs text-muted">Finding the changes…</p>
      ) : null}
      {mode === "side" || mode === "overlay" ? (
        <div ref={anchorRef} className="flex flex-col">
          {mode === "side" && webgl && texts ? (
            <WebglPair
              left={texts.left}
              right={texts.right}
              swapped={swapped}
              leftLabel={data?.left.filename ?? ""}
              rightLabel={data?.right.filename ?? ""}
              hidden={hiddenSet}
              linked={linked}
              onLayers={setViewerLayers}
              onFail={() => setWebgl(false)}
              handle={webglHandle}
              height={height}
            />
          ) : null}
          {mode === "side" && !webgl && paintA && paintB ? (
            <div className="flex flex-wrap gap-3" data-compare-stage>
              <Stage
                label={`A · ${leftLabel ?? ""}`}
                testId="compare-side-a"
                store={store}
                painter={paintA}
                height={height}
              />
              <Stage
                label={`B · ${rightLabel ?? ""}`}
                testId="compare-side-b"
                store={linked ? store : storeB}
                painter={paintB}
                height={height}
              />
            </div>
          ) : null}
          {mode === "overlay" && paintBoth ? (
            <div data-testid="compare-overlay" data-compare-stage>
              <OverlayLegend />
              <Stage
                label="Overlay"
                testId="compare-overlay-canvas"
                store={store}
                painter={paintBoth}
                height={height}
              />
            </div>
          ) : null}
          <ViewerResizeHandle
            height={height}
            available={available}
            onChange={setHeight}
            onReset={resetHeight}
          />
        </div>
      ) : null}
      {mode === "changes" && overlay ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm">
            {changes.length} changed · {overlay.filter((part) => part.kind === "both").length}{" "}
            unchanged. Nothing is merged.
          </p>
          {shown.map((part) => (
            <p key={`${part.kind}-${part.layer}`} className="text-sm">
              {part.kind === "onlyB" ? "added" : "removed"} · {overlayWords(part.kind)} ·{" "}
              {part.layer}
            </p>
          ))}
          <div className="flex w-fit items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={page <= 0}
              onClick={() => setPage((value) => value - 1)}
            >
              Previous
            </Button>
            <span className="text-xs text-muted">
              Page {page + 1} of {pageCount}
            </span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={page + 1 >= pageCount}
              onClick={() => setPage((value) => value + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
