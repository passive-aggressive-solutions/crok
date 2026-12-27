/**
 * Office locations. One shop, any number of offices, exactly one main.
 * Pure aside from the Query it is given, so node --test can run it on PGLite.
 * Every read and write is filtered by the caller's shop. Another shop's id
 * answers "not on this shop". Owner and Admin edit. Everyone in the shop can read.
 */
import type { Query } from "./accounting-core.ts";
import { canEditJobs, JOB_NOT_IN_SHOP_MESSAGE, JOB_VIEW_ONLY_MESSAGE } from "./job-guard-core.ts";
import { guardFieldJobAccess, type ShopActor } from "./job-shop-actions.ts";
import type { ShopScope } from "./job-guard-core.ts";
import { DEFAULT_OFFICE_TIME_ZONE, normalizeTimeZone } from "./time-zones.ts";

export const OFFICE_NOT_IN_SHOP = "That office is not on this shop.";
export const OFFICE_EDIT_DENIED = "Only an owner or admin can change office locations.";
export const OFFICE_ARCHIVE_MAIN = "This is the main office. Make another office main first.";
export const OFFICE_MAIN_RETRY = "The main office just changed. Try again.";

/** Why an office cannot be archived while people or jobs still point at it. */
export function officeArchiveReferencedMessage(people: number, jobs: number): string {
  const parts: string[] = [];
  if (people > 0) parts.push(people === 1 ? "1 person" : `${people} people`);
  if (jobs > 0) parts.push(jobs === 1 ? "1 job" : `${jobs} jobs`);
  return parts.length ? `Used by ${parts.join(" and ")}.` : "This office is still in use.";
}
export const OFFICE_MAIN_ARCHIVED = "An archived office cannot be the main office.";
export const OFFICE_ARCHIVED_PICK = "That office is archived. Pick an active office.";
export const OFFICE_NAME_REQUIRED = "An office needs a name.";
export const OFFICE_CODE_FORMAT = "A short code is 1 to 10 letters, digits, or dashes.";

const CODE_RE = /^[A-Za-z0-9-]{1,10}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type OfficeLocation = {
  id: number;
  shopId: string;
  name: string;
  code: string | null;
  address1: string;
  address2: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
  phone: string;
  email: string | null;
  timeZone: string;
  isMain: boolean;
  active: boolean;
  sortOrder: number;
  /** Printed in the proposal header. Off until an owner or admin checks it. */
  showOnEstimate: boolean;
  /** Default tax rate for estimates owned by this office. 0.0825 is 8.25%. */
  taxPct: number;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
};

export type OfficeInput = {
  name: string;
  code?: string | null;
  address1?: string;
  address2?: string;
  city?: string;
  region?: string;
  postalCode?: string;
  country?: string;
  phone?: string;
  email?: string | null;
  timeZone?: string | null;
  /** Omitted on an update leaves the stored choice alone. */
  showOnEstimate?: boolean;
  taxPct?: number;
};

type OfficeRow = {
  id: number;
  shop_id: string;
  name: string;
  code: string | null;
  address_line1: string;
  address_line2: string;
  city: string;
  region: string;
  postal_code: string;
  country: string;
  phone: string;
  email: string | null;
  time_zone?: string | null;
  is_main: boolean;
  active: boolean;
  sort_order: number;
  show_on_estimate?: boolean | null;
  tax_pct?: number | null;
  created_by: string;
  created_at: unknown;
  updated_by: string;
  updated_at: unknown;
};

const SELECT = `select id, shop_id, name, code, address_line1, address_line2, city, region, postal_code, country,
       phone, email, time_zone, is_main, active, sort_order, show_on_estimate, tax_pct, created_by, created_at, updated_by, updated_at
  from office_locations`;

function stamp(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  return v == null ? "" : String(v);
}

function flag(v: unknown): boolean {
  return v === true || v === "t" || v === "true" || v === 1;
}

