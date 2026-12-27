/**
 * Rate-limited log line for a failed device write. No database import, so tests
 * can call it without booting Postgres.
 */

const GAP_MS = 60_000;
const lastLog = new Map<string, number>();

export type IngestFault = {
  kind: string;
  message: string;
  at: string;
};

/** Short single-line reason. Postgres `code` is kept when the driver set one. */
export function writerFaultMessage(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) {
    const row = err as { message?: unknown; code?: unknown };
    const message = String(row.message ?? "unknown error").replace(/\s+/g, " ").trim();
    const code = typeof row.code === "string" && row.code ? `${row.code} ` : "";
    const line = `${code}${message}`.trim();
    return (line || "unknown error").slice(0, 300);
  }
  const line = String(err ?? "unknown error").replace(/\s+/g, " ").trim();
  return (line || "unknown error").slice(0, 300);
}

/**
 * Log `[ingest] <kind>: <reason>` at most once a minute per kind.
 * Returns true when a line was written.
 */
export function logWriterFault(
  kind: string,
  err: unknown,
  now = Date.now(),
  write: (line: string) => void = (line) => console.error(line),
): boolean {
  const prev = lastLog.get(kind) ?? 0;
  if (now - prev < GAP_MS) return false;
  lastLog.set(kind, now);
  write(`[ingest] ${kind}: ${writerFaultMessage(err)}`);
  return true;
}

export function resetWriterFaultLog(): void {
  lastLog.clear();
}

/**
 * Who may read the last ingest error text.
 * Diagnostics already refuses the admin role (`diagnosticsAccess`). This matches that seat:
 * owner, developer, and IT admin. There is no diagnostics category on the access matrix,
 * so a category set to admin does not reveal the fault.
 */
export function canSeeIngestFault(access: { isOwner: boolean; isDeveloper: boolean; role: string }): boolean {
  if (access.isOwner || access.isDeveloper) return true;
  const role = access.role.trim().toLowerCase();
  return role === "owner" || role === "it_admin" || role === "developer";
}
