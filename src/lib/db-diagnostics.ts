import { createServerFn } from "@tanstack/react-start";
import { hostname } from "node:os";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import {
  describeProbe,
  groupRelations,
  migrationStatus,
  parseDbTarget,
  type DbRelation,
  type DbRelationGroup,
  type DbTarget,
  type MigrationStatus,
} from "@/lib/db-diagnostics-core";

async function assertOps(userId: string) {
  const { assertDiagnosticsRead } = await import("@/lib/install-ops.server");
  await assertDiagnosticsRead(userId);
}

/** Tables whose planner estimate is at or below this get an exact count(*). */
const EXACT_UNDER = 50_000;

export type DbDiagnostics = {
  at: string;
  target: DbTarget;
  probe: { where: string; detail: string };
  pingMs: number | null;
  version: string | null;
  sizeBytes: number | null;
  connections: { total: number; active: number; max: number | null } | null;
  groups: DbRelationGroup[];
  tableCount: number;
  migrations: MigrationStatus | null;
  /** Every part that failed, shown on screen instead of being swallowed. */
  errors: string[];
};

function msg(what: string, e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  // Never echo a connection string back to the browser.
  return `${what}: ${m.replace(/postgres(ql)?:\/\/\S+/gi, "[DATABASE_URL]")}`;
}

export const getDbDiagnostics = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<DbDiagnostics> => {
    await assertOps(context.userId);
    const errors: string[] = [];
    const target = parseDbTarget(process.env.DATABASE_URL);
    const probe = describeProbe(process.env as Record<string, string | undefined>, hostname());
    const sql = await getSql();

    let pingMs: number | null = null;
    try {
      const t0 = Date.now();
      await sql.query("select 1");
      pingMs = Date.now() - t0;
    } catch (e) {
      errors.push(msg("select 1", e));
    }

    let version: string | null = null;
    let sizeBytes: number | null = null;
    try {
      const [r] = await sql.query<{ v: string; size: string | number }>(
        "select current_setting('server_version') as v, pg_database_size(current_database()) as size",
      );
      version = r?.v ?? null;
      sizeBytes = r ? Number(r.size) : null;
    } catch (e) {
      errors.push(msg("version / size", e));
    }

    let connections: DbDiagnostics["connections"] = null;
    if (target.provider !== "pglite") {
      try {
        const [r] = await sql.query<{ total: number; active: number; max: string }>(
          `select count(*)::int as total,
                  count(*) filter (where state = 'active')::int as active,
                  current_setting('max_connections') as max
           from pg_stat_activity where datname = current_database()`,
        );
        connections = { total: r?.total ?? 0, active: r?.active ?? 0, max: r?.max ? Number(r.max) : null };
      } catch (e) {
        errors.push(msg("connections", e));
      }
    }

    let relations: DbRelation[] = [];
    try {
      const rows = await sql.query<{ schema: string; name: string; est: number; bytes: string | number }>(
        `select n.nspname as schema, c.relname as name, c.reltuples::float8 as est,
                pg_total_relation_size(c.oid) as bytes
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where c.relkind in ('r','p')
           and n.nspname not in ('pg_catalog','information_schema','pg_toast')
           and n.nspname not like 'pg_temp%'
           and not c.relispartition
         order by n.nspname, c.relname`,
      );
      for (const r of rows) {
        const est = Number(r.est);
        let n: number | null = est >= 0 ? Math.round(est) : null;
        let exact = false;
        if (n === null || n <= EXACT_UNDER) {
          try {
            const ident = `"${r.schema.replace(/"/g, '""')}"."${r.name.replace(/"/g, '""')}"`;
            const [c] = await sql.query<{ n: number }>(`select count(*)::int as n from ${ident}`);
            n = Number(c?.n ?? 0);
            exact = true;
          } catch (e) {
            errors.push(msg(`count ${r.name}`, e));
          }
        }
        relations.push({ schema: r.schema, name: r.name, rows: n, exact, bytes: Number(r.bytes) });
      }
    } catch (e) {
      errors.push(msg("list tables", e));
      relations = [];
    }

    let migrations: MigrationStatus | null = null;
    try {
      const repo = Object.keys(import.meta.glob("/migrations/*.sql", { query: "?raw", import: "default" })).map(
        (p) => p.split("/").pop() ?? p,
      );
      const applied = (await sql.query<{ name: string }>("select name from _migrations")).map((r) => r.name);
      migrations = migrationStatus(applied, repo);
    } catch (e) {
      errors.push(msg("migrations", e));
    }

    const out: DbDiagnostics = {
      at: new Date().toISOString(),
      target,
      probe,
      pingMs,
      version,
      sizeBytes,
      connections,
      groups: groupRelations(relations),
      tableCount: relations.length,
      migrations,
      errors,
    };
    const { isShowcaseRead } = await import("@/lib/showcase.server");
    if (await isShowcaseRead(context.userId)) {
      const { maskDbDiagnosticsForShowcase } = await import("@/lib/showcase-core");
      return maskDbDiagnosticsForShowcase(out);
    }
    return out;
  });
