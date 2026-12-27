import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { ensureIngest } from "@/lib/ingest";
import { getSql } from "@/lib/db";
import { rackFaultDetail, type HostPulse } from "@/lib/rack-fault";

export type { HostPulse };
export { rackFaultDetail };

export type RackPing = {
  id: string;
  name: string;
  ip: string;
  ms: number | null;
  ok: boolean;
};

export type RackReport = {
  hosts: RackPing[];
  ageSec: number | null;
};

function asPing(raw: unknown): RackPing | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const id = typeof row.id === "string" ? row.id : "";
  if (!id) return null;
  const msRaw = row.ms;
  const ms =
    typeof msRaw === "number" && Number.isFinite(msRaw)
      ? msRaw
      : typeof msRaw === "string" && msRaw.trim() !== "" && Number.isFinite(Number(msRaw))
        ? Number(msRaw)
        : null;
  const flagged = row.ok === true || row.ok === "true";
  return {
    id,
    name: typeof row.name === "string" ? row.name : id,
    ip: typeof row.ip === "string" ? row.ip : "",
    ms,
    ok: flagged || ms != null,
  };
}

export function rackFault(report: RackReport, pulses: HostPulse[] = []): boolean {
  return rackFaultDetail(report, pulses).fault;
}

/**
 * EdgeKit Sentinel age. null age means the row was read and the DevKit has not posted.
 * A failed read returns null so a database outage stays a watcher fault, not a second EdgeKit fault.
 */
async function readEdgeKitPulse(): Promise<HostPulse | null> {
  try {
    await ensureIngest();
    const sql = await getSql();
    const rows = await sql.query<{ age: number | null }>(
      `select extract(epoch from (now() - seen_at))::int as age
       from ingest_devices where id = 'edgekit'`,
    );
    if (!rows[0]) return { id: "edgekit", ageSec: null };
    const age = rows[0].age;
    return { id: "edgekit", ageSec: age == null ? null : Number(age) };
  } catch {
    return null;
  }
}

export async function applyRackPings(hosts: unknown): Promise<void> {
  await ensureIngest();
  const list = Array.isArray(hosts) ? hosts.map(asPing).filter((h): h is RackPing => Boolean(h)) : [];
  const sql = await getSql();
  const payload = JSON.stringify({ pingsJson: JSON.stringify(list) });
  await sql.query(
    `insert into ingest_devices (id, label, role, payload, seen_at)
     values ('pings', 'Rack ping', 'watch', $1, now())
     on conflict (id) do update set payload = excluded.payload, seen_at = now()`,
    [payload],
  );
}

export async function readRackPings(): Promise<RackReport> {
  try {
    await ensureIngest();
    const sql = await getSql();
    const rows = await sql.query<{ payload: string; age: number | null }>(
      `select payload, extract(epoch from (now() - seen_at))::int as age
       from ingest_devices where id = 'pings'`,
    );
    const raw = rows[0]?.payload || "{}";
    const parsed = JSON.parse(raw) as { pingsJson?: string };
    const hosts = JSON.parse(parsed.pingsJson || "[]");
    return {
      hosts: Array.isArray(hosts) ? hosts.map(asPing).filter((h): h is RackPing => Boolean(h)) : [],
      ageSec: rows[0] ? Number(rows[0].age ?? 0) : null,
    };
  } catch {
    return { hosts: [], ageSec: null };
  }
}

export const getRackHealth = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { assertDiagnosticsRead } = await import("@/lib/install-ops.server");
    await assertDiagnosticsRead(context.userId);
    const report = await readRackPings();
    const edgekit = await readEdgeKitPulse();
    const detail = rackFaultDetail(report, edgekit ? [edgekit] : []);
    return { fault: detail.fault, reason: detail.reason, ageSec: report.ageSec, hosts: report.hosts };
  });
