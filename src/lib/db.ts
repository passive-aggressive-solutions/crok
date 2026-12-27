import { pendingMigrations } from "../../scripts/migration-plan.mjs";
import { applyRolePreamble, migrationBody } from "../../scripts/app-role-migration.mjs";
import { databaseUrlForClient, pgClientOptions } from "../../scripts/db-ca.mjs";
import { poolExtra } from "../../scripts/db-pool.mjs";
import { assertDatabaseUtf8 } from "../../scripts/db-encoding.mjs";
import { warnMissingRequired } from "../../scripts/config-registry.mjs";
import { installClientAbortGuard } from "./client-abort.ts";
import { invalidateSchemaProbes } from "./schema-probe.ts";

/** Which database backend is active. */
export type DbSource = "postgres" | "pglite";

// The app pool uses DATABASE_URL only. It does not read DATABASE_OWNER_URL or
// /etc/crok/migrate.url. Those are the owner login, and only migrations use them.
// An empty/whitespace DATABASE_URL (an easy misconfig in deploy UIs) must mean
// "unset" — otherwise production would silently run on the PGLite fallback.
// `process` exists in the Vite client bundle too. Certificate files are read
// only in Node; the browser must not touch them (and must not import node:fs).
const rawDatabaseUrl =
  typeof window === "undefined" && typeof process !== "undefined"
    ? databaseUrlForClient(process.env)
    : undefined;
const databaseUrl =
  rawDatabaseUrl && rawDatabaseUrl.trim() ? rawDatabaseUrl : undefined;

/**
 * Active backend: Postgres when `DATABASE_URL` is set (the shop server, or any
 * configured database), otherwise a local embedded **PGLite** (Postgres compiled
 * to WASM) so the app has a working database even with nothing configured — the
 * live preview included. Point at Postgres by setting `DATABASE_URL`.
 */
export const dbSource: DbSource = databaseUrl ? "postgres" : "pglite";

/**
 * Minimal shared SQL surface, satisfied by both Postgres and PGLite. Both the
 * tagged-template and `.query()` forms resolve to an array of row objects:
 *
 *   const sql = await getSql();
 *   const rows = await sql`select * from todos where id = ${id}`; // parameterized
 *   const rows2 = await sql.query("select * from todos where id = $1", [id]);
 */
export interface Sql {
  <T = Record<string, unknown>>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T[]>;
  query<T = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<T[]>;
}

/**
 * Init state lives on globalThis as promises: dev HMR creates new instances of
 * this module, and two instances racing module-level state would open a second
 * pool or run two concurrent PGLite migration passes (whose duplicate
 * `_migrations` insert rejects — and would get memoized, poisoning every later
 * `getSql()`). A failed init clears its slot so the next call retries.
 */
const globalRef = globalThis as typeof globalThis & {
  __pgSqlPromise__?: Promise<Sql>;
  __pgliteInstance__?: Promise<import("@electric-sql/pglite").PGlite>;
  __pgliteMigrateChain__?: Promise<void>;
  __pgPool__?: import("pg").Pool;
  __pgLongSqlPromise__?: Promise<Sql>;
  __pgLongPool__?: import("pg").Pool;
};

/**
 * Result-type parity: Postgres sends every value as text plus a type OID — the
 * JS value is the DRIVER's parsing choice, and pg and PGLite disagree (pg:
 * int8 -> string, date -> local-midnight Date; PGLite: int8 -> BigInt, which
 * JSON.stringify rejects, date -> UTC Date). Normalize both so preview and
 * production return identical, JSON-safe shapes:
 *   int8/bigint (incl. count(*)) -> number (past 2^53 loses precision — cast
 *                                   `::text` if you ever need huge integers)
 *   date                         -> 'YYYY-MM-DD' string
 *   interval                     -> Postgres interval text
 * numeric already comes back as a string on both (arbitrary precision).
 */
const OID_INT8 = 20;
const OID_DATE = 1082;
const OID_INTERVAL = 1186;
const identity = (v: string) => v;

type Run = <T>(text: string, params: unknown[]) => Promise<T[]>;

/** Wrap a query runner in the tagged-template + `.query()` `Sql` surface. */
function toSql(run: Run): Sql {
  const sql = (async <T = Record<string, unknown>>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T[]> => {
    // Rebuild with $1, $2, … placeholders so values stay parameterized.
    let text = strings[0];
    for (let i = 0; i < values.length; i += 1) text += `$${i + 1}${strings[i + 1]}`;
    return run<T>(text, values);
  }) as unknown as Sql;
  sql.query = <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    run<T>(text, params);
  return sql;
}

