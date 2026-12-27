/**
 * Who may see a Knox drop. A drop is stored under the person who stored it.
 * That person may read their own drop when the drop's user is in the caller's
 * shop. Uploaders may read other drops in that same shop. Anyone else, a
 * missing id, an expired id, another shop's id, and an owner whose shop list
 * does not include the drop all answer "That drop expired or is gone." A
 * platform-developer scope (bypass) may read across shops. Replacing a drop
 * still requires the caller to be the user who stored it.
 */
import type { Query } from "./accounting-core.ts";

export const KNOX_NOT_FOUND = "That drop expired or is gone.";

/** The files host answers 410, or 404 after it has already deleted an expired drop. */
export const KNOX_HOST_EXPIRED = "That drop expired and was deleted.";

export function knoxHostReadError(status: number): string | null {
  if (status === 404 || status === 410) return KNOX_HOST_EXPIRED;
  if (status >= 200 && status < 300) return null;
  return `Knox refused the read (${status}).`;
}

export type KnoxScope = {
  userId: string;
  users: readonly string[];
  uploader: boolean;
  bypass?: boolean;
};

/**
 * List filter. $1 ownOnly, $2 caller user id, $3 bypass, $4 shop user ids.
 * ownOnly (storage edit, not an uploader) keeps the caller's own drops.
 * An uploader sees drops owned by someone in the shop. Bypass skips the shop
 * half; ownOnly still applies.
 */
export function knoxListFilter(): string {
  return `d.expires_at > now()
    and ($1::boolean = false or d.user_id = $2)
    and ($3::boolean or d.user_id = any($4::text[]) or d.user_id = $2)`;
}

/**
 * Read filter. $1 id, $2 bypass, $3 caller is an uploader, $4 shop user ids,
 * $5 caller user id. The drop's user must be in this shop. An uploader may
 * read those rows. The person who stored the drop may read that one row
 * without being an uploader. A cross-shop owner does not match.
 */
export function knoxReadFilter(): string {
  return `id = $1 and expires_at > now()
    and ($2::boolean or (user_id = any($4::text[]) and ($3::boolean or user_id = $5)))`;
}

function usersOf(scope: KnoxScope): string[] {
  return [...scope.users];
}

export async function listKnoxDropIds(
  q: Query,
  scope: KnoxScope,
  ownOnly: boolean,
): Promise<{ id: string; user_id: string }[]> {
  return q<{ id: string; user_id: string }>(
    `select d.id, d.user_id from knox_drops d
      where ${knoxListFilter()}
      order by d.expires_at`,
    [ownOnly, scope.userId, scope.bypass === true, usersOf(scope)],
  );
}

export async function requireReadableKnoxDrop(q: Query, scope: KnoxScope, id: string): Promise<void> {
  const rows = await q<{ id: string }>(`select id from knox_drops where ${knoxReadFilter()}`, [
    id,
    scope.bypass === true,
    scope.uploader,
    usersOf(scope),
    scope.userId,
  ]);
  if (!rows[0]) throw new Error(KNOX_NOT_FOUND);
}

/** Refuse to replace a drop stored by someone else. A new id is allowed. */
export async function assertOwnKnoxDrop(q: Query, id: string, userId: string): Promise<void> {
  const rows = await q<{ user_id: string }>(`select user_id from knox_drops where id = $1`, [id]);
  if (rows[0] && rows[0].user_id !== userId) throw new Error(KNOX_NOT_FOUND);
}

export async function upsertKnoxDrop(
  q: Query,
  row: { id: string; userId: string; label: string; size: number; days: number; volumeId?: number; shopId?: string },
): Promise<void> {
  const wrote = row.volumeId && row.shopId
    ? await q<{ id: string }>(
        `insert into knox_drops (id, user_id, label, size, days, expires_at, volume_id, shop_id)
         values ($1,$2,$3,$4,$5::int, now() + make_interval(days => $5::int), $6, $7)
         on conflict (id) do update set label = $3, size = $4, days = $5::int,
           expires_at = now() + make_interval(days => $5::int), volume_id = $6, shop_id = $7
         where knox_drops.user_id = $2
         returning id`,
        [row.id, row.userId, row.label, row.size, row.days, row.volumeId, row.shopId],
      )
    : await q<{ id: string }>(
        `insert into knox_drops (id, user_id, label, size, days, expires_at)
         values ($1,$2,$3,$4,$5::int, now() + make_interval(days => $5::int))
         on conflict (id) do update set label = $3, size = $4, days = $5::int,
           expires_at = now() + make_interval(days => $5::int)
         where knox_drops.user_id = $2
         returning id`,
        [row.id, row.userId, row.label, row.size, row.days],
      );
  if (!wrote[0]) throw new Error(KNOX_NOT_FOUND);
}

export type KnoxExpiredRow = { id: string; volume_id: number | null; shop_id: string | null };

/**
 * Expired drops: delete the host object, then the row. A host delete that
 * fails leaves the row so the next run can retry. A second run with nothing
 * expired removes nothing. The id is checked before it is sent to the host.
 */
export async function sweepExpiredKnoxRows(
  q: Query,
  deleteHost: (row: KnoxExpiredRow) => Promise<boolean>,
): Promise<{ removed: string[]; kept: number }> {
  const rows = await q<KnoxExpiredRow>(
    `select id, volume_id, shop_id from knox_drops where expires_at <= now() order by id`,
  );
  const removed: string[] = [];
  let kept = 0;
  for (const row of rows) {
    const id = String(row.id ?? "");
    if (!/^[a-zA-Z0-9]{8,40}$/.test(id)) {
      const gone = await q<{ id: string }>(
        `delete from knox_drops where id = $1 and expires_at <= now() returning id`,
        [id],
      );
      if (gone[0]) removed.push(String(gone[0].id));
      else kept += 1;
      continue;
    }
    let hostGone = false;
    try {
      hostGone = await deleteHost({ id, volume_id: row.volume_id ?? null, shop_id: row.shop_id ?? null });
    } catch {
      hostGone = false;
    }
    if (!hostGone) {
      kept += 1;
      continue;
    }
    const gone = await q<{ id: string }>(
      `delete from knox_drops where id = $1 and expires_at <= now() returning id`,
      [id],
    );
    if (gone[0]) removed.push(String(gone[0].id));
  }
  return { removed, kept };
}

/** Count only. No label, no bytes, no host name. */
export function knoxSweepLog(result: { removed: readonly string[]; kept: number }): string {
  return `[knox-sweep] removed ${result.removed.length}; left ${result.kept}`;
}
