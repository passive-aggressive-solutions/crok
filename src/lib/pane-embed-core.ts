/**
 * Spreadsheet and Windows stay inside a split pane.
 * The spreadsheet overlay is position:fixed. On the top page that box is the
 * window, so after a swap it covers every pane. A measured pane box does not.
 * Windows in a pane is an iframe. A popup or a fullscreen request leaves the pane.
 */

export type PaneBox = { left: number; top: number; width: number; height: number };

export type OfficeKeepMode = "viewport" | "frame" | "pane" | "hidden";

export type WindowsEmbedMode = "popup" | "pane" | "hidden";

/** How the spreadsheet overlay is placed. */
export function officeKeepMode(input: { embedded: boolean; splitOn: boolean; mainIsFrame: boolean }): OfficeKeepMode {
  if (input.embedded) return "frame";
  if (input.splitOn && input.mainIsFrame) return "hidden";
  if (input.splitOn) return "pane";
  return "viewport";
}

/**
 * Popup only when this page is the whole window.
 * A split pane embeds the desktop. The adopted main frame already has it.
 */
export function windowsEmbedMode(input: { embedded: boolean; splitOn: boolean; mainIsFrame: boolean }): WindowsEmbedMode {
  if (input.embedded) return "pane";
  if (input.splitOn && input.mainIsFrame) return "hidden";
  if (input.splitOn) return "pane";
  return "popup";
}

export type PaneOverlayStyle = {
  position: "fixed";
  left: string;
  top: string;
  width: string;
  height: string;
  right: string;
  bottom: string;
  contain: "paint";
  display?: "none";
};

/**
 * Fixed box for one pane. `contain: paint` keeps a nested fixed iframe
 * inside this box. Width and height are the pane, never the window.
 */
export function paneOverlayStyle(box: PaneBox | null): PaneOverlayStyle {
  if (!box || !(box.width >= 2) || !(box.height >= 2)) {
    return {
      position: "fixed",
      left: "0px",
      top: "0px",
      width: "0px",
      height: "0px",
      right: "auto",
      bottom: "auto",
      contain: "paint",
      display: "none",
    };
  }
  return {
    position: "fixed",
    left: `${Math.round(box.left)}px`,
    top: `${Math.round(box.top)}px`,
    width: `${Math.round(box.width)}px`,
    height: `${Math.round(box.height)}px`,
    right: "auto",
    bottom: "auto",
    contain: "paint",
  };
}

/**
 * Same-origin handoff only. The Guacamole address and the sign-in blob stay
 * on the server. Anything else is refused so the pane cannot be pointed at them.
 */
export function windowsPaneSrc(url: string): string | null {
  const prefix = "/api/windows/launch?ticket=";
  if (!url.startsWith(prefix)) return null;
  if (url.includes("://") || url.includes("data=") || url.includes("#") || url.includes("\\") || url.includes("&")) return null;
  const ticket = url.slice(prefix.length);
  if (!/^[0-9a-f]{64}$/.test(ticket)) return null;
  return url;
}

/**
 * Scripts and the Guacamole origin stay. The frame cannot navigate this
 * window, open another window, or request fullscreen on its own.
 */
export const WINDOWS_PANE_SANDBOX = "allow-scripts allow-forms allow-same-origin allow-downloads allow-modals";
