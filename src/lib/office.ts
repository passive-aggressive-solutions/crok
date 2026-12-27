export type OfficeKind = "cell" | "word" | "slide" | "pdf";

export const OFFICE_ORIGIN = "https://office.crok.us.com";

export function officeOrigin(): string {
  const fromEnv = String(import.meta.env.VITE_ONLYOFFICE_URL ?? "").replace(/\/$/, "");
  return fromEnv || OFFICE_ORIGIN;
}

export function officeApiSrc(origin: string) {
  return `${origin}/web-apps/apps/api/documents/api.js`;
}

/**
 * Session URL on the office signer. `ticket` comes from getOfficeTicket (5-minute, per user).
 * `doc` is a document id, "new" or "slot"; see openOfficeSession in office-docs.ts.
 * A new document's blank file is not requested here. The signer puts a
 * short-lived /crok/sample/<kind>.<ext>?exp&sig URL in the editor config.
 * Do not change that URL after the config is signed.
 */
export function officeSessionSrc(
  origin: string,
  kind: OfficeKind,
  ticket: string,
  pane?: string,
  doc?: string,
  name?: string,
) {
  const params = new URLSearchParams({ kind, ticket });
  if (pane) params.set("pane", pane);
  if (doc) params.set("doc", doc);
  if (name) params.set("name", name);
  return `${origin}/crok/session?${params.toString()}`;
}

export function officeLabel(kind: OfficeKind) {
  if (kind === "cell") return "Spreadsheet";
  if (kind === "word") return "Document";
  if (kind === "slide") return "Slides";
  return "PDF";
}

export function officeFileType(kind: OfficeKind) {
  if (kind === "cell") return "xlsx";
  if (kind === "word") return "docx";
  if (kind === "slide") return "pptx";
  return "pdf";
}

/** The CROK route that hosts an office kind's desk. */
export function officePath(kind: OfficeKind) {
  if (kind === "cell") return "/apps/spreadsheet";
  if (kind === "word") return "/apps/document";
  if (kind === "slide") return "/apps/slides";
  return "/apps/pdf";
}

export function officeScreen(kind: OfficeKind) {
  if (kind === "cell") return "S-710";
  if (kind === "word") return "S-720";
  if (kind === "slide") return "S-750";
  return "S-760";
}

export function preloadOfficeApi(origin = officeOrigin()) {
  if (typeof document === "undefined") return;
  if (document.getElementById("crok-onlyoffice-api")) return;
  const hint = document.createElement("link");
  hint.rel = "preconnect";
  hint.href = origin;
  hint.crossOrigin = "anonymous";
  document.head.appendChild(hint);
  const script = document.createElement("script");
  script.id = "crok-onlyoffice-api";
  script.src = officeApiSrc(origin);
  script.async = true;
  document.head.appendChild(script);
}

export const OFFICE_API_TIMEOUT_MS = 20_000;

export type OfficeApiScript = {
  addEventListener(type: "load" | "error", listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: "load" | "error", listener: () => void): void;
};

/**
 * Resolves when api.js loads. Rejects if the tag is missing, the load errors,
 * or nothing happens before the timeout. A stalled request must not leave
 * the document editor on "Opening…" forever.
 */
export function waitForOfficeApi(input: {
  ready: () => boolean;
  script: () => OfficeApiScript | null;
  timeoutMs?: number;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (id: unknown) => void;
}): Promise<void> {
  if (input.ready()) return Promise.resolve();
  const script = input.script();
  if (!script) return Promise.reject(new Error("api.js failed"));
  const timeoutMs = input.timeoutMs ?? OFFICE_API_TIMEOUT_MS;
  const schedule = input.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = input.cancel ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: unknown;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cancel(timer);
      script.removeEventListener("load", onLoad);
      script.removeEventListener("error", onError);
      fn();
    };
    const onLoad = () => finish(() => resolve());
    const onError = () => finish(() => reject(new Error("api.js failed")));
    script.addEventListener("load", onLoad);
    script.addEventListener("error", onError);
    timer = schedule(() => finish(() => reject(new Error("api.js timed out"))), timeoutMs);
    if (input.ready()) finish(() => resolve());
  });
}