function toOffice(r: OfficeRow): OfficeLocation {
  return {
    id: Number(r.id),
    shopId: r.shop_id,
    name: r.name,
    code: r.code,
    address1: r.address_line1 ?? "",
    address2: r.address_line2 ?? "",
    city: r.city ?? "",
    region: r.region ?? "",
    postalCode: r.postal_code ?? "",
    country: r.country ?? "",
    phone: r.phone ?? "",
    email: r.email,
    timeZone: String(r.time_zone ?? "").trim() || DEFAULT_OFFICE_TIME_ZONE,
    isMain: flag(r.is_main),
    active: flag(r.active),
    sortOrder: Number(r.sort_order),
    showOnEstimate: flag(r.show_on_estimate),
    taxPct: Number.isFinite(Number(r.tax_pct)) ? Number(r.tax_pct) : 0.0825,
    createdBy: r.created_by ?? "",
    createdAt: stamp(r.created_at),
    updatedBy: r.updated_by ?? "",
    updatedAt: stamp(r.updated_at),
  };
}

/** Owner, or the Admin role. A developer seat does not edit offices. */
export function canEditOffices(me: { role?: string | null; isOwner?: boolean }): boolean {
  if (me.isOwner) return true;
  const role = String(me.role ?? "").trim().toLowerCase();
  return role === "owner" || role === "admin";
}

function assertEditor(me: { role?: string | null; isOwner?: boolean }): void {
  if (!canEditOffices(me)) throw new Error(OFFICE_EDIT_DENIED);
}

export function officeLabel(o: {
  name: string;
  code?: string | null;
  isMain?: boolean;
  active?: boolean;
}): string {
  const code = o.code ? `${o.code} · ` : "";
  const tags = [o.isMain ? "Main" : "", o.active === false ? "archived" : ""].filter(Boolean);
  const base = `${code}${o.name}`;
  return tags.length ? `${base} (${tags.join(", ")})` : base;
}

function clip(value: string | null | undefined, max: number): string {
  return String(value ?? "").trim().slice(0, max);
}

export function normalizeOfficeInput(input: OfficeInput): {
  name: string;
  code: string | null;
  address1: string;
  address2: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
  phone: string;
  email: string | null;
  timeZone: string;
  taxPct: number;
} {
  const name = String(input.name ?? "").trim();
  if (!name) throw new Error(OFFICE_NAME_REQUIRED);
  if (name.length > 120) throw new Error("An office name can be at most 120 characters.");
  const rawCode = String(input.code ?? "").trim();
  if (rawCode && !CODE_RE.test(rawCode)) throw new Error(OFFICE_CODE_FORMAT);
  const email = clip(input.email, 120);
  if (email && !EMAIL_RE.test(email)) throw new Error("Enter an email like name@company.com.");
  return {
    name,
    code: rawCode || null,
    address1: clip(input.address1, 200),
    address2: clip(input.address2, 200),
    city: clip(input.city, 80),
    region: clip(input.region, 80),
    postalCode: clip(input.postalCode, 20),
    country: clip(input.country, 80),
    phone: clip(input.phone, 40),
    email: email || null,
    timeZone: normalizeTimeZone(input.timeZone),
    taxPct: clampTax(input.taxPct),
  };
}

function clampTax(value: number | null | undefined): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0.0825;
  return Math.min(1, Math.max(0, n));
}

/** Undefined leaves an existing office unchanged. A new office treats that as off. */
function showOnEstimateValue(input: OfficeInput): boolean | null {
  if (typeof input.showOnEstimate !== "boolean") return null;
  return input.showOnEstimate;
}

function dbCode(err: unknown): string {
  if (err && typeof err === "object" && "code" in err) return String((err as { code?: string }).code ?? "");
  return "";
}

function dbConstraint(err: unknown): string {
  if (err && typeof err === "object" && "constraint" in err) {
    return String((err as { constraint?: string }).constraint ?? "");
  }
  return "";
}

