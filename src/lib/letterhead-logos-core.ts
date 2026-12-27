/**
 * Letterhead library rows (print_logos). No server imports, so tests and the
 * settings screen can call this directly.
 *
 * The built-in starter is inserted when a shop does not already have it.
 * Removing that starter used to look like a no-op: the delete ran, then the
 * next list inserted the missing starter path again. A hidden row remembers
 * the removal so a later list, including the one the delete returns, does not
 * put it back. Uploads have no starter path, so they were never reinserted.
 */

export const REMOVED_LETTERHEAD_PREFIX = "/logos/removed/";

const VISIBLE = `(public_path is null or public_path not like '${REMOVED_LETTERHEAD_PREFIX}%')`;

export type LogoDb = {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
};

export type LetterheadLogoRow = {
  id: number;
  name: string;
  content_type: string;
  public_path: string | null;
  storage_key: string | null;
  is_default: boolean;
};

export type StarterLogo = { readonly file: string; readonly name: string };

export function isRemovedLetterheadPath(path: string | null | undefined): boolean {
  return typeof path === "string" && path.startsWith(REMOVED_LETTERHEAD_PREFIX);
}

export function letterheadStarterPath(file: string): string {
  return `/logos/${file}`;
}

function bit(v: unknown): boolean {
  return v === true || v === "t" || v === "true" || v === 1 || v === "1";
}

function mapRow(r: LetterheadLogoRow): LetterheadLogoRow {
  return {
    id: Number(r.id),
    name: r.name,
    content_type: r.content_type,
    public_path: r.public_path,
    storage_key: r.storage_key,
    is_default: bit(r.is_default),
  };
}

/** The mark that replaces a removed logo: the default, otherwise the oldest, otherwise none. */
export function replacementLetterheadId(logos: readonly { id: number; isDefault: boolean }[]): string {
  const def = logos.find((logo) => logo.isDefault) ?? logos[0];
  return def ? String(def.id) : "";
}

export function letterheadChoiceAfterRemove(
  current: string,
  saved: string,
  removedId: number | string,
  logos: readonly { id: number; isDefault: boolean }[],
): { current: string; saved: string } {
  const gone = String(removedId);
  const id = replacementLetterheadId(logos);
  return {
    current: current === gone ? id : current,
    saved: saved === gone ? id : saved,
  };
}

export async function seedLetterheadStarters(
  q: LogoDb,
  shopId: string,
  starters: readonly StarterLogo[],
): Promise<void> {
  const have = await q.query<{ public_path: string | null }>(
    `select public_path from print_logos where user_id = $1`,
    [shopId],
  );
  const paths = new Set(have.map((r) => r.public_path).filter((p): p is string => Boolean(p)));
  let makeDefault = have.filter((r) => !isRemovedLetterheadPath(r.public_path)).length === 0;
  for (const starter of starters) {
    const path = letterheadStarterPath(starter.file);
    const removed = `${REMOVED_LETTERHEAD_PREFIX}${starter.file}`;
    if (paths.has(path) || paths.has(removed)) continue;
    await q.query(
      `insert into print_logos (user_id, name, content_type, public_path, is_default)
       values ($1, $2, 'image/jpeg', $3, $4)`,
      [shopId, starter.name, path, makeDefault],
    );
    paths.add(path);
    makeDefault = false;
  }
}

export async function listLetterheadLogos(
  q: LogoDb,
  shopId: string,
  starters: readonly StarterLogo[],
): Promise<LetterheadLogoRow[]> {
  await seedLetterheadStarters(q, shopId, starters);
  const rows = await q.query<LetterheadLogoRow>(
    `select id, name, content_type, public_path, storage_key, is_default
     from print_logos
     where user_id = $1 and ${VISIBLE}
     order by id`,
    [shopId],
  );
  return rows.map(mapRow);
}

export async function setLetterheadDefault(q: LogoDb, shopId: string, id: number): Promise<string | null> {
  const hit = await q.query<{ name: string }>(
    `select name from print_logos where id = $1 and user_id = $2 and ${VISIBLE} limit 1`,
    [id, shopId],
  );
  if (!hit[0]) return null;
  await q.query(`update print_logos set is_default = false where user_id = $1`, [shopId]);
  await q.query(
    `update print_logos set is_default = true where id = $1 and user_id = $2 and ${VISIBLE}`,
    [id, shopId],
  );
  return hit[0].name;
}

export async function removeLetterheadLogo(
  q: LogoDb,
  shopId: string,
  id: number,
  starters: readonly StarterLogo[],
): Promise<{ name: string; rows: LetterheadLogoRow[] }> {
  const found = await q.query<LetterheadLogoRow>(
    `select id, name, content_type, public_path, storage_key, is_default
     from print_logos where id = $1 and user_id = $2 and ${VISIBLE} limit 1`,
    [id, shopId],
  );
  const row = found[0] ? mapRow(found[0]) : undefined;
  if (!row) throw new Error("Logo not found");
  const starter = starters.find((item) => letterheadStarterPath(item.file) === row.public_path);
  await q.query(`delete from print_logos where id = $1 and user_id = $2`, [id, shopId]);
  if (starter) {
    const removed = `${REMOVED_LETTERHEAD_PREFIX}${starter.file}`;
    await q.query(
      `insert into print_logos (user_id, name, content_type, public_path, is_default)
       select $1, $2, $3, $4, false
       where not exists (
         select 1 from print_logos where user_id = $1 and public_path = $4
       )`,
      [shopId, row.name, row.content_type || "image/jpeg", removed],
    );
  }
  if (row.is_default) {
    await q.query(
      `update print_logos set is_default = true
       where id = (
         select id from print_logos
         where user_id = $1 and ${VISIBLE}
         order by id
         limit 1
       )`,
      [shopId],
    );
  }
  const rows = await listLetterheadLogos(q, shopId, starters);
  const next = replacementLetterheadId(rows.map((logo) => ({ id: logo.id, isDefault: logo.is_default })));
  await q.query(
    `update print_prefs set print_logo_id = $1 where user_id = $2 and print_logo_id = $3`,
    [next ? Number(next) : null, shopId, row.id],
  );
  return { name: row.name, rows };
}
