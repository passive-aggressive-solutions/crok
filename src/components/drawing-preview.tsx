import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouteContext } from "@tanstack/react-router";
import type { DxfViewer } from "dxf-viewer";
import { saveVaultDownload } from "@/components/drawing-download";
import { DrawingLayers } from "@/components/drawing-layers";
import { Button } from "@/components/ui/button";
import { vaultTypeLabel } from "@/lib/engineering/file-type";
import type { PreviewResult } from "@/lib/engineering/preview";
import { sanitizeDxfForViewer } from "@/lib/engineering/dxf-sanitize";
import { BASIC_VIEW_AFTER_ERROR, logPreviewReason, PREVIEW_MESSAGE, type PreviewReason } from "@/lib/engineering/preview-limits";
import { viewerFontUrls } from "@/lib/engineering/viewer-fonts";
import { viewerFailureReason, webglAvailable } from "@/lib/engineering/webgl-support";
import type { BasicDxfView } from "@/lib/engineering/dxf-basic-view";
import type { Bounds } from "@/lib/engineering/dxf-flat";
import { entityBounds, extentsForFit, FIT_MARGIN, headerExtents, shiftBounds } from "@/lib/engineering/dxf-extents";
import type { ViewProjector } from "@/lib/engineering/markup-shapes";
import { fitAndRender, ZOOM_IN, ZOOM_OUT, zoomAboutCenter, type ToolbarViewer } from "@/lib/engineering/viewer-zoom";
import {
  hideAllLayers,
  isLayerVisible,
  layerSwatch,
  loadLayerVisibility,
  paintLayers,
  showAllLayers,
  soloLayer,
  toggleLayer,
  writeLayerVisibility,
  type LayerInfo,
  type LayerPainter,
  type LayerVisibility,
} from "@/lib/engineering/layer-visibility";
import { MarkupSurface, type MarkupStore } from "@/components/drawing-markup";
import { useViewerHeight, ViewerResizeHandle } from "@/components/viewer-resize";

/** DxfViewer.SetView wants a Vector3 and only reads x and y. */
function toolbar(viewer: DxfViewer): ToolbarViewer {
  return {
    GetCamera: () => viewer.GetCamera(),
    SetView: (center, width) => {
      const point = viewer.GetCamera().position.clone();
      point.set(center.x, center.y, center.z);
      viewer.SetView(point, width);
    },
    FitView: (minX, maxX, minY, maxY, padding) => viewer.FitView(minX, maxX, minY, maxY, padding),
    Render: () => viewer.Render(),
  };
}

