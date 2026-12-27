// @ts-check
/**
 * crok doctor: the login the app is using, whether that login owns a table,
 * whether it has BYPASSRLS, whether every RLS table has FORCE, and whether a
 * table outside the legacy list (rls-baseline.mjs) has no row security.
 * Values and URLs are not printed. A missing owner URL is a warning so an
 * install that has not cut over still passes. A bypass, a superuser, a
 * membership in the owner or backup roles, a crok_app-owned table, or a
 * table with row security but not FORCE fails the check. So does a public
 * table with no row security at all that is not on the legacy list.
 */

import { ownerDatabaseUrl } from "./db-owner-url.mjs";
import { RLS_BASELINE } from "./rls-baseline.mjs";

export const APP_ROLE = "crok_app";

export const APP_ROLE_IDENTITY_SQL = `
SELECT current_user AS role,
       r.rolsuper AS superuser,
       r.rolbypassrls AS bypass,
       r.rolcreaterole AS createrole,
       r.rolcreatedb AS createdb,
       r.rolinherit AS inherit
  FROM pg_roles r
 WHERE r.rolname = current_user
`;

export const APP_ROLE_OWNED_SQL = `
SELECT n.nspname || '.' || c.relname AS name
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_roles r ON r.oid = c.relowner
 WHERE r.rolname = current_user
   AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
   AND n.nspname <> 'information_schema'
   AND n.nspname !~ '^pg_'
 ORDER BY 1
 LIMIT 5
`;

export const APP_ROLE_FORCE_SQL = `
SELECT n.nspname || '.' || c.relname AS name
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relrowsecurity
   AND NOT c.relforcerowsecurity
   AND c.relkind IN ('r', 'p')
   AND n.nspname = 'public'
   AND EXISTS (SELECT 1 FROM pg_policy pol WHERE pol.polrelid = c.oid)
 ORDER BY 1
 LIMIT 5
`;

/** $1 is the legacy list. A table on it is not reported. */
export const APP_ROLE_RLS_GAP_SQL = `
SELECT n.nspname || '.' || c.relname AS name
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE NOT c.relrowsecurity
   AND c.relkind IN ('r', 'p')
   AND n.nspname = 'public'
   AND NOT c.relispartition
   AND c.relname <> ALL ($1::text[])
 ORDER BY 1
 LIMIT 10
`;

export const APP_ROLE_MEMBER_SQL = `
SELECT granted.rolname AS name
  FROM pg_auth_members m
  JOIN pg_roles granted ON granted.oid = m.roleid
  JOIN pg_roles member ON member.oid = m.member
 WHERE member.rolname = current_user
   AND granted.rolname IN ('crok', 'crok_backup', 'crok_restore')
 ORDER BY 1
`;

/**
 * @param {string | undefined} url
 */
function postgresUrl(url) {
  const value = String(url ?? "").trim();
  return /^(postgres|postgresql):\/\//i.test(value) ? value : "";
}

/**
 * @param {string} text
 */
function redact(text) {
  return text.replace(/postgres(?:ql)?:\/\/\S+/gi, "postgresql://…");
}

/**
 * @param {{
 *   role: string,
 *   superuser: boolean,
 *   bypass: boolean,
 *   createrole: boolean,
 *   createdb: boolean,
 *   inherit: boolean,
 *   owned: string[],
 *   forceGap: string[],
 *   rlsGap?: string[],
 *   members: string[],
 *   fallback: boolean,
 *   ownerInEnv: boolean,
 *   looseOwnerFile: boolean,
 *   ownerUnreadable: boolean,
 * }} facts
 */