function friendlyWriteError(err: unknown): never {
  const message = err instanceof Error ? err.message : String(err);
  const blob = `${dbConstraint(err)} ${message}`;
  if (/office_locations_shop_code_uq/i.test(blob)) {
    throw new Error("Another office in this shop already uses that code.");
  }
  if (/office_locations_shop_name_uq/i.test(blob)) {
    throw new Error("Another office in this shop already has that name.");
  }
  if (/office_locations_one_main_uq/i.test(blob)) {
    throw new Error("This shop already has a main office.");
  }
  throw err instanceof Error ? err : new Error(message);
}

async function officesReady(q: Query): Promise<boolean> {
  const rows = await q<{ t: string | null }>(`select to_regclass('public.office_locations') as t`);
  return Boolean(rows[0]?.t);
}

async function columnReady(q: Query, table: string, column: string): Promise<boolean> {
  const rows = await q<{ n: string | null }>(
    `select column_name as n from information_schema.columns
      where table_schema = 'public' and table_name = $1 and column_name = $2`,
    [table, column],
  );
  return Boolean(rows[0]?.n);
}

async function loadOne(q: Query, scope: ShopScope, id: number): Promise<OfficeLocation> {
  const rows = await q<OfficeRow>(`${SELECT} where id = $1 and shop_id = $2`, [id, scope.shopId]);
  if (!rows[0]) throw new Error(OFFICE_NOT_IN_SHOP);
  return toOffice(rows[0]);
}

/** Offices on this shop, including archived. Another shop is never included. */
export async function listOfficesFor(q: Query, scope: ShopScope): Promise<OfficeLocation[]> {
  if (!(await officesReady(q))) return [];
  const rows = await q<OfficeRow>(`${SELECT} where shop_id = $1 order by sort_order, id`, [scope.shopId]);
  return rows.map(toOffice);
}

async function assertUnique(q: Query, shopId: string, name: string, code: string | null, exceptId?: number): Promise<void> {
  const nameHit = await q<{ id: number }>(
    `select id from office_locations
      where shop_id = $1 and lower(btrim(name)) = lower($2) and id <> $3
      limit 1`,
    [shopId, name, exceptId ?? 0],
  );
  if (nameHit[0]) throw new Error("Another office in this shop already has that name.");
  if (!code) return;
  const codeHit = await q<{ id: number }>(
    `select id from office_locations
      where shop_id = $1 and code is not null and lower(code) = lower($2) and id <> $3
      limit 1`,
    [shopId, code, exceptId ?? 0],
  );
  if (codeHit[0]) throw new Error("Another office in this shop already uses that code.");
}

/** Create an office. The first one on the shop becomes main. */
export async function createOfficeFor(
  q: Query,
  me: ShopActor,
  scope: ShopScope,
  userId: string,
  input: OfficeInput,
): Promise<OfficeLocation> {
  assertEditor(me);
  const fields = normalizeOfficeInput(input);
  await assertUnique(q, scope.shopId, fields.name, fields.code);
  const mains = await q<{ n: number }>(
    `select count(*)::int as n from office_locations where shop_id = $1 and is_main`,
    [scope.shopId],
  );
  const isMain = Number(mains[0]?.n ?? 0) === 0;
  const sort = await q<{ n: number }>(
    `select coalesce(max(sort_order), 0)::int as n from office_locations where shop_id = $1`,
    [scope.shopId],
  );
  try {
    const rows = await q<{ id: number }>(
      `insert into office_locations (
         shop_id, name, code, address_line1, address_line2, city, region, postal_code, country,
         phone, email, time_zone, is_main, active, sort_order, show_on_estimate, tax_pct, created_by, updated_by
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,true,$14,$15,$16,$17,$17)
       returning id`,
      [
        scope.shopId,
        fields.name,
        fields.code,
        fields.address1,
        fields.address2,
        fields.city,
        fields.region,
        fields.postalCode,
        fields.country,
        fields.phone,
        fields.email,
        fields.timeZone,
        isMain,
        Number(sort[0]?.n ?? 0) + 1,
        showOnEstimateValue(input) === true,
        fields.taxPct,
        userId,
      ],
    );
    return loadOne(q, scope, Number(rows[0]?.id));
  } catch (err) {
    friendlyWriteError(err);
  }
}

