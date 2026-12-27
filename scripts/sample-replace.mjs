/**
 * Replace the loaded sample company with Harbor & Pine, and drop an empty
 * leftover owner shop. Deletes are limited to sample shop ids, @sample.invalid
 * logins, and shop_owner rows the seed marked source=sample. The confirmed
 * owner's user, password, authenticator, and sessions are snapshotted and
 * checked again before commit.
 */
import { SAMPLE_EMAIL_SUFFIX } from "./seed-sample-core.mjs";
import { SAMPLE_SHOP_IDS } from "./shop-seat.mjs";

const HANDS_OFF = new Set([
  "user",
  "account",
  "session",
  "verification",
  "shop_mfa",
  "shop_mfa_ok",
  "shop_owner",
  "_migrations",
]);

/** Tables that count as business data for the empty-shop check. People do not. */
export const BUSINESS_TABLES = [
  ["projects", "user_id"],
  ["field_jobs", "shop_id"],
  ["recruit_job", "shop_id"],
  ["crm_accounts", "shop_id"],
  ["acct_customers", "shop_id"],
];

function ident(name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`Unexpected identifier ${name}`);
  return `"${name}"`;
}

/**
 * @param {{
 *   confirm?: string,
 *   demoMode?: boolean,
 *   owner?: { email?: string, userId?: string, sample?: boolean } | null,
 * }} opts
 * @returns {string | null}
 */
export function replaceRefusal(opts) {
  if (opts.demoMode) return "Refusing to replace the sample company in demo mode. Nothing was changed.";
  const email = String(opts.confirm ?? "").trim().toLowerCase();
  if (!email || !email.includes("@")) {
    return "Pass --confirm <owner email> to replace the sample company. Nothing was changed.";
  }
  const owner = opts.owner ?? null;
  if (!owner) return `No stored owner matches ${email}. That owner does not exist. Nothing was changed.`;
  if (owner.sample || email.endsWith(SAMPLE_EMAIL_SUFFIX)) {
    return `${email} is a sample login, not the stored owner. Nothing was changed.`;
  }
  if (!owner.userId) return `No CROK account exists for ${email} yet. Nothing was changed.`;
  return null;
}

/**
 * @param {(text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} q
 * @param {string} email
 */
export async function findReplaceOwner(q, email) {
  const rows = await q(
    `select o.email, coalesce(o.source, '') as source, u.id, u.name
       from shop_owner o
       left join "user" u on lower(u.email) = lower(o.email)
      where lower(o.email) = $1`,
    [email.trim().toLowerCase()],
  );
  if (!rows[0]) return null;
  const ownerEmail = String(rows[0].email ?? "").toLowerCase();
  const sample = String(rows[0].source) === "sample" || ownerEmail.endsWith(SAMPLE_EMAIL_SUFFIX);
  return {
    email: ownerEmail,
    userId: rows[0].id ? String(rows[0].id) : "",
    name: String(rows[0].name || ownerEmail),
    sample,
  };
}

/**
 * @param {(text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} q
 * @param {string} userId
 */
export async function ownerAuthSnapshot(q, userId) {
  const user = await q(`select id, email, name from "user" where id = $1`, [userId]);
  const accounts = await q(
    `select "id", coalesce("password", '') as password from "account" where "userId" = $1 order by "id"`,
    [userId],
  );
  const sessions = await q(
    `select "id", "token", "expiresAt"::text as expires from "session" where "userId" = $1 order by "id"`,
    [userId],
  );
  const mfa = await q(`select secret, enabled, fails from shop_mfa where user_id = $1`, [userId]).catch(() => []);
  const mfaOk = await q(`select token, expires_at::text as expires from shop_mfa_ok where user_id = $1 order by token`, [userId]).catch(() => []);
  return {
    user: JSON.stringify(user),
    accounts: JSON.stringify(accounts),
    sessions: JSON.stringify(sessions),
    mfa: JSON.stringify(mfa),
    mfaOk: JSON.stringify(mfaOk),
  };
}

function sameSnapshot(a, b) {
  return a.user === b.user && a.accounts === b.accounts && a.sessions === b.sessions && a.mfa === b.mfa && a.mfaOk === b.mfaOk;
}

