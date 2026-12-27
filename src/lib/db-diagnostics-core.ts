/**
 * Pure helpers for Diagnostics > Database: which database we are talking to
 * (parsed from DATABASE_URL, never exposing credentials), how tables group into
 * CROK modules, and how far the migrations have got. No I/O here, so it is tested
 * directly by db-diagnostics-core.test.ts.
 */

export type DbProvider = "neon" | "postgres" | "pglite";

export type DbTarget = {
  provider: DbProvider;
  /** Human label, e.g. "Neon (hosted)" or "Self-hosted Postgres". */
  label: string;
  /** Host name only (no user, password or query string). null on PGLite. */
  host: string | null;
  port: number | null;
  database: string | null;
  /** Neon compute endpoint id, e.g. "ep-cool-river-123456". */
  endpoint: string | null;
  /** Neon region, e.g. "us-east-2" (from the host). */
  region: string | null;
  /** Neon connection pooler in use. */
  pooled: boolean;
  /** Host is private/loopback (self-hosted on the LAN or same box). */
  local: boolean;
};

const PRIVATE_HOST =
  /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|\[::1\]$|[a-z0-9-]+\.(lan|local|internal|home\.arpa)$|[a-z0-9-]+$)/i;

/** Parse a DATABASE_URL into a credential-free description. */
export function parseDbTarget(url: string | null | undefined): DbTarget {
  const raw = (url ?? "").trim();
  if (!raw) {
    return {
      provider: "pglite",
      label: "PGLite (embedded, no DATABASE_URL)",
      host: null,
      port: null,
      database: null,
      endpoint: null,
      region: null,
      pooled: false,
      local: true,
    };
  }
  let u: URL;
  try {
    u = new URL(raw.replace(/^postgres(ql)?:/i, "http:"));
  } catch {
    return {
      provider: "postgres",
      label: "Postgres (unparseable DATABASE_URL)",
      host: null,
      port: null,
      database: null,
      endpoint: null,
      region: null,
      pooled: false,
      local: false,
    };
  }
  const host = u.hostname.toLowerCase();
  const port = u.port ? Number(u.port) : 5432;
  const database = decodeURIComponent(u.pathname.replace(/^\//, "")) || null;
  if (host.endsWith(".neon.tech") || host.endsWith(".neon.build")) {
    const first = host.split(".")[0] ?? "";
    const pooled = first.endsWith("-pooler");
    const endpoint = first.replace(/-pooler$/, "") || null;
    // ep-xxx[-pooler].<region>.aws.neon.tech  |  ep-xxx.<region>.<cloud>.neon.tech
    const parts = host.split(".");
    const region = parts.length >= 4 ? parts[1] : null;
    return {
      provider: "neon",
      label: "Neon (hosted)",
      host,
      port,
      database,
      endpoint,
      region,
      pooled,
      local: false,
    };
  }
  const local = PRIVATE_HOST.test(host);
  return {
    provider: "postgres",
    label: local ? "Self-hosted Postgres" : "Postgres",
    host,
    port,
    database,
    endpoint: null,
    region: null,
    pooled: false,
    local,
  };
}

/** Table-name prefix -> CROK module. Longest prefix wins. */
const MODULES: [string, string][] = [
  ["acct_", "Accounting"],
  ["account_items", "Accounting"],
  ["crm_", "CRM"],
  ["pid_", "PID"],
  ["chat_", "Chat"],
  ["mail_", "Mail"],
  ["vault_", "Files"],
  ["job_file", "Files"],
  ["folder", "Files"],
  ["attachments", "Files"],
  ["documents", "Files"],
  ["time_", "Time"],
  ["schedule_", "Time"],
  ["industry_", "Industry & cost codes"],
  ["job_cost_codes", "Industry & cost codes"],
  ["cost_code", "Industry & cost codes"],
  ["parts", "Catalog"],
  ["part_", "Catalog"],
  ["assembly_", "Catalog"],
  ["price_list", "Catalog"],
  ["catalog_", "Catalog"],
  ["projects", "Jobs & estimates"],
  ["line_items", "Jobs & estimates"],
  ["estimate_", "Jobs & estimates"],
  ["change_orders", "Jobs & estimates"],
  ["bid_", "Jobs & estimates"],
  ["score_card", "Jobs & estimates"],
  ["terms_docs", "Jobs & estimates"],
  ["expense_items", "Receipts"],
  ["receipt", "Receipts"],
  ["employee", "People & access"],
  ["shop_", "People & access"],
  ["user", "Auth"],
  ["session", "Auth"],
  ["account", "Auth"],
  ["verification", "Auth"],
  ["approved_emails", "Auth"],
  ["ingest_", "Telemetry"],
  ["feedback_", "Feedback"],
  ["_migrations", "System"],
  ["deploy", "System"],
];
const SORTED = [...MODULES].sort((a, b) => b[0].length - a[0].length);

export function moduleOf(table: string): string {
  const t = table.toLowerCase();
  for (const [prefix, mod] of SORTED) {
    if (t === prefix || t.startsWith(prefix)) return mod;
  }
  return "Other";
}

export type DbRelation = {
  schema: string;
  name: string;
  rows: number | null;
  /** true when rows is an exact count(*), false when it is the planner estimate. */
  exact: boolean;
  bytes: number | null;
};

export type DbRelationGroup = { module: string; tables: DbRelation[]; rows: number };

/** Group tables by module; groups and tables sorted by name ("Other"/"System" last). */
export function groupRelations(rels: DbRelation[]): DbRelationGroup[] {
  const map = new Map<string, DbRelation[]>();
  for (const r of rels) {
    const mod = r.schema === "public" ? moduleOf(r.name) : `Schema ${r.schema}`;
    const list = map.get(mod) ?? [];
    list.push(r);
    map.set(mod, list);
  }
  const tail = (m: string) => (m === "Other" ? 2 : m === "System" ? 3 : m.startsWith("Schema ") ? 1 : 0);
  return [...map.entries()]
    .map(([module, tables]) => ({
      module,
      tables: tables.sort((a, b) => a.name.localeCompare(b.name)),
      rows: tables.reduce((s, t) => s + Math.max(0, t.rows ?? 0), 0),
    }))
    .sort((a, b) => tail(a.module) - tail(b.module) || a.module.localeCompare(b.module));
}

export type MigrationStatus = {
  applied: number;
  inRepo: number;
  latestApplied: string | null;
  latestInRepo: string | null;
  pending: string[];
  /** Applied in the database but not present in this build (newer deploy or renamed file). */
  unknown: string[];
};

export function migrationStatus(applied: string[], repo: string[]): MigrationStatus {
  const a = [...new Set(applied)].sort();
  const r = [...new Set(repo)].sort();
  const aSet = new Set(a);
  const rSet = new Set(r);
  return {
    applied: a.length,
    inRepo: r.length,
    latestApplied: a.at(-1) ?? null,
    latestInRepo: r.at(-1) ?? null,
    pending: r.filter((n) => !aSet.has(n)),
    unknown: a.filter((n) => !rSet.has(n)),
  };
}

/** Where the app server (the "probe") runs, from its environment. */
export function describeProbe(env: Record<string, string | undefined>, hostname: string): {
  where: string;
  detail: string;
} {
  if (env.CROK_DEMO_MODE === "1") return { where: `Demo server · ${hostname}`, detail: "self-hosted Node" };
  return { where: `Node server · ${hostname}`, detail: "self-hosted" };
}

export function formatBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}
