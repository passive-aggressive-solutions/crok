/**
 * Remove industry demos whose 14 days are up.
 * One transaction, one shop at a time. crok.shop_id is set for that demo so
 * forced row security matches. Rows are deleted children first.
 * A shop that is not an expired demo_company row is never named by these deletes.
 * The caller opens the transaction and rolls it back when this throws.
 */
import type { Q } from "./core.ts";
import { buildWipeScope, guardedWhere, quoteIdent, type WipeFk, type WipeScope, type WipeTable } from "./wipe-plan.ts";

export type DemoWipe = { wiped: string[]; kept: number; purged: number };

const AUTH_TABLES = [
  "shop_mfa",
  "shop_mfa_ok",
  "shop_mfa_passkey",
  "shop_mfa_challenge",
  "shop_mfa_step",
  "shop_mfa_hold",
  "shop_mfa_method",
  "shop_mfa_offer",
  "auth_enroll_ok",
  "auth_token",
  "session",
  "account",
] as const;

function errorText(err: unknown): { code: string; message: string } {
  const code = err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  const message = err instanceof Error ? err.message : String(err);
  return { code, message };
}

function retryable(err: unknown): boolean {
  const { code, message } = errorText(err);
  if (code === "42501" || /permission denied/i.test(message)) return false;
  return code === "23503" || code === "23514" || /foreign key|constraint|accepted|submitted|read-only|append-only/i.test(message);
}

async function step(q: Q, sql: string, params: unknown[]): Promise<"ok" | "later"> {
  await q(`savepoint crok_wipe`);
  try {
    await q(sql, params);
    await q(`release savepoint crok_wipe`);
    return "ok";
  } catch (err) {
    try {
      await q(`rollback to savepoint crok_wipe`);
    } catch {
      throw err;
    }
    if (retryable(err)) return "later";
    throw err;
  }
}

async function optionalDelete(q: Q, sql: string, params: unknown[]): Promise<void> {
  await q(`savepoint crok_wipe`);
  try {
    await q(sql, params);
    await q(`release savepoint crok_wipe`);
  } catch (err) {
    try {
      await q(`rollback to savepoint crok_wipe`);
    } catch {
      throw err;
    }
    const { code, message } = errorText(err);
    if (code === "42P01" || /does not exist/i.test(message)) return;
    throw err;
  }
}

function colList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (typeof value !== "string" || value === "{}") return [];
  const inner = value.replace(/^\{|\}$/g, "");
  if (!inner) return [];
  return inner.split(",").map((item) => item.replace(/^"|"$/g, ""));
}

async function loadScope(q: Q): Promise<WipeScope> {
  const cols = await q<{ table_name: string; column_name: string; nullable: boolean }>(
    `select c.relname as table_name, a.attname as column_name, not a.attnotnull as nullable
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid
      where n.nspname = 'public'
        and c.relkind in ('r', 'p')
        and a.attnum > 0
        and not a.attisdropped
      order by c.relname, a.attnum`,
  );
  const tables = new Map<string, WipeTable>();
  for (const row of cols) {
    let table = tables.get(row.table_name);
    if (!table) {
      table = { name: row.table_name, columns: [] };
      tables.set(row.table_name, table);
    }
    const nullable = row.nullable === true || (row.nullable as unknown) === "t";
    table.columns.push({ name: row.column_name, nullable });
  }
  const fkRows = await q<{
    name: string;
    child: string;
    parent: string;
    child_cols: unknown;
    parent_cols: unknown;
    deferrable: boolean;
    on_delete: string;
  }>(
    `select con.conname as name,
            src.relname as child,
            dst.relname as parent,
            (select array_agg(sa.attname order by ck.ord)
               from unnest(con.conkey) with ordinality as ck(attnum, ord)
               join pg_attribute sa on sa.attrelid = src.oid and sa.attnum = ck.attnum) as child_cols,
            (select array_agg(da.attname order by pk.ord)
               from unnest(con.confkey) with ordinality as pk(attnum, ord)
               join pg_attribute da on da.attrelid = dst.oid and da.attnum = pk.attnum) as parent_cols,
            con.condeferrable as deferrable,
            con.confdeltype as on_delete
       from pg_constraint con
       join pg_class src on src.oid = con.conrelid
       join pg_class dst on dst.oid = con.confrelid
       join pg_namespace ns on ns.oid = src.relnamespace
      where con.contype = 'f'
        and ns.nspname = 'public'`,
  );
  const fks: WipeFk[] = fkRows.map((row) => ({
    name: row.name,
    child: row.child,
    parent: row.parent,
    childCols: colList(row.child_cols),
    parentCols: colList(row.parent_cols),
    deferrable: row.deferrable === true || (row.deferrable as unknown) === "t",
    onDelete: String(row.on_delete || "a"),
  }));
  return buildWipeScope([...tables.values()], fks);
}

