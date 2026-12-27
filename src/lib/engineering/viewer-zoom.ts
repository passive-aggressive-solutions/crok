/**
 * Toolbar zoom and fit for the vault drawing viewer.
 * DxfViewer.SetView and FitView move the camera and do not draw. The wheel draws
 * because OrbitControls emits "change", and that listener calls Render(). A button
 * has to take that same draw step, or the new width sits on the camera until the
 * next wheel paints every click at once.
 */

export const ZOOM_IN = 0.8;
export const ZOOM_OUT = 1.25;

export type ViewCamera = {
  left: number;
  right: number;
  zoom: number;
  position: { x: number; y: number; z: number };
};

export type ViewBox = { minX: number; maxX: number; minY: number; maxY: number };

/** The slice of DxfViewer the Fit / Zoom toolbar uses. */
export interface ToolbarViewer {
  GetCamera(): ViewCamera;
  SetView(center: { x: number; y: number; z: number }, width: number): void;
  FitView(minX: number, maxX: number, minY: number, maxY: number, padding?: number): void;
  Render(): void;
}

/** Scene width on screen. Wheel zoom changes camera.zoom; SetView folds that into the frustum. */
export function viewWidth(camera: ViewCamera): number {
  return Math.abs(camera.right - camera.left) / (camera.zoom || 1);
}

/**
 * Zoom about the viewport center and draw on this call.
 * factor below 1 zooms in. The center stays put, the same way a wheel zoom at
 * the middle of the canvas does.
 */
export function zoomAboutCenter(viewer: ToolbarViewer, factor: number): void {
  const camera = viewer.GetCamera();
  const width = Math.max(1, viewWidth(camera) * factor);
  viewer.SetView({ x: camera.position.x, y: camera.position.y, z: camera.position.z }, width);
  viewer.Render();
}

/** Fit the box, then draw. FitView alone leaves the previous frame on the canvas. */
export function fitAndRender(viewer: ToolbarViewer, box: ViewBox, padding: number): void {
  viewer.FitView(box.minX, box.maxX, box.minY, box.maxY, padding);
  viewer.Render();
}