function createPostgresSql(): Promise<Sql> {
  globalRef.__pgSqlPromise__ ??= (async () => {
    // Regular Postgres driver: node-postgres (`pg`). One pool per process.
    const { Pool, types } = await import("pg");
    types.setTypeParser(OID_INT8, Number);
    types.setTypeParser(OID_DATE, identity);
    types.setTypeParser(OID_INTERVAL, identity);
    const pool = new Pool(pgClientOptions(databaseUrl, poolExtra("main")));
    try {
      await assertDatabaseUtf8(async (text, params) => {
        const res = await pool.query(text, params ?? []);
        return res.rows as { enc?: string; datname?: string }[];
      });
    } catch (err) {
      await pool.end().catch(() => undefined);
      throw err;
    }
    // Schema is applied by `crok migrate` / `crok update` before this process starts.
    // A request must not migrate: a failed migration has to fail the deploy and leave
    // the previous version running, not change the database on the first page view.
    globalRef.__pgPool__ = pool;
    // Migrations already ran in a previous process. Start with an empty probe cache.
    invalidateSchemaProbes();
    return toSql(async <T>(text: string, params: unknown[]) => {
      const res = await pool.query(text, params);
      return res.rows as T[];
    });
  })().catch((err) => {
    globalRef.__pgSqlPromise__ = undefined;
    throw err;
  });
  return globalRef.__pgSqlPromise__;
}

async function createPgliteSql(): Promise<Sql> {
  // Embedded Postgres, imported on demand so it never loads on the Postgres path.
  // One in-memory instance per process, shared across HMR module instances, so
  // data survives source edits (it resets on dev-server restart).
  globalRef.__pgliteInstance__ ??= (async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const pg = new PGlite({
      parsers: {
        [OID_INT8]: Number,
        [OID_DATE]: identity,
        [OID_INTERVAL]: identity,
      },
    });
    await pg.waitReady;
    await pg.exec(
      "create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())",
    );
    return pg;
  })().catch((err) => {
    globalRef.__pgliteInstance__ = undefined;
    throw err;
  });
  const pg = await globalRef.__pgliteInstance__;

  // Apply migrations/ (the single schema source) so preview matches production.
  // SQL is inlined by the bundler via import.meta.glob (no runtime fs); applied
  // files are tracked in _migrations. The glob does not descend, so the opt-in
  // auth schema under migrations/auth/ stays out. Runs once per module instance
  // — so an HMR reload after adding a migration file applies it live — with
  // passes serialized on a global chain so concurrent callers never
  // double-apply.
  const migrate = async (): Promise<void> => {
    const migrations = import.meta.glob("/migrations/*.sql", {
      query: "?raw",
      import: "default",
      eager: true,
    }) as Record<string, string>;
    const doneRows = await pg.query<{ name: string }>(
      "select name from _migrations",
    );
    const done = doneRows.rows.map((r) => r.name);
    let applied = 0;
    for (const { name, path } of pendingMigrations(Object.keys(migrations), done)) {
      const text = migrations[path];
      // CREATE ROLE cannot run inside a PostgreSQL transaction. PGLite allows
      // it, and the same split keeps preview aligned with crok migrate.
      await applyRolePreamble(text, async (statement, params) => (await pg.query(statement, params ?? [])).rows);
      // Apply + record atomically (parity with scripts/migrate.mjs) so a failed
      // statement can't leave a file half-applied but untracked.
      await pg.transaction(async (tx) => {
        const body = migrationBody(text);
        if (body.trim()) await tx.exec(body);
        await tx.query("insert into _migrations (name) values ($1)", [name]);
      });
      applied += 1;
    }
    if (applied > 0) invalidateSchemaProbes();
  };
  const pass = (globalRef.__pgliteMigrateChain__ ?? Promise.resolve())
    .catch(() => undefined) // an earlier failed pass must not wedge the chain
    .then(migrate);
  globalRef.__pgliteMigrateChain__ = pass;
  await pass;

  return toSql(async <T>(text: string, params: unknown[]) => {
    const result = await pg.query<T>(text, params);
    return result.rows;
  });
}

let sqlPromise: Promise<Sql> | null = null;

async function createSql(): Promise<Sql> {
  if (typeof window !== "undefined") {
    throw new Error(
      "@/lib/db is server-only — call getSql() from a createServerFn handler " +
        "or a server route loader, never from client code.",
    );
  }
  // Demo instance: hard refuse a production database before opening any connection.
  const { startDemoGuards } = await import("./demo/demo.server.ts");
  startDemoGuards();
  return dbSource === "postgres" ? createPostgresSql() : createPgliteSql();
}

/**
 * Get the shared, **server-only** SQL client. Postgres when `DATABASE_URL` is set,
 * otherwise the local PGLite fallback. Memoized — safe to call per request.
 *
 * Postgres schema comes from `migrations/*.sql` applied by `crok migrate` (or
 * `crok update`) before the process serves traffic. PGLite, used only when no
 * database URL is configured, applies those files once at process start.
 */
/**
 * SQL on the long-statement pool (reports and payroll). Same database as
 * getSql(). On PGLite there is one connection, so this is getSql().
 * Default statement timeout is 120s (CROK_DB_LONG_STATEMENT_TIMEOUT_MS).
 */