export function formatAppRoleReport(facts) {
  const lines = [
    `Runtime role: ${facts.role}`,
    `Owns a table: ${facts.owned.length ? "yes" : "no"}`,
    `BYPASSRLS: ${facts.bypass ? "yes" : "no"}`,
    `Superuser: ${facts.superuser ? "yes" : "no"}`,
    facts.forceGap.length
      ? `FORCE RLS: missing on ${facts.forceGap.join(", ")}`
      : "FORCE RLS: on for every app table that has a row-security policy",
    (facts.rlsGap ?? []).length
      ? `Row security: missing on ${(facts.rlsGap ?? []).join(", ")}`
      : "Row security: on for every app table outside the legacy list",
  ];
  let fail = false;
  if (facts.superuser || facts.bypass) {
    fail = true;
    lines.push("The runtime role must not be a superuser and must not have BYPASSRLS.");
  }
  if (facts.members.length) {
    fail = true;
    lines.push(`The runtime role is a member of ${facts.members.join(", ")}.`);
  }
  if (facts.forceGap.length) {
    fail = true;
    lines.push("FORCE ROW LEVEL SECURITY is off on a table that has row security.");
  }
  if ((facts.rlsGap ?? []).length) {
    fail = true;
    lines.push(
      "A table has no row security. Add a shop policy with FORCE (or an install policy) in a migration. See scripts/rls-baseline.mjs.",
    );
  }
  if (facts.role === APP_ROLE && facts.owned.length) {
    fail = true;
    lines.push(`crok_app owns ${facts.owned.join(", ")}. The owner of a table can turn row security off.`);
  }
  if (facts.role === APP_ROLE && (facts.createrole || facts.createdb || facts.inherit)) {
    fail = true;
    lines.push("crok_app must be NOCREATEROLE, NOCREATEDB, and NOINHERIT.");
  }
  if (facts.looseOwnerFile) {
    fail = true;
    lines.push("The owner login file /etc/crok/migrate.url must be mode 600.");
  }
  if (facts.role !== APP_ROLE && facts.owned.length) {
    lines.push(
      "Warning: the app is still connected as a role that owns tables. Point DATABASE_URL at crok_app, keep the owner URL in /etc/crok/migrate.url, and restart crok and crok-worker.",
    );
  }
  if (facts.ownerUnreadable) {
    lines.push("Warning: /etc/crok/migrate.url is not readable by this user. Root can read it. Migrations fall back to the runtime login when they cannot.");
  } else if (facts.fallback) {
    lines.push(
      "Warning: migrations are using the runtime login. DATABASE_OWNER_URL is unset and /etc/crok/migrate.url is missing.",
    );
  }
  if (facts.ownerInEnv) {
    lines.push(
      "Warning: DATABASE_OWNER_URL is in this process environment. Keep that URL in /etc/crok/migrate.url so the service environment does not receive the owner login.",
    );
  }
  return { fail, text: lines.join("\n") };
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {{
 *   query?: (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>,
 *   exists?: (path: string) => boolean,
 *   readFile?: (path: string) => string,
 *   stat?: (path: string) => { mode: number },
 * }} [opts]
 */
export async function appRoleDoctor(env, opts = {}) {
  const owner = ownerDatabaseUrl(env, opts);
  const ownerInEnv = Boolean(String(env.DATABASE_OWNER_URL ?? "").trim());
  const looseOwnerFile = owner.source === "file" && owner.mode != null && (owner.mode & 0o077) !== 0;
  const url = postgresUrl(env.DATABASE_URL);
  if (!opts.query && !url) return { fail: false, text: "" };

  /** @type {(text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} */
  let query = opts.query ?? (async () => []);
  /** @type {(() => Promise<void>) | null} */
  let close = null;
  if (!opts.query) {
    const { default: pg } = await import("pg");
    const { databaseUrlForClient, pgClientOptions } = await import("./db-ca.mjs");
    const pool = new pg.Pool(pgClientOptions(databaseUrlForClient(env), { max: 1, connectionTimeoutMillis: 5000, statement_timeout: 15000 }));
    close = () => pool.end();
    query = async (text, params) => (await pool.query(text, params)).rows;
  }
  try {
    const identity = await query(APP_ROLE_IDENTITY_SQL);
    const row = identity[0];
    if (!row) {
      return { fail: true, text: "Runtime role: could not be read." };
    }
    const owned = (await query(APP_ROLE_OWNED_SQL)).map((item) => String(item.name));
    const forceGap = (await query(APP_ROLE_FORCE_SQL)).map((item) => String(item.name));
    const rlsGap = (await query(APP_ROLE_RLS_GAP_SQL, [[...RLS_BASELINE]])).map((item) => String(item.name));
    const members = (await query(APP_ROLE_MEMBER_SQL)).map((item) => String(item.name));
    const asBool = (value) => value === true || value === "t" || value === "true";
    return formatAppRoleReport({
      role: String(row.role),
      superuser: asBool(row.superuser),
      bypass: asBool(row.bypass),
      createrole: asBool(row.createrole),
      createdb: asBool(row.createdb),
      inherit: asBool(row.inherit),
      owned,
      forceGap,
      rlsGap,
      members,
      fallback: owner.fallback,
      ownerInEnv,
      looseOwnerFile,
      ownerUnreadable: owner.unreadable,
    });
  } catch (err) {
    return { fail: true, text: `Runtime role: could not be read. ${redact(err instanceof Error ? err.message : String(err))}` };
  } finally {
    if (close) await close().catch(() => undefined);
  }
}
