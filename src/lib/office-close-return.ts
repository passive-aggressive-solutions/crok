/**
 * Closing the last file in an Applications editor (Spreadsheet, Document,
 * Presentation, PDF: all four render the one OfficeDesk) goes back to the screen
 * that was open before the editor, instead of leaving the empty "No file" tab.
 *
 * The prior screen is the last address outside the editors, kept in this tab's
 * sessionStorage by OfficeKeep (mounted on every page). With no prior screen (a
 * deep link, a reload on the editor, or storage blocked) it falls back to the
 * signed-in home, /me. Pure apart from storage, so node --test runs it.
 */

export const OFFICE_APP_PATHS = ["/apps/spreadsheet", "/apps/document", "/apps/slides", "/apps/pdf", "/apps/excel", "/apps/word"] as const;

export const OFFICE_RETURN_KEY = "crok-office-return:v1";

/** Where Close goes when nothing came before the editor. */
export const OFFICE_RETURN_FALLBACK = "/me";

function pathOf(href: string): string {
  const path = String(href ?? "").split(/[?#]/)[0] ?? "";
  return path.replace(/\/+$/, "") || "/";
}

/** True for the office editor pages (including the old /apps/excel and /apps/word redirects). */
export function isOfficeAppPath(href: string): boolean {
  const path = pathOf(href);
  return OFFICE_APP_PATHS.some((p) => path === p);
}

/** A stored prior screen is usable only if it is an in-app path outside the editors. */
export function usableReturn(href: string | null | undefined): string | null {
  if (!href || typeof href !== "string") return null;
  // The router may hand over an absolute same-origin href; keep only path, query and hash.
  const abs = /^https?:\/\/[^/?#]+(\/[^\\]*)?$/i.exec(href);
  if (abs) href = abs[1] ?? "/";
  if (!href.startsWith("/") || href.startsWith("//") || href.includes("\\")) return null;
  const path = pathOf(href);
  if (isOfficeAppPath(path)) return null;
  if (path === "/" || path === "/login" || path.startsWith("/login/") || path === "/mfa" || path === "/apps") return null;
  return href;
}

/** Where Close sends the person: the prior screen, else the home. */
export function officeCloseTarget(prior: string | null | undefined): string {
  return usableReturn(prior) ?? OFFICE_RETURN_FALLBACK;
}

/**
 * What happens when a tab closes: with other tabs open, only that tab goes;
 * the last file closing leaves the editor for the prior screen.
 */
export function closeOutcome(tabCount: number): "remove-tab" | "leave" {
  return tabCount > 1 ? "remove-tab" : "leave";
}

type Store = Pick<Storage, "getItem" | "setItem">;

function store(): Store | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** Called on every address change. Only a screen outside the editors is remembered. */
export function noteOfficeReturnLocation(href: string, s: Store | null = store()): void {
  if (!s || isOfficeAppPath(href)) return;
  const ok = usableReturn(href);
  try {
    if (ok) s.setItem(OFFICE_RETURN_KEY, ok);
  } catch {
    /* storage blocked: Close falls back to the home */
  }
}

export function readOfficeReturn(s: Store | null = store()): string | null {
  try {
    return s?.getItem(OFFICE_RETURN_KEY) ?? null;
  } catch {
    return null;
  }
}
