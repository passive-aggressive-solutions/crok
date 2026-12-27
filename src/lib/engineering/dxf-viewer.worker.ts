/**
 * dxf-viewer's own load worker, for the WebGL Compare viewers. It fetches the page's blob: DXF,
 * parses it, and builds the scene off the main thread, then hands the buffers back.
 * Same-origin module script, allowed by worker-src 'self'. Fonts are the hashed app asset URLs.
 */
import { DxfWorker } from "dxf-viewer/src/DxfWorker.js";

new DxfWorker(self, true);