function localExtents(entityWorld: Bounds | null, origin: { x: number; y: number }, dxfText: string | null): Bounds | null {
  const header = dxfText ? headerExtents(dxfText) : null;
  const entity = entityWorld ? shiftBounds(entityWorld, origin) : null;
  return extentsForFit(entity, header ? shiftBounds(header, origin) : null);
}

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function textOf(base64: string): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytesOf(base64));
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function DrawingPreview({
  preview,
  onBack,
  onCompare,
  markupStore,
}: {
  preview: PreviewResult;
  onBack: () => void;
  onCompare?: () => void;
  /** Tests and previews pass their own. The signed-in server calls are the default. */
  markupStore?: MarkupStore;
}) {
  const host = useRef<HTMLDivElement>(null);
  const autoFitRef = useRef(true);
  const extentsRef = useRef<Bounds | null>(null);
  const viewerRef = useRef<DxfViewer | null>(null);
  const { height, available, setHeight, resetHeight, anchorRef } = useViewerHeight();
  const route = useRouteContext({ strict: false }) as { sessionUser?: { id?: string } | null };
  const userId = route.sessionUser?.id ?? "";
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const fileIdRef = useRef(preview.drawingId);
  fileIdRef.current = preview.drawingId;
  const catalogRef = useRef<LayerInfo[]>([]);
  const visibilityRef = useRef<LayerVisibility>(showAllLayers());
  const [catalog, setCatalog] = useState<LayerInfo[]>([]);
  const [visibility, setVisibility] = useState<LayerVisibility>(showAllLayers());
  const basicRef = useRef<BasicDxfView | null>(null);
  const [failed, setFailed] = useState<PreviewReason | null>(null);
  const [basic, setBasic] = useState<PreviewReason | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [downloadNote, setDownloadNote] = useState<string | null>(null);
  const [dxfText, setDxfText] = useState<string | null>(null);

  useEffect(() => {
    if (!preview.available || !preview.bodyBase64 || preview.media !== "dxf") return;
    const safe = sanitizeDxfForViewer(textOf(preview.bodyBase64));
    setBasic(null);
    if (!safe.ok) {
      logPreviewReason("viewer_failed");
      setFailed("viewer_failed");
      return;
    }
    setFailed(null);
    setDxfText(safe.text);
    const blob = new Blob([safe.text], { type: "application/dxf" });
    const nextUrl = URL.createObjectURL(blob);
    setUrl(nextUrl);
    let dead = false;
    let created: DxfViewer | null = null;
    let basicView: BasicDxfView | null = null;
    let onResized: (() => void) | null = null;
    let onViewChanged: (() => void) | null = null;
    const rememberLayers = (infos: LayerInfo[], show: (name: string, on: boolean) => void, render: () => void) => {
      if (dead) return;
      const layerNames = infos.map((layer) => layer.name);
      let next = showAllLayers();
      try {
        next = loadLayerVisibility(localStorage, userIdRef.current, fileIdRef.current, layerNames);
      } catch {
        next = showAllLayers();
      }
      catalogRef.current = infos;
      visibilityRef.current = next;
      setCatalog(infos);
      setVisibility(next);
      paintLayers({ show, render }, layerNames, next);
    };
    // No WebGL (LibreWolf blocks it per site by default): draw the same scene on a 2D canvas.
    const showBasic = async (reason: PreviewReason) => {
      const [{ buildFlatScene }, { BasicDxfView }] = await Promise.all([
        import("@/lib/engineering/dxf-flat"),
        import("@/lib/engineering/dxf-basic-view"),
      ]);
      const flat = await buildFlatScene(safe.text);
      if (dead || !host.current) return;
      const origin = flat.origin ?? { x: 0, y: 0 };
      const local = entityBounds(flat);
      const world = local
        ? { minX: local.minX + origin.x, maxX: local.maxX + origin.x, minY: local.minY + origin.y, maxY: local.maxY + origin.y }
        : null;
      const box = localExtents(world, origin, safe.text) ?? flat.bounds;
      extentsRef.current = box;
      autoFitRef.current = true;
      basicView = new BasicDxfView(host.current, flat, box);
      basicRef.current = basicView;
      rememberLayers(
        flat.layers.map((layer) => ({ name: layer.name, color: layer.color })),
        (name, on) => basicView?.ShowLayer(name, on),
        () => basicView?.Render(),
      );
      setBasic(reason);
      setFailed(null);
    };
    const fallBack = async (reason: PreviewReason) => {
      logPreviewReason(reason);
      try {
        await showBasic(reason);
      } catch {
        if (!dead) {
          logPreviewReason("viewer_failed");
          setFailed("viewer_failed");
        }
      }
    };
    void (async () => {
      if (!webglAvailable()) {
        await fallBack("webgl_unavailable");
        return;
      }
      try {
        const [{ DxfViewer }, THREE] = await Promise.all([import("dxf-viewer"), import("three")]);
        if (dead || !host.current) return;
        const viewer = new DxfViewer(host.current, {
          autoResize: true,
          antialias: true,
          clearColor: new THREE.Color("#f4f1ea"),
        });
        created = viewer;
        viewerRef.current = viewer;
        // Parse on the main thread. A worker would need worker-src blob:. Fonts come from hashed app assets.
        await viewer.Load({ url: nextUrl, fonts: viewerFontUrls(), workerFactory: null });
        if (dead) return;
        const bounds = viewer.GetBounds();
        const origin = viewer.GetOrigin() ?? { x: 0, y: 0 };
        const box =
          localExtents(bounds, origin, safe.text) ??
          (bounds
            ? { minX: bounds.minX - origin.x, maxX: bounds.maxX - origin.x, minY: bounds.minY - origin.y, maxY: bounds.maxY - origin.y }
            : null);
        extentsRef.current = box;
        autoFitRef.current = true;
        let fitting = false;
        const applyFit = () => {
          if (!box) return;
          fitting = true;
          autoFitRef.current = true;
          fitAndRender(toolbar(viewer), box, FIT_MARGIN);
          fitting = false;
        };
        onResized = () => {
          if (autoFitRef.current) applyFit();
        };
        onViewChanged = () => {
          if (!fitting) autoFitRef.current = false;
        };
        viewer.Subscribe("resized", onResized);
        viewer.Subscribe("viewChanged", onViewChanged);
        applyFit();
        const listed = [...viewer.GetLayers(false)];
        rememberLayers(
          listed.map((layer) => ({ name: layer.name, color: layerSwatch(layer.color) })),
          (name, on) => viewer.ShowLayer(name, on),
          () => viewer.Render(),
        );
        setFailed(null);
      } catch (error) {
        if (dead) return;
        created?.Destroy();
        created = null;
        viewerRef.current = null;
        await fallBack(viewerFailureReason(error));
      }
    })();
    return () => {
      dead = true;
      if (created && onResized) created.Unsubscribe("resized", onResized);
      if (created && onViewChanged) created.Unsubscribe("viewChanged", onViewChanged);
      created?.Destroy();
      basicView?.Destroy();
      viewerRef.current = null;
      basicRef.current = null;
      catalogRef.current = [];
      visibilityRef.current = showAllLayers();
      URL.revokeObjectURL(nextUrl);
    };
  }, [preview.available, preview.bodyBase64, preview.drawingId, preview.media, preview.revisionId]);

  useEffect(() => {
    if (preview.media === "pdf" || preview.media === "image") {
      if (!preview.bodyBase64) return;
      const type = preview.media === "pdf" ? "application/pdf" : "image/*";
      const next = URL.createObjectURL(new Blob([bytesOf(preview.bodyBase64)], { type }));
      setUrl(next);
      return () => URL.revokeObjectURL(next);
    }
    return undefined;
  }, [preview.bodyBase64, preview.media, preview.revisionId]);

  function fit() {
    autoFitRef.current = true;
    if (basicRef.current) {
      basicRef.current.Fit();
      return;
    }
    const viewer = viewerRef.current;
    const box = extentsRef.current;
    const bounds = viewer?.GetBounds();
    const origin = viewer?.GetOrigin() ?? { x: 0, y: 0 };
    const used =
      box ??
      (bounds
        ? { minX: bounds.minX - origin.x, maxX: bounds.maxX - origin.x, minY: bounds.minY - origin.y, maxY: bounds.maxY - origin.y }
        : null);
    if (viewer && used) fitAndRender(toolbar(viewer), used, FIT_MARGIN);
  }

  function zoom(factor: number) {
    autoFitRef.current = false;
    if (basicRef.current) {
      basicRef.current.Zoom(factor);
      return;
    }
    const viewer = viewerRef.current;
    if (!viewer) return;
    zoomAboutCenter(toolbar(viewer), factor);
  }

  const hiddenLayers = useMemo(() => new Set(visibility.hidden), [visibility.hidden]);
  const names = catalog.map((layer) => layer.name);
  function viewPainter(): LayerPainter {
    return {
      show(name, on) {
        viewerRef.current?.ShowLayer(name, on);
        basicRef.current?.ShowLayer(name, on);
      },
      render() {
        viewerRef.current?.Render();
        basicRef.current?.Render();
      },
    };
  }
  function commit(next: LayerVisibility) {
    visibilityRef.current = next;
    setVisibility(next);
    paintLayers(viewPainter(), names, next);
    try {
      writeLayerVisibility(localStorage, userIdRef.current, fileIdRef.current, next);
    } catch {
      // The drawing still updates when this browser refuses storage.
    }
  }
  /** Drawing coordinates to canvas pixels for whichever view is up, so the mark layer follows pan and zoom. */
  const getProjector = useCallback((): ViewProjector | null => {
    if (basicRef.current) return basicRef.current.projector();
    const viewer = viewerRef.current;
    if (!viewer) return null;
    const o = viewer.GetOrigin() ?? { x: 0, y: 0 };
    return {
      toScreen: (x, y) => viewer.SceneToCanvasCoord(x - o.x, y - o.y),
      toWorld: (px, py) => {
        const s = viewer.CanvasToSceneCoord(px, py);
        return { x: s.x + o.x, y: s.y + o.y };
      },
    };
  }, []);

  const showDxf = preview.available && preview.media === "dxf";
  const message = !preview.available ? preview.message || PREVIEW_MESSAGE.unavailable : failed
      ? PREVIEW_MESSAGE[failed]
      : basic
        ? basic === "webgl_unavailable"
          ? PREVIEW_MESSAGE.webgl_unavailable
          : BASIC_VIEW_AFTER_ERROR
        : "";
  return (
    <div className="flex flex-col gap-3" data-testid="drawing-preview">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={onBack}>
          Back
        </Button>
        {onCompare ? (
          <Button type="button" size="sm" variant="secondary" onClick={onCompare}>
            Compare with previous
          </Button>
        ) : null}
        <p className="text-sm">
          {preview.filename} · {formatBytes(preview.size)}
          {preview.checkedOutBy ? ` · out ${preview.checkedOutByName || "a teammate"}` : ""}
        </p>
      </div>
      {preview.available && preview.media === "dxf" ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="secondary" aria-label="Fit" title="Fit" onClick={fit}>
            Fit
          </Button>
          <Button type="button" size="sm" variant="secondary" aria-label="Zoom in" title="Zoom in" onClick={() => zoom(ZOOM_IN)}>
            Zoom in
          </Button>
          <Button type="button" size="sm" variant="secondary" aria-label="Zoom out" title="Zoom out" onClick={() => zoom(ZOOM_OUT)}>
            Zoom out
          </Button>
          <DrawingLayers
            layers={catalog.map((layer) => ({
              name: layer.name,
              color: layer.color,
              on: isLayerVisible(visibility, layer.name),
              solo: visibility.solo === layer.name,
            }))}
            onToggle={(name) => commit(toggleLayer(visibilityRef.current, name))}
            onSolo={(name) => commit(soloLayer(visibilityRef.current, name, names))}
            onAll={() => commit(showAllLayers())}
            onNone={() => commit(hideAllLayers(names))}
          />
        </div>
      ) : null}
      {message ? <p className="text-sm">{message}</p> : null}
      {showDxf ? (
        <div ref={anchorRef} className="flex flex-col">
          <MarkupSurface
            drawingId={preview.drawingId}
            revisionId={preview.revisionId}
            dxfText={dxfText}
            getProjector={getProjector}
            hiddenLayers={hiddenLayers}
            store={markupStore}
            viewportHeight={height}
          >
            <div ref={host} className="h-full w-full border border-border bg-[#f4f1ea]" />
          </MarkupSurface>
          <ViewerResizeHandle height={height} available={available} onChange={setHeight} onReset={resetHeight} />
        </div>
      ) : null}
      {preview.available && preview.media === "pdf" && url ? (
        <iframe title={preview.filename} src={url} className="h-80 w-full border border-border" />
      ) : null}
      {preview.available && preview.media === "image" && url ? (
        <img alt={preview.filename} src={url} className="h-auto max-h-80 w-auto" />
      ) : null}
      {preview.available && preview.media === "file" ? (
        <div className="flex w-fit max-w-full flex-col gap-2 rounded-sm border border-border p-3" data-testid="vault-file-card">
          <dl className="grid w-fit grid-cols-[auto_auto] gap-x-3 gap-y-1 text-sm">
            <dt className="text-xs text-muted">Name</dt>
            <dd className="break-all">{preview.filename}</dd>
            <dt className="text-xs text-muted">Type</dt>
            <dd>{vaultTypeLabel(preview.filename)}</dd>
            <dt className="text-xs text-muted">Size</dt>
            <dd>{formatBytes(preview.size)}</dd>
            <dt className="text-xs text-muted">Revision</dt>
            <dd>{preview.revisionLabel || "—"}</dd>
          </dl>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="w-fit"
            onClick={() => {
              setDownloadNote(null);
              void saveVaultDownload(preview.drawingId, preview.revisionId, false).catch((err: unknown) =>
                setDownloadNote(err instanceof Error ? err.message : "Could not download."),
              );
            }}
          >
            Download
          </Button>
          <p className="text-xs text-muted">No inline preview for this type. Download it to open it.</p>
          {downloadNote ? <p role="alert" className="text-xs">{downloadNote}</p> : null}
        </div>
      ) : null}
      {preview.media === "file" ? null : (
        <p className="text-xs text-muted">Drag to pan. The wheel zooms. A large file stays as a description.</p>
      )}
    </div>
  );
}