export function getLongSql(): Promise<Sql> {
  if (dbSource !== "postgres" || !databaseUrl) return getSql();
  globalRef.__pgLongSqlPromise__ ??= (async () => {
    await getSql();
    const { Pool } = await import("pg");
    const pool = new Pool(pgClientOptions(databaseUrl, poolExtra("long")));
    pool.on("error", (err) => console.error("[db] long pool error:", err.message));
    globalRef.__pgLongPool__ = pool;
    return toSql(async <T>(text: string, params: unknown[]) => {
      const res = await pool.query(text, params);
      return res.rows as T[];
    });
  })().catch((err) => {
    globalRef.__pgLongSqlPromise__ = undefined;
    throw err;
  });
  return globalRef.__pgLongSqlPromise__;
}

/**
 * End the shared Postgres pools and the preview PGLite instance.
 * Called once on SIGTERM / SIGINT. Safe when neither was opened.
 */
export async function closeDbPools(): Promise<void> {
  const pools = [globalRef.__pgPool__, globalRef.__pgLongPool__].filter((pool): pool is NonNullable<typeof pool> => Boolean(pool));
  globalRef.__pgPool__ = undefined;
  globalRef.__pgLongPool__ = undefined;
  globalRef.__pgSqlPromise__ = undefined;
  globalRef.__pgLongSqlPromise__ = undefined;
  sqlPromise = null;
  await Promise.all(pools.map((pool) => pool.end().catch(() => undefined)));
  const pgPromise = globalRef.__pgliteInstance__;
  globalRef.__pgliteInstance__ = undefined;
  globalRef.__pgliteMigrateChain__ = undefined;
  if (!pgPromise) return;
  const pg = await pgPromise.catch(() => null);
  if (pg && typeof pg.close === "function") await pg.close().catch(() => undefined);
}

export function getSql(): Promise<Sql> {
  sqlPromise ??= createSql().catch((err) => {
    sqlPromise = null; // don't memoize failures — let the next call retry
    throw err;
  });
  return sqlPromise;
}

/**
 * Run `fn` in one transaction on one connection (Postgres). Commits when `fn` resolves, rolls back
 * when it throws. Use `select ... for update` inside to serialize callers on a row. On the PGLite
 * fallback (one in-process connection, preview only) `fn` runs on the shared client without a
 * transaction: PGLite serializes queries itself and an exclusive transaction would block the other
 * getSql() calls a handler makes.
 */
export async function withTransaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T> {
  const sql = await getSql();
  const pool = globalRef.__pgPool__;
  if (dbSource !== "postgres" || !pool) return fn(sql);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const tx = toSql(async <R>(text: string, params: unknown[]) => (await client.query(text, params)).rows as R[]);
    const out = await fn(tx);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* connection died */
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * The shared PGLite instance (preview only), with `migrations/*.sql` applied.
 * Lets Better Auth persist to the SAME embedded DB as app data in preview (via a
 * Kysely dialect). Throws when `DATABASE_URL` is set (that path uses Postgres).
 */
export async function getPglite(): Promise<import("@electric-sql/pglite").PGlite> {
  if (dbSource !== "pglite") {
    throw new Error("getPglite() is only available on the PGLite fallback (no DATABASE_URL)");
  }
  await getSql();
  const pg = await globalRef.__pgliteInstance__;
  if (!pg) throw new Error("PGLite instance failed to initialize");
  return pg;
}

/**
 * Finish DB bootstrap before the server handles traffic.
 *
 * Opens the backend. PGLite applies `migrations/*.sql` at startup. Postgres does not
 * migrate here. Idempotent — concurrent callers share one promise.
 */
export function ensureDbReady(): Promise<void> {
  return getSql().then(() => undefined);
}

// One startup line when an install or production process is missing required
// names. Optional features stay up. HMR shares the flag so the line is once.
const globalCfg = globalThis as typeof globalThis & { __crokConfigWarned__?: boolean };
if (typeof window === "undefined" && !globalCfg.__crokConfigWarned__) {
  globalCfg.__crokConfigWarned__ = true;
  try {
    installClientAbortGuard();
    warnMissingRequired(process.env);
  } catch {
    /* a configuration check must not stop startup */
  }
}

// Server-only eager start: kick PGLite bootstrap as soon as this module loads in
// Node. Client bundles never hit this path (`getSql` throws in the browser).
const globalBoot = globalThis as typeof globalThis & {
  __pgBootstrapPromise__?: Promise<void>;
};
if (typeof window === "undefined" && dbSource === "pglite") {
  globalBoot.__pgBootstrapPromise__ ??= ensureDbReady().catch((err) => {
    globalBoot.__pgBootstrapPromise__ = undefined;
    console.error("[db] PGLite bootstrap failed:", err);
    throw err;
  });
}
