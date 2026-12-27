/** Preview copy and caps. No server imports, so a screen can read them. */
export const PREVIEW_BROWSER_MAX = 8 * 1024 * 1024;

/**
 * One code per failure. The log line is `reason=<code>` and nothing else,
 * so a drawing name or a vault path never lands in the log.
 */
export type PreviewReason =
  | "converter_missing"
  | "invalid_dwg"
  | "unsupported_version"
  | "convert_timeout"
  | "too_large"
  | "missing_file"
  | "viewer_failed"
  | "webgl_unavailable"
  | "unavailable";

export const PREVIEW_MESSAGE: Record<PreviewReason, string> = {
  converter_missing: "Converter not installed, download instead.",
  invalid_dwg: "Not a valid DWG file, download instead.",
  unsupported_version: "Unsupported DWG version, download instead.",
  convert_timeout: "Conversion timed out, download instead.",
  too_large: "File too large to preview, download instead.",
  missing_file: "File missing from the vault.",
  viewer_failed: "Viewer could not draw this file, download instead.",
  webgl_unavailable:
    "Basic view. This browser blocked WebGL, so the drawing is shown without it. Allow WebGL for this site (in LibreWolf, use the WebGL icon in the address bar) and reload for the full view.",
  unavailable: "Preview not available, download instead.",
};

/** Shown over the basic view when the WebGL viewer threw for a reason other than WebGL. */
export const BASIC_VIEW_AFTER_ERROR = "Basic view. The full viewer could not draw this file, so it is shown without it.";

export const PREVIEW_UNAVAILABLE = PREVIEW_MESSAGE.unavailable;

export function logPreviewReason(reason: PreviewReason): void {
  console.error(`[drawing-preview] reason=${reason}`);
}
