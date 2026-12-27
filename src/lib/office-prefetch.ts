import type { OfficeKind } from "@/lib/office";

/** Office tickets last 5 minutes. Refresh in the last minute, same as officeTicket. */
export const OFFICE_TICKET_TTL_SEC = 5 * 60;
export const OFFICE_TICKET_LEAD_SEC = 60;

/** Hover/focus waits this long, then one session prefetch starts. */
export const SESSION_PREFETCH_DEBOUNCE_MS = 200;

export const OFFICE_BUNDLE_WARM_KEY = "crok-office-bundle-warm";

/** Spreadsheet and document first. Slides stay off until that bundle is included here. */
export const OFFICE_WARM_KINDS = ["cell", "word"] as const;
export type OfficeWarmKind = (typeof OFFICE_WARM_KINDS)[number];

const DOC_ID = /^[a-f0-9]{16}$/;

/**
 * An existing saved document. "new", "slot", and anything else are refused
 * so a prefetch cannot create a pending file.
 */
export function sessionPrefetchTarget(docId: string): string | null {
  if (docId === "new" || docId === "slot") return null;
  return DOC_ID.test(docId) ? docId : null;
}

export function ticketWarmPlan(input: {
  visible: boolean;
  exp: number | null;
  nowSec: number;
  leadSec?: number;
}): { action: "fetch" | "wait" | "hold"; waitMs: number } {
  if (!input.visible) return { action: "hold", waitMs: 0 };
  const lead = input.leadSec ?? OFFICE_TICKET_LEAD_SEC;
  if (input.exp == null || !Number.isFinite(input.exp)) return { action: "fetch", waitMs: 0 };
  const waitMs = (input.exp - input.nowSec - lead) * 1000;
  if (waitMs <= 0) return { action: "fetch", waitMs: 0 };
  return { action: "wait", waitMs };
}

/**
 * Save-Data or a slow connection skips the hidden editor frame.
 * No Network Information API means the browser did not report either, so the warm may run.
 */
export function bundleWarmAllowed(conn: { saveData?: boolean; effectiveType?: string } | null | undefined): boolean {
  if (conn == null) return true;
  if (conn.saveData === true) return false;
  const type = String(conn.effectiveType ?? "");
  if (type === "slow-2g" || type === "2g") return false;
  return true;
}

/** Bare editor page. No document id, so Document Server does not open a /doc socket. */
export function officeEditorIndexUrl(origin: string, kind: OfficeWarmKind | "slide"): string {
  const app = kind === "cell" ? "spreadsheeteditor" : kind === "word" ? "documenteditor" : "presentationeditor";
  return `${origin.replace(/\/$/, "")}/web-apps/apps/${app}/main/index.html`;
}

/**
 * Hidden frame attributes. Sandbox stays off: the editor page has to run its
 * scripts and fonts.wasm, and the real editor iframe is not sandboxed either.
 * autoplay, camera, and microphone are not delegated, and the frame is inert.
 */
export function officeWarmFrame(src: string): {
  src: string;
  allow: string;
  inert: true;
  tabIndex: -1;
  referrerPolicy: "no-referrer";
  title: "";
  ariaHidden: "true";
} {
  return {
    src,
    allow: "cross-origin-isolated",
    inert: true,
    tabIndex: -1,
    referrerPolicy: "no-referrer",
    title: "",
    ariaHidden: "true",
  };
}

export type SessionPrefetch = {
  intent: (kind: OfficeKind, docId: string) => void;
  inflight: () => number;
};

/**
 * Debounced session prefetch. At most one request is in flight.
 * A hover that arrives during that request replaces the single queued target.
 */
export function createSessionPrefetch(opts: {
  debounceMs?: number;
  schedule: (fn: () => void, ms: number) => unknown;
  cancel: (id: unknown) => void;
  open: (kind: OfficeKind, docId: string) => Promise<unknown>;
}): SessionPrefetch {
  const debounceMs = opts.debounceMs ?? SESSION_PREFETCH_DEBOUNCE_MS;
  let timer: unknown = null;
  let inflight = 0;
  let queued: { kind: OfficeKind; docId: string } | null = null;

  const launch = (kind: OfficeKind, docId: string) => {
    if (!sessionPrefetchTarget(docId)) return;
    if (inflight > 0) {
      queued = { kind, docId };
      return;
    }
    inflight = 1;
    void Promise.resolve()
      .then(() => opts.open(kind, docId))
      .finally(() => {
        inflight = 0;
        const next = queued;
        queued = null;
        if (next) launch(next.kind, next.docId);
      });
  };

  return {
    inflight: () => inflight,
    intent(kind, docId) {
      const id = sessionPrefetchTarget(docId);
      if (!id) return;
      if (timer != null) {
        opts.cancel(timer);
        timer = null;
      }
      timer = opts.schedule(() => {
        timer = null;
        launch(kind, id);
      }, debounceMs);
    },
  };
}
