/**
 * The two same-origin module workers Vault Compare starts. Browser only.
 * Vite turns each `new Worker(new URL(..., import.meta.url))` into a hashed /assets/ script,
 * so the app CSP only needs worker-src 'self' (no blob:, no other origin).
 */
import { CompareClient, type ComparePort } from "./compare-protocol.ts";

/** Parse, flatten, and diff worker. Null when this browser cannot start one. */
export function startCompareWorker(): CompareClient | null {
  if (typeof Worker === "undefined") return null;
  try {
    const worker = new Worker(new URL("./compare.worker.ts", import.meta.url), { type: "module", name: "crok-vault-compare" });
    return new CompareClient(worker as unknown as ComparePort);
  } catch {
    return null;
  }
}

/** dxf-viewer's load worker for one WebGL viewer. Null runs that load on the main thread. */
export function dxfViewerWorker(): Worker | null {
  if (typeof Worker === "undefined") return null;
  try {
    return new Worker(new URL("./dxf-viewer.worker.ts", import.meta.url), { type: "module", name: "crok-vault-dxf-load" });
  } catch {
    return null;
  }
}

/**
 * Same contract, run on the page. Only for a browser that cannot start the worker
 * (or blocks its script). Slower on a large pair, but Compare still works.
 */
export function inlineCompareClient(): CompareClient {
  const listeners: ((event: { data?: unknown }) => void)[] = [];
  const core = import("./compare-core-inline.ts").then((mod) => mod.inlineCore());
  const port: ComparePort = {
    postMessage: (message) => {
      void core
        .then((c) => c.handle(message))
        .then((reply) => {
          if (reply) for (const fn of listeners) fn({ data: reply.response });
        });
    },
    addEventListener: (type, fn) => {
      if (type === "message") listeners.push(fn);
    },
  };
  return new CompareClient(port);
}
