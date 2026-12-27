// @ts-check
/**
 * Pool sizes and statement timeouts for every node-pg Pool this app opens.
 * Defaults match the pools that were hard-coded before these names existed:
 * main 10, auth 10, seeker 3. The long pool is only for reports and payroll.
 */

/**
 * @param {string | undefined} raw
 * @param {number} fallback
 */
export function positiveInt(raw, fallback) {
  if (raw == null || String(raw).trim() === "") return fallback;
  const n = Number(String(raw).trim());
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.floor(n);
}

/**
 * @param {Record<string, string | undefined>} env
 */
export function dbPoolConfig(env) {
  return {
    mainMax: positiveInt(env.CROK_DB_POOL_MAX, 10),
    authMax: positiveInt(env.CROK_DB_AUTH_POOL_MAX, 10),
    seekerMax: positiveInt(env.CROK_DB_SEEKER_POOL_MAX, 3),
    longMax: positiveInt(env.CROK_DB_LONG_POOL_MAX, 2),
    statementTimeoutMs: positiveInt(env.CROK_DB_STATEMENT_TIMEOUT_MS, 30_000),
    longStatementTimeoutMs: positiveInt(env.CROK_DB_LONG_STATEMENT_TIMEOUT_MS, 120_000),
  };
}

/**
 * Idle pool clients stay ref'd unless `allowExitOnIdle` is set, so a process
 * whose HTTP server has closed never reaches a natural exit. A client is
 * ref'd again for the duration of a query.
 * @param {number} max
 * @param {number} statementTimeoutMs
 */
function poolOptions(max, statementTimeoutMs) {
  return { max, statement_timeout: statementTimeoutMs, allowExitOnIdle: true };
}

/**
 * Extra keys for `pgClientOptions`. `statement_timeout` is milliseconds and is
 * sent on the connection startup packet (node-pg), so each pool has its own.
 * @param {"main" | "auth" | "seeker" | "long"} kind
 * @param {Record<string, string | undefined>} [env]
 */
export function poolExtra(kind, env = process.env) {
  const c = dbPoolConfig(env);
  if (kind === "auth") return poolOptions(c.authMax, c.statementTimeoutMs);
  if (kind === "seeker") return poolOptions(c.seekerMax, c.statementTimeoutMs);
  if (kind === "long") return poolOptions(c.longMax, c.longStatementTimeoutMs);
  return poolOptions(c.mainMax, c.statementTimeoutMs);
}