export async function updateOfficeFor(
  q: Query,
  me: ShopActor,
  scope: ShopScope,
  userId: string,
  id: number,
  input: OfficeInput,
): Promise<OfficeLocation> {
  assertEditor(me);
  await loadOne(q, scope, id);
  const fields = normalizeOfficeInput(input);
  await assertUnique(q, scope.shopId, fields.name, fields.code, id);
  try {
    const rows = await q<{ id: number }>(
      `update office_locations set
         name = $3, code = $4, address_line1 = $5, address_line2 = $6, city = $7, region = $8,
         postal_code = $9, country = $10, phone = $11, email = $12, time_zone = $13,
         show_on_estimate = coalesce($14::boolean, show_on_estimate),
         tax_pct = $15,
         updated_by = $16, updated_at = now()
       where id = $1 and shop_id = $2
       returning id`,
      [
        id,
        scope.shopId,
        fields.name,
        fields.code,
        fields.address1,
        fields.address2,
        fields.city,
        fields.region,
        fields.postalCode,
        fields.country,
        fields.phone,
        fields.email,
        fields.timeZone,
        showOnEstimateValue(input),
        fields.taxPct,
        userId,
      ],
    );
    if (!rows[0]) throw new Error(OFFICE_NOT_IN_SHOP);
    return loadOne(q, scope, id);
  } catch (err) {
    if (err instanceof Error && err.message === OFFICE_NOT_IN_SHOP) throw err;
    friendlyWriteError(err);
  }
}

async function referenceBreakdown(q: Query, officeId: number): Promise<{ people: number; jobs: number }> {
  let people = 0;
  let jobs = 0;
  if (await columnReady(q, "employees", "home_office_id")) {
    const rows = await q<{ n: number }>(
      `select count(*)::int as n from employees where home_office_id = $1`,
      [officeId],
    );
    people = Number(rows[0]?.n ?? 0);
  }
  if (await columnReady(q, "field_jobs", "office_id")) {
    const rows = await q<{ n: number }>(`select count(*)::int as n from field_jobs where office_id = $1`, [officeId]);
    jobs = Number(rows[0]?.n ?? 0);
  }
  return { people, jobs };
}

function isMainConflict(err: unknown): boolean {
  const blob = `${dbCode(err)} ${dbConstraint(err)} ${err instanceof Error ? err.message : String(err)}`;
  return /23505/.test(blob) && /office_locations_one_main_uq/i.test(blob);
}

/** Archive instead of delete. Refused while a person or a job still points here, and while it is main. */
export async function archiveOfficeFor(
  q: Query,
  me: ShopActor,
  scope: ShopScope,
  userId: string,
  id: number,
): Promise<OfficeLocation> {
  assertEditor(me);
  const office = await loadOne(q, scope, id);
  if (!office.active) return office;
  if (office.isMain) throw new Error(OFFICE_ARCHIVE_MAIN);
  const used = await referenceBreakdown(q, id);
  if (used.people > 0 || used.jobs > 0) throw new Error(officeArchiveReferencedMessage(used.people, used.jobs));
  await q(
    `update office_locations set active = false, updated_by = $3, updated_at = now()
      where id = $1 and shop_id = $2`,
    [id, scope.shopId, userId],
  );
  return loadOne(q, scope, id);
}

export async function restoreOfficeFor(
  q: Query,
  me: ShopActor,
  scope: ShopScope,
  userId: string,
  id: number,
): Promise<OfficeLocation> {
  assertEditor(me);
  await loadOne(q, scope, id);
  await q(
    `update office_locations set active = true, updated_by = $3, updated_at = now()
      where id = $1 and shop_id = $2`,
    [id, scope.shopId, userId],
  );
  return loadOne(q, scope, id);
}