async function assertOwnerUntouched(q, userId, before) {
  const after = await ownerAuthSnapshot(q, userId);
  if (!sameSnapshot(before, after)) {
    throw new Error("Refusing to change the owner login, password, authenticator, or sessions.");
  }
}

async function tableExists(q, table) {
  const rows = await q(`select to_regclass($1)::text as t`, [`public.${table}`]);
  return Boolean(rows[0]?.t);
}

async function tablesWithColumn(q, column) {
  const rows = await q(
    `select c.relname as table_name
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       join information_schema.columns col
         on col.table_schema = 'public' and col.table_name = c.relname and col.column_name = $1
      where n.nspname = 'public' and c.relkind in ('r', 'p')
      order by c.relname`,
    [column],
  );
  return rows.map((r) => String(r.table_name)).filter((name) => /^[a-z_][a-z0-9_]*$/.test(name));
}

async function foreignKeys(q) {
  const rows = await q(
    `select src.relname as child_table,
            src_att.attname as child_col,
            dst.relname as parent_table,
            dst_att.attname as parent_col
       from pg_constraint con
       join pg_class src on src.oid = con.conrelid
       join pg_class dst on dst.oid = con.confrelid
       join pg_namespace ns on ns.oid = src.relnamespace
       join pg_attribute src_att on src_att.attrelid = src.oid and src_att.attnum = con.conkey[1]
       join pg_attribute dst_att on dst_att.attrelid = dst.oid and dst_att.attnum = con.confkey[1]
      where con.contype = 'f'
        and ns.nspname = 'public'
        and array_length(con.conkey, 1) = 1
        and array_length(con.confkey, 1) = 1`,
  );
  return rows.map((r) => ({
    child: String(r.child_table),
    childCol: String(r.child_col),
    parent: String(r.parent_table),
    parentCol: String(r.parent_col),
  }));
}