async function deleteShop(q: Q, scope: WipeScope, shopId: string, ownerUserId: string, ownerEmail: string, now: string): Promise<void> {
  const allowed = await q<{ shop_id: string }>(
    `select shop_id from demo_company where shop_id = $1 and expires_at <= $2::timestamptz`,
    [shopId, now],
  );
  if (!allowed.length) throw new Error("Refusing to wipe a shop that is not an expired demo.");

  await q(`select set_config('crok.shop_id', $1, true), set_config('crok.user_id', $2, true)`, [shopId, ownerUserId]);

  const params = [shopId, now];
  let last = "";
  for (const item of scope.steps) {
    if (item.kind !== "defer") continue;
    const names = item.names.map((name) => quoteIdent(name)).join(", ");
    await q(`set constraints ${names} deferred`);
  }

  const deletes = scope.steps.filter((item) => item.kind === "delete");
  let pending = deletes.map((item) => item.table);
  for (let pass = 0; pass < pending.length + 2 && pending.length; pass += 1) {
    const again: string[] = [];
    for (const table of pending) {
      const pred = scope.where.get(table);
      if (!pred) throw new Error(`Demo wipe has no shop predicate for ${table}.`);
      const where = guardedWhere(pred);
      const clear = scope.steps.find((item) => item.kind === "null" && item.table === table);
      if (clear && clear.kind === "null") {
        const sets = clear.columns.map((col) => `${quoteIdent(col)} = null`).join(", ");
        const cleared = await step(q, `update ${quoteIdent(table)} set ${sets} where ${where}`, params);
        if (cleared === "later") last = table;
      }
      const leaf = scope.steps.find((item) => item.kind === "leaves" && item.table === table);
      if (leaf && leaf.kind === "leaves") {
        const col = quoteIdent(leaf.column);
        const parent = quoteIdent(leaf.parentColumn);
        const named = quoteIdent(table);
        for (let n = 0; n < 32; n += 1) {
          await q(`savepoint crok_wipe`);
          try {
            const gone = await q<{ n: number }>(
              `delete from ${named} where ${where} and not exists (
                select 1 from ${named} c where c.${col} = ${named}.${parent}
              ) returning 1 as n`,
              params,
            );
            await q(`release savepoint crok_wipe`);
            if (!gone.length) break;
          } catch (err) {
            try {
              await q(`rollback to savepoint crok_wipe`);
            } catch {
              throw err;
            }
            if (!retryable(err)) throw err;
            last = table;
            break;
          }
        }
      }
      const result = await step(q, `delete from ${quoteIdent(table)} where ${where}`, params);
      if (result === "later") {
        again.push(table);
        last = table;
      }
    }
    if (!again.length) {
      pending = [];
      break;
    }
    if (again.length === pending.length && pass > 0) break;
    pending = again;
  }
  if (pending.length) {
    throw new Error(`Demo wipe could not clear ${pending.join(", ")} (${last}). Nothing was committed.`);
  }

  await optionalDelete(q, `delete from demo_signup where user_id = $1`, [ownerUserId]);
  const left = await q<{ n: number }>(`select count(*)::int as n from employees where user_id = $1`, [ownerUserId]);
  if (Number(left[0]?.n ?? 0) !== 0) return;
  await optionalDelete(q, `delete from field_industries where user_id = $1`, [ownerUserId]);
  for (const table of AUTH_TABLES) {
    const column = table === "session" || table === "account" ? `"userId"` : "user_id";
    await optionalDelete(q, `delete from ${quoteIdent(table)} where ${column} = $1`, [ownerUserId]);
  }
  await optionalDelete(
    q,
    `delete from "user" where id = $1 and not exists (select 1 from employees e where e.user_id = $1)`,
    [ownerUserId],
  );
  await optionalDelete(
    q,
    `delete from demo_signup s
      where lower(s.email) = $1
        and not exists (
          select 1 from demo_company c
           where c.owner_user_id = s.user_id
             and c.expires_at > $2::timestamptz
        )`,
    [ownerEmail, now],
  );
}