/**
 * Switch the main office inside the caller's transaction. The shop's rows are
 * locked, the old main is cleared, then the chosen office is set. Those two
 * writes cannot see each other as one update: Postgres checks the one-main
 * index per row. A conflict that still gets through is a retry, not a raw
 * database error. The server runs this inside withTransaction.
 */
export async function setMainOfficeFor(
  q: Query,
  me: ShopActor,
  scope: ShopScope,
  userId: string,
  id: number,
): Promise<OfficeLocation> {
  assertEditor(me);
  const office = await loadOne(q, scope, id);
  if (!office.active) throw new Error(OFFICE_MAIN_ARCHIVED);
  if (office.isMain) return office;
  try {
    await q(`select id from office_locations where shop_id = $1 for update`, [scope.shopId]);
    await q(
      `update office_locations
          set is_main = false, updated_by = $2, updated_at = now()
        where shop_id = $1 and is_main and id <> $3`,
      [scope.shopId, userId, id],
    );
    const rows = await q<{ id: number }>(
      `update office_locations
          set is_main = true, updated_by = $2, updated_at = now()
        where id = $3 and shop_id = $1 and active
        returning id`,
      [scope.shopId, userId, id],
    );
    if (!rows[0]) throw new Error(OFFICE_NOT_IN_SHOP);
  } catch (err) {
    if (err instanceof Error && err.message === OFFICE_NOT_IN_SHOP) throw err;
    if (isMainConflict(err)) throw new Error(OFFICE_MAIN_RETRY);
    throw err;
  }
  return loadOne(q, scope, id);
}

/** Save a new order. Every id must already belong to this shop. */
export async function reorderOfficesFor(
  q: Query,
  me: ShopActor,
  scope: ShopScope,
  userId: string,
  ids: number[],
): Promise<OfficeLocation[]> {
  assertEditor(me);
  const current = await listOfficesFor(q, scope);
  const known = new Set(current.map((o) => o.id));
  if (ids.length !== known.size || ids.some((id) => !known.has(id))) {
    throw new Error(OFFICE_NOT_IN_SHOP);
  }
  for (let i = 0; i < ids.length; i++) {
    await q(
      `update office_locations set sort_order = $3, updated_by = $4, updated_at = now()
        where id = $1 and shop_id = $2`,
      [ids[i], scope.shopId, i + 1, userId],
    );
  }
  return listOfficesFor(q, scope);
}

/**
 * A shop is a company, a seated person, shop roles, a field job, or an estimate
 * (`projects.user_id`). A device row such as ups_readings.shop_id = 'shop' is not.
 */
export async function isRealShop(q: Query, shopId: string): Promise<boolean> {
  const id = shopId.trim();
  if (!id || id === "*") return false;
  const sources: [string, string][] = [
    ["employees", "shop_id"],
    ["company", "shop_id"],
    ["shop_roles", "shop_id"],
    ["field_jobs", "shop_id"],
    ["projects", "user_id"],
  ];
  for (const [table, column] of sources) {
    if (!(await columnReady(q, table, column))) continue;
    const rows = await q<{ n: number }>(
      `select 1 as n from ${table} where btrim(${column}::text) = $1 limit 1`,
      [id],
    );
    if (rows[0]) return true;
  }
  return false;
}

/** Make sure a real shop has a main office. No-op when the table is not there yet, or the id is not a shop. */
export async function ensureMainOffice(q: Query, shopId: string, userId: string): Promise<number | null> {
  if (!shopId || !(await officesReady(q))) return null;
  const main = await q<{ id: number }>(
    `select id from office_locations where shop_id = $1 and is_main order by id limit 1`,
    [shopId],
  );
  if (main[0]) return Number(main[0].id);
  const any = await q<{ id: number }>(
    `select id from office_locations where shop_id = $1 and active order by sort_order, id limit 1`,
    [shopId],
  );
  if (any[0]) {
    await q(
      `update office_locations set is_main = true, updated_by = $3, updated_at = now()
        where id = $1 and shop_id = $2`,
      [Number(any[0].id), shopId, userId],
    );
    return Number(any[0].id);
  }
  if (!(await isRealShop(q, shopId))) return null;
  try {
    const ins = await q<{ id: number }>(
      `insert into office_locations (shop_id, name, is_main, active, sort_order, created_by, updated_by)
       values ($1, 'Main office', true, true, 0, $2, $2)
       returning id`,
      [shopId, userId],
    );
    return ins[0] ? Number(ins[0].id) : null;
  } catch (err) {
    if (dbCode(err) !== "23505") throw err;
    const again = await q<{ id: number }>(
      `select id from office_locations where shop_id = $1 and is_main order by id limit 1`,
      [shopId],
    );
    return again[0] ? Number(again[0].id) : null;
  }
}

