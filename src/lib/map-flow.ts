import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { shopAccessFor } from "@/lib/access";
import { dbSource, getSql, type Sql } from "@/lib/db";
import { readRackPings } from "@/lib/pings";
import { accelLive } from "@/lib/rack-fault";
import { readPveCluster } from "./diag-pve.server";

export type MapStat = { label: string; n: number | null };
export type MapFlow = {
  db: {
    kind: string;
    host: string;
    name: string;
    version: string;
    ok: boolean;
    ms: number;
  };
  stats: MapStat[];
  pings: { id: string; name: string; ip: string; ok: boolean; ms: number | null }[];
  pingAgeSec: number | null;
  devices: { id: string; label: string; ageSec: number | null; live: boolean }[];
  /** Cluster node membership from Proxmox (/cluster/status). Null when Proxmox is not readable. */
  clusterNodes: { name: string; online: boolean }[] | null;
};

function dbIdentity() {
  const raw = typeof process !== "undefined" ? process.env.DATABASE_URL?.trim() : "";
  if (!raw || dbSource !== "postgres") {
    return { kind: "PGLite", host: "this process", name: "local" };
  }
  try {
    const url = new URL(raw);
    const host = url.hostname;
    return { kind: "Postgres", host, name: url.pathname.replace(/^\//, "") || "postgres" };
  } catch {
    return { kind: "Postgres", host: "configured", name: "" };
  }
}

async function count(sql: Sql, text: string, params: unknown[]) {
  try {
    const rows = await sql.query<{ n: number }>(text, params);
    return Number(rows[0]?.n ?? 0);
  } catch {
    return null;
  }
}

export const getMapFlow = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<MapFlow> => {
    const me = await shopAccessFor(context.userId);
    if (!me.isOwner && !me.isDeveloper) throw new Error("Owner or developer only.");
    const sql = await getSql();
    const ident = dbIdentity();
    const t0 = Date.now();
    let ok = false;
    let name = ident.name;
    let version = "";
    try {
      const rows = await sql.query<{ name: string; version: string }>(
        "select current_database() as name, version() as version",
      );
      ok = true;
      if (rows[0]?.name) name = rows[0].name;
      const raw = rows[0]?.version || "";
      const match = raw.match(/PostgreSQL [\d.]+/);
      version = match ? match[0] : raw.split(",")[0] || "";
    } catch {
      ok = false;
    }
    const ms = Date.now() - t0;
    const uid = context.userId;
    const [parts, assemblies, bom, projects, employees, files, jobs, expenses] = await Promise.all([
      count(sql, "select count(*)::int as n from parts where user_id = $1", [uid]),
      count(sql, "select count(*)::int as n from parts where user_id = $1 and coalesce(is_assembly,false) = true", [uid]),
      count(sql, "select count(*)::int as n from assembly_members where user_id = $1", [uid]),
      count(sql, "select count(*)::int as n from projects where user_id = $1", [uid]),
      count(sql, "select count(*)::int as n from employees where shop_id = $1", [uid]),
      count(sql, "select count(*)::int as n from attachments where user_id = $1", [uid]),
      count(sql, "select count(*)::int as n from field_jobs where user_id = $1", [uid]),
      count(sql, "select count(*)::int as n from documents where user_id = $1", [uid]),
    ]);
    let byStatus: { status: string; n: number }[] = [];
    try {
      byStatus = await sql.query<{ status: string; n: number }>(
        "select status, count(*)::int as n from projects where user_id = $1 group by status order by status",
        [uid],
      );
    } catch {
      byStatus = [];
    }
    const report = await readRackPings();
    let devices: MapFlow["devices"] = [];
    try {
      const rows = await sql.query<{ id: string; label: string; age: number | null }>(
        `select id, label, extract(epoch from (now() - seen_at))::int as age
         from ingest_devices
         where id in ('gpu', 'edgekit', 'pings')
         order by id`,
      );
      devices = rows
        .filter((r) => r.id !== "pings")
        .map((r) => ({
          id: r.id,
          label: r.label,
          ageSec: r.age == null ? null : Number(r.age),
          live: accelLive(r.age == null ? null : Number(r.age)),
        }));
    } catch {
      devices = [];
    }
    const stats: MapStat[] = [
      { label: "Material", n: parts },
      { label: "With sub-parts", n: assemblies },
      { label: "BOM rows", n: bom },
      { label: "Projects", n: projects },
      ...byStatus.map((row) => ({ label: row.status || "open", n: Number(row.n) })),
      { label: "Jobs", n: jobs },
      { label: "People", n: employees },
      { label: "Files", n: files },
      { label: "Documents", n: expenses },
    ];
    const pve = await readPveCluster();
    return {
      db: { ...ident, name, version, ok, ms },
      stats,
      pings: report.hosts.map((h) => ({ id: h.id, name: h.name, ip: h.ip, ok: h.ok, ms: h.ms })),
      pingAgeSec: report.ageSec,
      devices,
      clusterNodes: pve.ok ? pve.status.nodes.map((n) => ({ name: n.name, online: n.online })) : null,
    };
  });
