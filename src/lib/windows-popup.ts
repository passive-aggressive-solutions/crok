import { useQuery } from "@tanstack/react-query";
import { getWindowsStatus } from "@/lib/windows";

/**
 * Fixed window name: a second click reuses and focuses the same window instead of
 * starting a second RDP session (two sessions kick each other off win-bench).
 */
export const WINDOWS_POPUP_NAME = "crok-windows";

const POPUP_FEATURES = "popup,width=1600,height=900";

let deskWindow: Window | null = null;
let deskOpened = false;

/** Windows module status. While loading or on error the tab stays hidden. */
export function useWindowsStatus() {
  return useQuery({ queryKey: ["windows-status"], queryFn: () => getWindowsStatus(), staleTime: 300_000, retry: false });
}

export function windowsDeskState(): { opened: boolean; closed: boolean } {
  return { opened: deskOpened, closed: deskOpened && (deskWindow == null || deskWindow.closed) };
}

export function focusWindowsPopup(): void {
  try {
    deskWindow?.focus();
  } catch {
    /* some browsers refuse focus from the opener */
  }
}

export function closeWindowsPopup(): void {
  try {
    deskWindow?.close();
  } catch {
    /* already gone */
  }
  deskWindow = null;
  deskOpened = false;
}

export function watchWindowsDesk(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const id = window.setInterval(onChange, 2000);
  return () => window.clearInterval(id);
}

/**
 * Open (or focus) the Windows bench in its own browser window. Call it straight from a
 * click handler so popup blockers treat it as a user gesture. The window stays on
 * CROK and draws the desktop itself. The password never sits in this page.
 */
export async function openWindowsPopup(blocked?: string | null): Promise<string | null> {
  if (blocked) return blocked;
  if (typeof window === "undefined") return null;
  const win = window.open("", WINDOWS_POPUP_NAME, POPUP_FEATURES);
  if (!win) return "Your browser blocked the Windows window. Allow pop-ups for CROK.";
  let fresh = false;
  try {
    fresh = win.location.href === "about:blank";
  } catch {
    fresh = false;
  }
  try {
    win.focus();
  } catch {
    // ignore: some browsers refuse focus from the opener
  }
  try {
    const next = new URL("/apps/windows?desk=1", window.location.origin);
    if (next.origin !== window.location.origin || next.searchParams.has("data")) {
      if (fresh) win.close();
      return "Windows could not be opened.";
    }
    win.location.href = next.href;
    deskWindow = win;
    deskOpened = true;
    return null;
  } catch (err) {
    if (fresh) win.close();
    return err instanceof Error ? err.message : "Could not open Windows.";
  }
}
