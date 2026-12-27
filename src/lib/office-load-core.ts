/**
 * How long the office editor may sit on its skeleton, and what the host is
 * allowed to tell the server when it gives up. No document bytes, names, or URLs.
 *
 * Firefox findings (ONLYOFFICE Docs 9.4, editor on another origin):
 * The gray skeleton is the editor iframe. Docs 9 loads app.js, then the small
 * sdk-all-min.js, then locale json. The next requests are sdk-all.js, fonts.wasm,
 * and the /doc/<key>/c/ socket. A stall with none of those three means the
 * minified SDK never left its startup check. Headless Chrome still gets past it.
 *
 * DocsAPI.DocEditor replaces the placeholder with an iframe. The Docs 9 docs
 * list allow="autoplay; camera; microphone; display-capture; clipboard-write"
 * and do not set sandbox. Two flags are missing for Firefox:
 * - cross-origin-isolated. fonts.wasm uses SharedArrayBuffer. A cross-origin
 *   iframe only gets that when its own document is isolated (COOP and COEP on
 *   the office host, which Document Server sends on the editor page) and the
 *   parent delegates cross-origin-isolated. Firefox requires the delegation.
 *   Chrome still opened the file from the iframe's own headers.
 * - storage-access. Firefox partitions the office origin inside this page.
 *   DocumentServer issue 1549 was this: the loader stops when third-party
 *   storage is blocked. The allow token is what the iframe needs before it
 *   can call requestStorageAccess. The parent cannot call that for it.
 *
 * Do not put COOP or COEP on the CROK response. COEP require-corp would block
 * the editor iframe and cut the sign-in popup. Isolation stays on the editor
 * document. Do not sandbox the iframe. fonts.wasm must be served as
 * application/wasm on the office host; this stall never requests that file,
 * so the MIME type is not the cause.
 */

export const OFFICE_APP_READY_MS = 25_000;
export const OFFICE_DOCUMENT_READY_MS = 60_000;

export type OfficeKindName = "cell" | "word" | "slide" | "pdf";

/** editor: DocEditor exists, onAppReady has not fired. app-ready: waiting on the file. */
export type OfficeWait = "editor" | "app-ready";

export type OfficeStallStage = OfficeWait | "error";

export type OfficeEmbedFindings = {
  parentCoop: "omit";
  parentCoep: "omit";
  iframeSandbox: "omit";
  iframeAllow: readonly string[];
  wasmMime: "application/wasm";
};

const FRAME_ALLOW = [
  "autoplay",
  "camera",
  "microphone",
  "display-capture",
  "clipboard-read",
  "clipboard-write",
  "storage-access",
  "cross-origin-isolated",
] as const;

export function officeEmbedFindings(): OfficeEmbedFindings {
  return {
    parentCoop: "omit",
    parentCoep: "omit",
    iframeSandbox: "omit",
    iframeAllow: FRAME_ALLOW,
    wasmMime: "application/wasm",
  };
}

export function officeWaitLimit(stage: OfficeWait): number {
  return stage === "editor" ? OFFICE_APP_READY_MS : OFFICE_DOCUMENT_READY_MS;
}

export function officeWaitExpired(stage: OfficeWait, elapsedMs: number): boolean {
  return elapsedMs >= officeWaitLimit(stage);
}

export function officeStallCopy(stage: OfficeWait, label: string): {
  title: string;
  detail: string;
  reload: string;
  otherBrowser: string;
} {
  const detail =
    stage === "editor"
      ? "It stopped before the editor was ready."
      : "The editor opened, then stopped before the file was ready.";
  return {
    title: `${label} did not open.`,
    detail,
    reload: "Reload",
    otherBrowser: "Open in another browser",
  };
}

/**
 * Firefox, LibreWolf, and the other Gecko browsers that still send Firefox/ in
 * the user agent. LibreWolf reports a "Firefox/" string, so it matches this.
 */
export function officeBrowserIsFirefox(userAgent: string): boolean {
  return /Firefox\/|LibreWolf|Waterfox|IceCat/i.test(userAgent);
}

export type OfficeStallView = {
  title: string;
  detail: string;
  reload: string;
  hints: readonly string[];
};

/**
 * The 25s miss is stage "editor" (onAppReady never fired). On a Firefox-based
 * browser that miss gets the privacy note. The 60s miss stays the generic copy.
 * Nothing here is logged.
 */
export function officeStallView(stage: OfficeWait, label: string, userAgent: string): OfficeStallView {
  if (stage === "editor" && officeBrowserIsFirefox(userAgent)) {
    return {
      title: `${label} did not open.`,
      detail: "This browser's privacy settings may be blocking the editor.",
      reload: "Reload",
      hints: [
        "Open in Chrome or Edge.",
        "Or add office.crok.us.com and crok.us.com to privacy.resistFingerprinting.exemptedDomains in about:config.",
      ],
    };
  }
  const copy = officeStallCopy(stage, label);
  return {
    title: copy.title,
    detail: copy.detail,
    reload: copy.reload,
    hints: [`${copy.otherBrowser}. Chrome and Edge open this file when Firefox stays on the gray page.`],
  };
}

export type OfficeStallReport = {
  stage: OfficeStallStage;
  kind: OfficeKindName;
  waitedMs: number;
  errorCode?: number;
};

/** The only fields that may be logged. Anything else (title, url, key, bytes) is dropped. */
export function officeStallReport(input: {
  stage: OfficeStallStage;
  kind: string;
  waitedMs: number;
  errorCode?: number;
}): OfficeStallReport {
  const kind = input.kind === "cell" || input.kind === "word" || input.kind === "slide" || input.kind === "pdf"
    ? input.kind
    : "word";
  const waitedMs = Math.max(0, Math.min(600_000, Math.round(input.waitedMs)));
  const report: OfficeStallReport = { stage: input.stage, kind, waitedMs };
  if (typeof input.errorCode === "number" && Number.isInteger(input.errorCode)) report.errorCode = input.errorCode;
  return report;
}

/** Merge the Docs iframe allow list with the Firefox tokens. Never adds a sandbox. */
export function officeFrameAllow(existing: string | null | undefined): string {
  const tokens = new Set<string>();
  for (const part of String(existing ?? "").split(";")) {
    const token = part.trim();
    if (token) tokens.add(token);
  }
  for (const token of FRAME_ALLOW) tokens.add(token);
  return [...tokens].join("; ");
}

export function officeFrameDropsSandbox(sandbox: string | null | undefined): boolean {
  return String(sandbox ?? "").trim().length > 0;
}
