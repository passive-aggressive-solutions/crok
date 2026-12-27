// @ts-check
/**
 * Migration 0238 creates role crok_app. PostgreSQL refuses CREATE ROLE inside
 * a transaction, and the migrator wraps each file in one. The preamble between
 * the markers is one CREATE ROLE statement. The runner executes it by itself
 * when the role is missing, then applies the rest in the normal transaction.
 * A second apply skips the create. The password is never in this file.
 */

const START = "-- crok-migrate: role-preamble";
const END = "-- crok-migrate: end-role-preamble";

/**
 * @param {string} sql
 * @returns {{ preamble: string, body: string }}
 */
export function splitRolePreamble(sql) {
  const start = sql.indexOf(START);
  const end = sql.indexOf(END);
  if (start < 0 || end < 0 || end < start) return { preamble: "", body: sql };
  const preamble = sql.slice(start + START.length, end).trim();
  const body = `${sql.slice(0, start)}${sql.slice(end + END.length)}`.replace(/^\s*\n/, "");
  return { preamble, body };
}

/**
 * @param {string} preamble
 * @returns {{ role: string, statement: string } | null}
 */
export function roleStatement(preamble) {
  const statement = preamble
    .split(";")
    .map((part) => part.trim())
    .find((part) => /^create\s+role\s+/i.test(part));
  if (!statement) return null;
  const match = /^create\s+role\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/i.exec(statement);
  if (!match) return null;
  return { role: match[1], statement };
}

/**
 * Create the preamble role when this connection is allowed to and the role
 * is not already there. Does not change LOGIN or the password of a role
 * that already exists.
 * @param {string} sql
 * @param {(text: string, params?: unknown[]) => Promise<unknown[]>} query
 */
export async function applyRolePreamble(sql, query) {
  const parsed = roleStatement(splitRolePreamble(sql).preamble);
  if (!parsed) return;
  const existing = await query("SELECT 1 AS ok FROM pg_roles WHERE rolname = $1", [parsed.role]);
  if (existing.length > 0) return;
  try {
    await query(parsed.statement);
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
    if (code === "42710") return;
    if (code === "42501") {
      throw new Error(
        `${parsed.role} does not exist and this connection cannot CREATE ROLE. On the database host, as postgres, create it before migrate. The migration does not set a password.`,
      );
    }
    throw err;
  }
}

/**
 * SQL to run inside the migration transaction.
 * @param {string} sql
 */
export function migrationBody(sql) {
  return splitRolePreamble(sql).body;
}

const JOB_QUEUE_START = "do $crok_app_job_queue$";
const JOB_QUEUE_END = "$crok_app_job_queue$;";

/**
 * The job-queue repair at the end of migration 0238. migrate runs it again
 * after graphile-worker creates that schema, so a fresh database gets the
 * same grants and policies as a database that already had the queue.
 * @param {string} migrationSql
 */
export function jobQueueRepairSql(migrationSql) {
  const start = migrationSql.indexOf(JOB_QUEUE_START);
  const end = migrationSql.indexOf(JOB_QUEUE_END);
  if (start < 0 || end < start) {
    throw new Error("0238 is missing the job-queue repair.");
  }
  return migrationSql.slice(start, end + JOB_QUEUE_END.length);
}
