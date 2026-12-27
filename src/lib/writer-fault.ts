/**
 * Last failed device write (ingest samples, telemetry, and the reads that draw
 * the power line). The server log is rate-limited; Diagnostics keeps the latest
 * error with a timestamp for the Diagnostics read seat (owner, developer, IT admin).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import {
  logWriterFault,
  writerFaultMessage,
  type IngestFault,
} from "@/lib/writer-fault-core";

async function assertOps(userId: string) {
  const { assertDiagnosticsRead } = await import("@/lib/install-ops.server");
  await assertDiagnosticsRead(userId);
}

const FAULT_ID = "ingest-fault";

export type { IngestFault };

/** Remember the latest failure and log it at most once a minute per kind. Never throws. */
export async function noteWriterFault(kind: string, err: unknown): Promise<void> {
  logWriterFault(kind, err);
  try {
    const sql = await getSql();
    const fault: IngestFault = {
      kind,
      message: writerFaultMessage(err),
      at: new Date().toISOString(),
    };
    await sql.query(
      `insert into ingest_devices (id, label, role, payload, seen_at)
       values ($1, 'Ingest fault', 'fault', $2, now())
       on conflict (id) do update set payload = excluded.payload, seen_at = now()`,
      [FAULT_ID, JSON.stringify(fault)],
    );
  } catch (persistErr) {
    logWriterFault("fault-persist", persistErr);
  }
}

/** Drop the stored fault when a later write of the same kind succeeds. Never throws. */
export async function clearWriterFault(kind: string): Promise<void> {
  try {
    const sql = await getSql();
    const rows = await sql.query<{ payload: string }>(`select payload from ingest_devices where id = $1`, [FAULT_ID]);
    if (!rows[0]?.payload) return;
    const cur = JSON.parse(rows[0].payload) as Partial<IngestFault>;
    if (cur.kind !== kind) return;
    await sql.query(`delete from ingest_devices where id = $1`, [FAULT_ID]);
  } catch (err) {
    logWriterFault("fault-clear", err);
  }
}

export async function readIngestFault(): Promise<IngestFault | null> {
  try {
    const sql = await getSql();
    const rows = await sql.query<{ payload: string }>(`select payload from ingest_devices where id = $1`, [FAULT_ID]);
    if (!rows[0]?.payload) return null;
    const v = JSON.parse(rows[0].payload) as Partial<IngestFault>;
    if (!v || typeof v.message !== "string" || typeof v.at !== "string") return null;
    return { kind: String(v.kind || "ingest"), message: v.message, at: v.at };
  } catch (err) {
    logWriterFault("fault-read", err);
    return null;
  }
}

/** Diagnostics read seat. The admin role name is refused with every other role. */
export const getIngestFault = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<IngestFault | null> => {
    await assertOps(context.userId);
    return readIngestFault();
  });