/** New people land on the main office. A home office already set is left alone. */
export async function assignDefaultHomeOffice(q: Query, employeeId: number, shopId: string, userId = ""): Promise<void> {
  if (!(await columnReady(q, "employees", "home_office_id"))) return;
  const main = await ensureMainOffice(q, shopId, userId);
  if (!main) return;
  await q(
    `update employees set home_office_id = $3
      where id = $1 and shop_id = $2 and home_office_id is null`,
    [employeeId, shopId, main],
  );
}

/** New field jobs land on the main office. An owning office already set is left alone. */
export async function assignDefaultJobOffice(q: Query, jobId: number, shopId: string, userId = ""): Promise<void> {
  if (!(await columnReady(q, "field_jobs", "office_id"))) return;
  const main = await ensureMainOffice(q, shopId, userId);
  if (!main) return;
  await q(`update field_jobs set office_id = $2 where id = $1 and office_id is null`, [jobId, main]);
}

async function officeOnShop(q: Query, scope: ShopScope, officeId: number): Promise<OfficeLocation> {
  return loadOne(q, scope, officeId);
}

export type PersonHomeOffice = {
  id: number;
  name: string;
  email: string;
  homeOfficeId: number | null;
};

/** People on this shop and the home office each one has. Another shop is not included. */
export async function listPeopleHomeFor(q: Query, scope: ShopScope): Promise<PersonHomeOffice[]> {
  if (!(await columnReady(q, "employees", "shop_id"))) return [];
  const home = await columnReady(q, "employees", "home_office_id");
  const email = (await columnReady(q, "employees", "email")) ? "coalesce(email, '')" : "''";
  const active = (await columnReady(q, "employees", "active")) ? "and active = true" : "";
  const rows = await q<{ id: number; name: string; email: string; home_office_id: number | null }>(
    home
      ? `select id, name, ${email} as email, home_office_id
           from employees where shop_id = $1 ${active} order by name, id`
      : `select id, name, ${email} as email, null::int as home_office_id
           from employees where shop_id = $1 ${active} order by name, id`,
    [scope.shopId],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    email: row.email,
    homeOfficeId: row.home_office_id == null ? null : Number(row.home_office_id),
  }));
}

/** Optional home office. Null clears it. An archived office can stay only if it is already set. */
export async function setHomeOfficeFor(
  q: Query,
  me: ShopActor,
  scope: ShopScope,
  userId: string,
  employeeId: number,
  officeId: number | null,
): Promise<void> {
  assertEditor(me);
  if (!(await columnReady(q, "employees", "home_office_id"))) {
    throw new Error("Home office is not on this database yet.");
  }
  const who = await q<{ id: number; home_office_id: number | null }>(
    `select id, home_office_id from employees where id = $1 and shop_id = $2`,
    [employeeId, scope.shopId],
  );
  if (!who[0]) throw new Error("That person is not on this shop.");
  if (officeId == null) {
    await q(`update employees set home_office_id = null where id = $1 and shop_id = $2`, [employeeId, scope.shopId]);
    return;
  }
  const office = await officeOnShop(q, scope, officeId);
  const current = who[0].home_office_id == null ? null : Number(who[0].home_office_id);
  if (!office.active && current !== office.id) throw new Error(OFFICE_ARCHIVED_PICK);
  await q(`update employees set home_office_id = $3 where id = $1 and shop_id = $2`, [employeeId, scope.shopId, office.id]);
}