function expandDeletes(statements, fks) {
  const out = [...statements];
  const seen = new Set(statements.map((s) => `${s.table}|${s.where}|${JSON.stringify(s.params)}`));
  for (let depth = 0; depth < 8; depth++) {
    let added = 0;
    for (const stmt of [...out]) {
      if (HANDS_OFF.has(stmt.table)) continue;
      for (const fk of fks) {
        if (fk.parent !== stmt.table || HANDS_OFF.has(fk.child)) continue;
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(fk.child) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(fk.childCol)) continue;
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(fk.parentCol)) continue;
        const where = `${ident(fk.childCol)} in (select ${ident(fk.parentCol)} from ${ident(stmt.table)} where ${stmt.where})`;
        const key = `${fk.child}|${where}|${JSON.stringify(stmt.params)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ table: fk.child, where, params: stmt.params });
        added++;
      }
    }
    if (!added) break;
  }
  return out;
}

async function tryDelete(q, sql, params) {
  await q("savepoint sample_del");
  try {
    const rows = await q(sql, params);
    await q("release savepoint sample_del");
    return rows.length;
  } catch (err) {
    await q("rollback to savepoint sample_del");
    const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
    const message = String(err?.message ?? err);
    if (code === "23503" || /foreign key/i.test(message)) return -1;
    throw err;
  }
}

async function inTransaction(q) {
  try {
    await q("savepoint sample_tx_probe");
    await q("release savepoint sample_tx_probe");
    return true;
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
    if (code === "25P01" || /transaction blocks/i.test(String(err?.message ?? err))) return false;
    throw err;
  }
}

async function runDeletes(q, statements) {
  const ownTx = !(await inTransaction(q));
  if (ownTx) await q("begin");
  try {
  const counts = {};
  let blocked = [];
  for (let pass = 0; pass < 8; pass++) {
    blocked = [];
    let progressed = false;
    for (const stmt of statements) {
      if (HANDS_OFF.has(stmt.table)) continue;
      const n = await tryDelete(q, `delete from ${ident(stmt.table)} where ${stmt.where} returning 1`, stmt.params);
      if (n < 0) blocked.push(stmt.table);
      else if (n > 0) {
        counts[stmt.table] = (counts[stmt.table] ?? 0) + n;
        progressed = true;
      }
    }
    if (!blocked.length) {
      if (ownTx) await q("commit");
      return counts;
    }
    if (!progressed) break;
  }
  if (ownTx) await q("rollback").catch(() => undefined);
  const left = [...new Set(blocked)].sort().join(", ");
  throw new Error(`Sample rows are still referenced (${left}). Nothing was committed.`);
  } catch (err) {
    if (ownTx) await q("rollback").catch(() => undefined);
    throw err;
  }
}

/**
 * @param {(text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} q
 * @param {string} shopId
 */
export async function businessCounts(q, shopId) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const [table, column] of BUSINESS_TABLES) {
    if (!(await tableExists(q, table))) {
      counts[table] = 0;
      continue;
    }
    const rows = await q(`select count(*)::int as n from ${ident(table)} where ${ident(column)} = $1`, [shopId]);
    counts[table] = Number(rows[0]?.n ?? 0);
  }
  return counts;
}

/**
 * Owner seats whose shop is not a sample shop and has no business rows.
 * @param {(text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} q
 * @param {string} ownerUserId
 */
export async function planEmptyLeftoverShops(q, ownerUserId) {
  const seats = await q(
    `select distinct shop_id from employees
      where user_id = $1 and role = 'owner' and active = true
        and not (shop_id = any($2::text[]))`,
    [ownerUserId, SAMPLE_SHOP_IDS],
  );
  const plan = [];
  for (const seat of seats) {
    const shopId = String(seat.shop_id);
    const counts = await businessCounts(q, shopId);
    const business = Object.values(counts).reduce((sum, n) => sum + n, 0);
    if (business > 0) continue;
    const people = await q(`select count(*)::int as n from employees where shop_id = $1`, [shopId]);
    plan.push({ shopId, people: Number(people[0]?.n ?? 0), counts });
  }
  return plan;
}

export function leftoverLines(plan) {
  if (!plan.length) return ["No empty leftover owner shop."];
  return plan.map(
    (shop) =>
      `Empty leftover shop ${shop.shopId} (${shop.people} ${shop.people === 1 ? "person" : "people"}, no jobs or other business rows).`,
  );
}

async function deleteShopScoped(q, shopIds) {
  if (await tableExists(q, "employee_access")) {
    await q(
      `delete from employee_access
        where employee_id in (select id from employees where shop_id = any($1::text[]))`,
      [shopIds],
    );
  }
  const tables = (await tablesWithColumn(q, "shop_id")).filter((table) => !HANDS_OFF.has(table));
  const statements = tables.map((table) => ({
    table,
    where: "shop_id = any($1::text[])",
    params: [shopIds],
  }));
  return runDeletes(q, expandDeletes(statements, await foreignKeys(q)));
}

/**
 * @param {(text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} q
 * @param {string} ownerUserId
 * @param {{ confirm?: boolean }} opts
 */
export async function cleanupEmptyLeftoverShops(q, ownerUserId, opts = {}) {
  const plan = await planEmptyLeftoverShops(q, ownerUserId);
  if (!opts.confirm || !plan.length) return { plan, removed: [] };
  const ownTx = !(await inTransaction(q));
  if (ownTx) await q("begin");
  try {
    const before = await ownerAuthSnapshot(q, ownerUserId);
    const removed = [];
    for (const shop of plan) {
      if (SAMPLE_SHOP_IDS.includes(shop.shopId)) continue;
      const counts = await businessCounts(q, shop.shopId);
      if (Object.values(counts).some((n) => n > 0)) continue;
      await deleteShopScoped(q, [shop.shopId]);
      removed.push(shop);
    }
    await assertOwnerUntouched(q, ownerUserId, before);
    if (ownTx) await q("commit");
    return { plan, removed };
  } catch (err) {
    if (ownTx) await q("rollback").catch(() => undefined);
    throw err;
  }
}

async function sampleUserIds(q, protectUserId) {
  const rows = await q(
    `select id from "user" where lower(email) like $1 and id <> $2`,
    [`%${SAMPLE_EMAIL_SUFFIX}`, protectUserId],
  );
  return rows.map((r) => String(r.id)).filter((id) => id && id !== protectUserId);
}

/**
 * Remove rows that belong to the old or current sample. Does not commit.
 * @param {(text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} q
 * @param {string} protectUserId
 */
export async function removeSampleRows(q, protectUserId) {
  const before = await ownerAuthSnapshot(q, protectUserId);
  const users = await sampleUserIds(q, protectUserId);
  const shops = [...SAMPLE_SHOP_IDS];
  if (await tableExists(q, "employee_access")) {
    await q(
      `delete from employee_access
        where employee_id in (select id from employees where shop_id = any($1::text[]))`,
      [shops],
    );
  }
  /** @type {{ table: string, where: string, params: unknown[] }[]} */
  const statements = [];
  for (const table of await tablesWithColumn(q, "shop_id")) {
    if (HANDS_OFF.has(table)) continue;
    statements.push({ table, where: "shop_id = any($1::text[])", params: [shops] });
  }
  for (const table of await tablesWithColumn(q, "user_id")) {
    if (HANDS_OFF.has(table)) continue;
    statements.push({ table, where: "user_id = any($1::text[])", params: [shops] });
    if (users.length) statements.push({ table, where: "user_id = any($1::text[])", params: [users] });
  }
  const counts = await runDeletes(q, expandDeletes(statements, await foreignKeys(q)));
  if (users.length) {
    const sessions = await q(`delete from "session" where "userId" = any($1::text[]) returning 1`, [users]);
    const accounts = await q(`delete from "account" where "userId" = any($1::text[]) returning 1`, [users]);
    if (await tableExists(q, "shop_mfa")) await q(`delete from shop_mfa where user_id = any($1::text[])`, [users]);
    if (await tableExists(q, "shop_mfa_ok")) await q(`delete from shop_mfa_ok where user_id = any($1::text[])`, [users]);
    const gone = await q(`delete from "user" where id = any($1::text[]) and id <> $2 and lower(email) like $3 returning 1`, [
      users,
      protectUserId,
      `%${SAMPLE_EMAIL_SUFFIX}`,
    ]);
    counts.session = (counts.session ?? 0) + sessions.length;
    counts.account = (counts.account ?? 0) + accounts.length;
    counts.user = gone.length;
  }
  if (await tableExists(q, "verification")) {
    await q(`delete from "verification" where lower(identifier) like $1`, [`%${SAMPLE_EMAIL_SUFFIX}`]);
  }
  const owners = await q(
    `delete from shop_owner where source = 'sample' or lower(email) like $1 returning 1`,
    [`%${SAMPLE_EMAIL_SUFFIX}`],
  );
  counts.shop_owner = owners.length;
  await assertOwnerUntouched(q, protectUserId, before);
  return { tables: counts, users: counts.user ?? 0 };
}

export function formatRemoved(removed) {
  const tables = removed?.tables ?? {};
  const bits = Object.keys(tables)
    .filter((name) => Number(tables[name]) > 0)
    .sort()
    .map((name) => `${tables[name]} ${name}`);
  return bits.length ? bits.join(", ") : "no sample rows";
}

/**
 * One transaction: refuse a missing owner, delete sample rows, drop empty
 * leftover shops, then load Harbor & Pine onto that owner.
 * @param {(text: string, params?: unknown[]) => Promise<any[]>} q
 * @param {{ confirm?: string, env?: Record<string, string | undefined>, loadSample: Function }} opts
 */
export async function runSampleReplace(q, opts) {
  const confirm = String(opts.confirm ?? "").trim().toLowerCase();
  const env = opts.env ?? {};
  if (env.CROK_DEMO_MODE === "1") {
    return { ok: false, message: replaceRefusal({ demoMode: true, confirm }) };
  }
  const owner = confirm.includes("@") ? await findReplaceOwner(q, confirm) : null;
  const message = replaceRefusal({ confirm, demoMode: false, owner });
  if (message) return { ok: false, message };
  const before = await ownerAuthSnapshot(q, owner.userId);
  await q("begin");
  try {
    const removed = await removeSampleRows(q, owner.userId);
    const leftover = await cleanupEmptyLeftoverShops(q, owner.userId, { confirm: true });
    await opts.loadSample(q, { id: owner.userId, email: owner.email, name: owner.name }, { transaction: false, quiet: true });
    await assertOwnerUntouched(q, owner.userId, before);
    await q("commit");
    return { ok: true, replaced: true, email: owner.email, removed, leftover };
  } catch (err) {
    await q("rollback").catch(() => undefined);
    throw err;
  }
}