/**
 * Delete demo signups that expired before the email was confirmed, and the
 * unverified user that signup created. A verified user, a shop owner, anyone
 * with an employee row or a live demo company, and an unverified user with no
 * demo signup (an install owner that was created and not confirmed yet) stay.
 */
export async function purgeExpiredUnconfirmedDemoUsers(q: Q, now: Date): Promise<number> {
  const rows = await q<{ id: string }>(
    `select u.id
       from "user" u
      where u."emailVerified" = false
        and not exists (select 1 from employees e where e.user_id = u.id)
        and not exists (select 1 from demo_company c where c.owner_user_id = u.id)
        and not exists (select 1 from shop_owner o where o.email = lower(u.email))
        and exists (select 1 from demo_signup s where s.user_id = u.id)
        and not exists (
          select 1 from demo_signup s
           where s.user_id = u.id
             and (s.verified_at is not null or s.expires_at > $1)
        )`,
    [now.toISOString()],
  );
  let purged = 0;
  for (const row of rows) {
    for (const table of AUTH_TABLES) {
      const column = table === "session" || table === "account" ? `"userId"` : "user_id";
      await optionalDelete(q, `delete from ${quoteIdent(table)} where ${column} = $1`, [row.id]);
    }
    await optionalDelete(q, `delete from demo_signup where user_id = $1`, [row.id]);
    const gone = await q<{ id: string }>(
      `delete from "user" where id = $1 and "emailVerified" = false returning id`,
      [row.id],
    );
    if (gone.length) purged += 1;
  }
  return purged;
}

export async function wipeExpiredIndustryDemos(q: Q, now: Date): Promise<DemoWipe> {
  const due = await q<{ shop_id: string; owner_user_id: string; owner_email: string }>(
    `select shop_id, owner_user_id, owner_email from demo_company where expires_at <= $1::timestamptz order by shop_id`,
    [now.toISOString()],
  );
  const keptRows = await q<{ n: number }>(
    `select count(*)::int as n from demo_company where expires_at > $1::timestamptz`,
    [now.toISOString()],
  );
  if (due.length) {
    const scope = await loadScope(q);
    if (scope.unbreakable.length) {
      throw new Error(`Demo wipe cannot order ${scope.unbreakable.join(", ")}. Nothing was committed.`);
    }
    for (const row of due) {
      await deleteShop(q, scope, row.shop_id, row.owner_user_id, row.owner_email, now.toISOString());
    }
    await q(`select set_config('crok.shop_id', '', true), set_config('crok.user_id', '', true)`);
  }
  const purged = await purgeExpiredUnconfirmedDemoUsers(q, now);
  return { wiped: due.map((row) => row.shop_id), kept: Number(keptRows[0]?.n ?? 0), purged };
}
