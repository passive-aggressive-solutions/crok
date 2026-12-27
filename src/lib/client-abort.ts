/** A browser or tunnel closed the request. That is not a server fault. */

function abortFields(err: object): { name: string; code: string; message: string } {
  const rec = err as { name?: unknown; code?: unknown; message?: unknown };
  return {
    name: String(rec.name ?? ""),
    code: String(rec.code ?? ""),
    message: String(rec.message ?? ""),
  };
}

export function isClientAbort(err: unknown, depth = 0): boolean {
  if (!err || typeof err !== "object" || depth > 4) return false;
  const { name, code, message } = abortFields(err);
  if (name === "AbortError" || code === "ABORT_ERR" || code === "ECONNRESET" || code === "ERR_STREAM_PREMATURE_CLOSE") return true;
  if (code === "UND_ERR_ABORTED" || code === "EPIPE" || code === "ECONNABORTED") return true;
  if (/^(The operation was aborted|This operation was aborted|The user aborted a request)/i.test(message)) return true;
  if (message === "aborted" || /^aborted(?:\s+ECONNRESET)?$/i.test(message)) return true;
  if ("cause" in err) return isClientAbort((err as { cause?: unknown }).cause, depth + 1);
  return false;
}

let installed = false;

/**
 * A disconnected client can reject a request promise that nothing awaits.
 * Ignore that shape. Any other unhandled rejection still surfaces.
 */
export function installClientAbortGuard(): void {
  if (installed || typeof window !== "undefined" || typeof process === "undefined" || typeof process.on !== "function") return;
  installed = true;
  process.on("unhandledRejection", (reason) => {
    if (isClientAbort(reason)) return;
    setImmediate(() => {
      throw reason;
    });
  });
}
