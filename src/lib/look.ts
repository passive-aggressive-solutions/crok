/**
 * Page look on top of the palette. Only "illustrated" exists today.
 * It sets html[data-look] so dialogs and pop-outs outside the shell match,
 * and keeps a copy in localStorage so the sign-in page can show the same art.
 */
export type Look = "illustrated";

export const LOOK_STORE = "crok.look.v1";

export function readStoredLook(): Look | null {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(LOOK_STORE) === "illustrated"
      ? "illustrated"
      : null;
  } catch {
    return null;
  }
}

export function applyLook(look: Look | null, persist = true) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (look) root.setAttribute("data-look", look);
  else root.removeAttribute("data-look");
  if (!persist) return;
  try {
    if (look) localStorage.setItem(LOOK_STORE, look);
    else localStorage.removeItem(LOOK_STORE);
  } catch {
    /* private mode */
  }
}
