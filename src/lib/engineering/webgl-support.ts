/**
 * The drawing viewer is WebGL only. A browser that blocks WebGL (LibreWolf asks per site,
 * and a locked-down profile or a remote desktop may have none) cannot draw any DXF or DWG,
 * however good the file is. Say that, instead of blaming the file.
 */
import type { PreviewReason } from "./preview-limits.ts";

type ProbeCanvas = {
  getContext: (kind: string) => unknown;
};

type ProbeDocument = { createElement: (tag: string) => unknown };

/** True when the browser hands out a WebGL context. Never throws. */
export function webglAvailable(doc: ProbeDocument | undefined = typeof document === "undefined" ? undefined : document): boolean {
  if (!doc) return false;
  try {
    const canvas = doc.createElement("canvas") as ProbeCanvas;
    const gl = (canvas.getContext("webgl2") ?? canvas.getContext("webgl") ?? canvas.getContext("experimental-webgl")) as {
      getExtension?: (name: string) => { loseContext?: () => void } | null;
    } | null;
    if (!gl) return false;
    gl.getExtension?.("WEBGL_lose_context")?.loseContext?.();
    return true;
  } catch {
    return false;
  }
}

/** The reason code for a viewer error. A WebGL error names WebGL, and anything else is the file. */
export function viewerFailureReason(error: unknown): PreviewReason {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /webgl/i.test(text) ? "webgl_unavailable" : "viewer_failed";
}

/** True when the browser hands out a WebGL2 context. MapLibre 6's globe needs this. */
export function webgl2Available(doc: ProbeDocument | undefined = typeof document === "undefined" ? undefined : document): boolean {
  if (!doc) return false;
  try {
    const canvas = doc.createElement("canvas") as ProbeCanvas;
    const gl = canvas.getContext("webgl2") as {
      getExtension?: (name: string) => { loseContext?: () => void } | null;
    } | null;
    if (!gl) return false;
    gl.getExtension?.("WEBGL_lose_context")?.loseContext?.();
    return true;
  } catch {
    return false;
  }
}
