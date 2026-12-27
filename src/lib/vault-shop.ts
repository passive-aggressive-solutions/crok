/**
 * Shop ownership for the local vault. The table stores user_id, not shop_id,
 * so a file belongs to the caller's shop when its user_id or created_by is one
 * of that shop's user ids. A missing id and another shop's id throw the same
 * "File not found". Only a platform-developer scope (bypass) skips the filter.
 */
import type { Query } from "./accounting-core.ts";

export const VAULT_NOT_FOUND = "File not found";
export const VAULT_CHECKED_OUT = "Someone else has this checked out.";
export const VAULT_NOT_YOURS = "You do not own this checkout.";

export type VaultScope = {
  userId: string;
  users: readonly string[];
  bypass?: boolean;
};

export type VaultListRow = {
  id: number;
  filename: string;
  content_type: string;
  size: number;
  job_ref: string;
  note: string;
  pocket_id: number | null;
  pocket_label: string | null;
  created_by: string;
  created_name: string | null;
  created_email: string | null;
  created_at: string;
  updated_by: string;
  updated_name: string | null;
  updated_email: string | null;
  updated_at: string;
  locked_by: string | null;
  locked_name: string | null;
  locked_email: string | null;
  locked_at: string | null;
  last_move: string | null;
  last_move_by: string | null;
  last_move_name: string | null;
  last_move_email: string | null;
  last_move_at: string | null;
};

export type VaultTodayRow = {
  id: number;
  filename: string;
  content_type: string;
  data: Buffer | Uint8Array | null;
  updated_at: string;
};

/** `$bypass::boolean or user_id/created_by is one of the shop's user ids`. */
export function vaultShopSql(alias: string, bypassParam: number, usersParam: number): string {
  const p = alias ? `${alias}.` : "";
  return `($${bypassParam}::boolean or ${p}user_id = any($${usersParam}::text[]) or ${p}created_by = any($${usersParam}::text[]))`;
}

function scopeParams(scope: VaultScope): [boolean, string[]] {
  return [scope.bypass === true, [...scope.users]];
}

const LIST_SQL = `select v.id, v.filename, v.content_type, v.size, v.job_ref, v.note, v.pocket_id, p.label as pocket_label,
            v.created_by, uc.name as created_name, uc.email as created_email, v.created_at,
            v.updated_by, uu.name as updated_name, uu.email as updated_email, v.updated_at,
            v.locked_by, ul.name as locked_name, ul.email as locked_email, v.locked_at,
            le.action as last_move, le.user_id as last_move_by,
            lm.name as last_move_name, lm.email as last_move_email, le.at as last_move_at
     from vault_files v
     left join vault_pockets p on p.id = v.pocket_id
     left join "user" uc on uc.id = v.created_by
     left join "user" uu on uu.id = v.updated_by
     left join "user" ul on ul.id = v.locked_by
     left join lateral (
       select action, user_id, at
       from vault_events
       where file_id = v.id and action in ('out','in')
       order by at desc
       limit 1
     ) le on true
     left join "user" lm on lm.id = le.user_id
     where ${vaultShopSql("v", 1, 2)}
     order by v.updated_at desc
     limit 400`;

export async function listVaultRows(q: Query, scope: VaultScope): Promise<VaultListRow[]> {
  return q<VaultListRow>(LIST_SQL, scopeParams(scope));
}

/** Volume pointer for a file this shop already owns. Missing columns throw; the caller keeps the bytea copy. */
export async function vaultFileLocation(
  q: Query,
  scope: VaultScope,
  id: number,
): Promise<{ volume_id: number | null; volume_key: string | null; shop_id: string | null } | null> {
  const pred = vaultShopSql("", 2, 3);
  const rows = await q<{ volume_id: number | null; volume_key: string | null; shop_id: string | null }>(
    `select volume_id, volume_key, shop_id from vault_files where id = $1 and ${pred}`,
    [id, ...scopeParams(scope)],
  );
  return rows[0] ?? null;
}

export async function todayVaultRows(q: Query, scope: VaultScope, day: string): Promise<VaultTodayRow[]> {
  return q<VaultTodayRow>(
    `select id, filename, content_type, data, updated_at
       from vault_files
      where (created_by = $1 or updated_by = $1)
        and (updated_at at time zone 'America/New_York')::date = $2::date
        and ${vaultShopSql("", 3, 4)}
      order by filename`,
    [scope.userId, day, ...scopeParams(scope)],
  );
}

/**
 * Check out or check in one file. The shop predicate is on the read and again
 * on the update. Another shop's id answers "File not found" and is not locked.
 */
export async function checkoutVaultFor(
  q: Query,
  scope: VaultScope,
  id: number,
  take: boolean,
): Promise<{ filename: string }> {
  const pred = vaultShopSql("", 2, 3);
  const rows = await q<{ locked_by: string | null; filename: string }>(
    `select locked_by, filename from vault_files where id = $1 and ${pred}`,
    [id, ...scopeParams(scope)],
  );
  const row = rows[0];
  if (!row) throw new Error(VAULT_NOT_FOUND);
  const filename = row.filename || "a file";
  if (take) {
    if (row.locked_by && row.locked_by !== scope.userId) throw new Error(VAULT_CHECKED_OUT);
  } else if (row.locked_by && row.locked_by !== scope.userId) {
    throw new Error(VAULT_NOT_YOURS);
  }
  const wrote = await q<{ id: number }>(
    take
      ? `update vault_files set locked_by = $4, locked_at = now(), updated_by = $4, updated_at = now()
          where id = $1 and ${pred} returning id`
      : `update vault_files set locked_by = null, locked_at = null, updated_by = $4, updated_at = now()
          where id = $1 and ${pred} returning id`,
    [id, ...scopeParams(scope), scope.userId],
  );
  if (!wrote[0]) throw new Error(VAULT_NOT_FOUND);
  await q(`insert into vault_events (file_id, action, user_id) values ($1,$2,$3)`, [
    id,
    take ? "out" : "in",
    scope.userId,
  ]);
  return { filename };
}