function jobShopSql(): string {
  return `id = $1 and ($2::boolean or user_id = any($3::text[]) or shop_id = $4)`;
}

function jobShopParams(scope: ShopScope, jobId: number): [number, boolean, string[], string] {
  return [jobId, scope.bypass === true, [...scope.users], scope.shopId];
}

/**
 * Write the job's office. The shop predicate is on this statement, not only on
 * the check that ran before it. A missing job and another shop's job both
 * answer "not on this shop" and leave the row alone.
 */
export async function writeJobOfficeFor(
  q: Query,
  scope: ShopScope,
  jobId: number,
  officeId: number | null,
): Promise<void> {
  const rows =
    officeId == null
      ? await q<{ id: number }>(
          `update field_jobs set office_id = null where ${jobShopSql()} returning id`,
          jobShopParams(scope, jobId),
        )
      : await q<{ id: number }>(
          `update field_jobs set office_id = $5 where ${jobShopSql()} returning id`,
          [...jobShopParams(scope, jobId), officeId],
        );
  if (!rows[0]) throw new Error(JOB_NOT_IN_SHOP_MESSAGE);
}

/** Optional owning office on a field job. Job edit access, and the job must be on this shop. */
export async function setJobOfficeFor(
  q: Query,
  me: ShopActor,
  scope: ShopScope,
  userId: string,
  jobId: number,
  officeId: number | null,
): Promise<void> {
  if (!canEditJobs(me)) throw new Error(JOB_VIEW_ONLY_MESSAGE);
  await guardFieldJobAccess(q, me, scope, jobId, "edit");
  if (!(await columnReady(q, "field_jobs", "office_id"))) {
    throw new Error("Job office is not on this database yet.");
  }
  const currentRows = await q<{ office_id: number | null }>(
    `select office_id from field_jobs where ${jobShopSql()}`,
    jobShopParams(scope, jobId),
  );
  if (!currentRows[0]) throw new Error(JOB_NOT_IN_SHOP_MESSAGE);
  const current = currentRows[0].office_id == null ? null : Number(currentRows[0].office_id);
  if (officeId == null) {
    await writeJobOfficeFor(q, scope, jobId, null);
    return;
  }
  const office = await officeOnShop(q, scope, officeId);
  if (!office.active && current !== office.id) throw new Error(OFFICE_ARCHIVED_PICK);
  await writeJobOfficeFor(q, scope, jobId, office.id);
  void userId;
}

/**
 * The signed-in person's CROK time zone: their home office's zone, else the
 * shop's main office zone, else "" (the caller falls back to America/New_York).
 * Used for new blank office file names, so a browser that reports UTC does not
 * put UTC in the name.
 */
export async function myOfficeTimeZoneFor(q: Query, scope: ShopScope, userId: string): Promise<string> {
  if (!(await officesReady(q))) return "";
  const offices = await listOfficesFor(q, scope);
  const live = offices.filter((o) => o.active);
  let homeId: number | null = null;
  if (
    (await columnReady(q, "employees", "home_office_id")) &&
    (await columnReady(q, "employees", "user_id")) &&
    (await columnReady(q, "employees", "shop_id"))
  ) {
    const active = (await columnReady(q, "employees", "active")) ? "and active = true" : "";
    const rows = await q<{ home_office_id: number | null }>(
      `select home_office_id from employees
        where shop_id = $1 and user_id = $2 ${active} and home_office_id is not null
        order by id limit 1`,
      [scope.shopId, userId],
    );
    homeId = rows[0]?.home_office_id == null ? null : Number(rows[0].home_office_id);
  }
  const home = homeId == null ? undefined : live.find((o) => o.id === homeId);
  const main = live.find((o) => o.isMain) ?? live[0];
  return String((home ?? main)?.timeZone ?? "").trim();
}
