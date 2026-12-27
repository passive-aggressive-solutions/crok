/**
 * Which shop an owner or admin is looking at.
 *
 * A blank preference keeps the real seat from chooseShopSeat. A sample shop
 * is never that seat and is never a stored preference. The software owner
 * account, with a blank active shop, lands on company shop 10000 when that
 * company exists. A preference counts only for an owner, an admin, or the
 * software owner account, and only when that shop is a company shop or a
 * seat this person already has. Everyone else stays on the seat rule, even
 * if a preference was stored earlier.
 *
 * Adding a shop writes a new company row. Company row id 1 is left alone.
 * This file does not import the step-up module. `shopIdFor` loads it on every list.
 */
import { visibleCompanyRows, visibleCompanyShopIds } from "./family-samples/ids.ts";
import { isSampleShopId } from "./shop-seat.ts";
export type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

/** The main company shop. The software owner with no active shop lands here. */
export const MAIN_COMPANY_SHOP_ID = "10000";

export const SHOP_NAME_MAX = 80;
export const SHOP_ID_MAX = 40;

export const SHOP_NAME_REQUIRED = "A shop needs a name.";
export const SHOP_NAME_LONG = "A shop name is at most 80 characters.";
export const SHOP_ID_REQUIRED = "A shop needs a shop id.";
export const SHOP_ID_LONG = "A shop id is at most 40 characters.";
export const SHOP_ID_FORMAT = "Use letters, digits, dots, dashes, or underscores.";
export const SHOP_ID_TAKEN = "That shop id is already in use.";
export const ADD_SHOP_DENIED = "Only an owner can add a shop.";
export const RENAME_SHOP_DENIED = "Only an owner can rename a shop.";
export const SWITCH_DENIED = "Only an owner or admin can switch shops.";
export const SHOP_NOT_LISTED = "That shop is not on this install.";
export const SHOP_SWITCH_UNREADY = "Shop switching is not set up.";

const SHOP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

export type ShopSeatRef = { shopId: string; role: string };

export type ShopSwitchActor = {
  userId: string;
  softwareOwner: boolean;
  seats: readonly ShopSeatRef[];
};

export type CompanyShopRow = { id: number; name: string; shopId: string };

export type ShopChoice = { shopId: string; name: string; current: boolean };

export type ShopSwitcherState = { canSwitch: boolean; shops: ShopChoice[] };

export type CompanyShopList = {
  canManage: boolean;
  currentShopId: string;
  shops: CompanyShopRow[];
};

function roleOf(role: string): string {
  return role.trim().toLowerCase();
}

function isDuplicate(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === "23505" || /duplicate key value/i.test(String((err as Error)?.message ?? err));
}

/** Owner, admin, or the software owner account. */
export function maySwitchShop(actor: { softwareOwner: boolean; seats: readonly ShopSeatRef[] }): boolean {
  if (actor.seats.some((seat) => roleOf(seat.role) === "showcase")) return false;
  if (actor.softwareOwner) return true;
  return actor.seats.some((seat) => {
    const role = roleOf(seat.role);
    return role === "owner" || role === "admin";
  });
}

/** Owner, or the software owner account. An admin does not add a shop. */
export function mayAddShop(actor: { softwareOwner: boolean; seats: readonly ShopSeatRef[] }): boolean {
  if (actor.softwareOwner) return true;
  return actor.seats.some((seat) => roleOf(seat.role) === "owner");
}

export function shopNameIssue(raw: string): string {
  if (/[\r\n]/.test(raw)) return SHOP_NAME_REQUIRED;
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name) return SHOP_NAME_REQUIRED;
  if (name.length > SHOP_NAME_MAX) return SHOP_NAME_LONG;
  return "";
}

export function shopIdIssue(raw: string): string {
  if (/[\r\n]/.test(raw)) return SHOP_ID_REQUIRED;
  const id = raw.trim();
  if (!id) return SHOP_ID_REQUIRED;
  if (id.length > SHOP_ID_MAX) return SHOP_ID_LONG;
  if (!SHOP_ID_RE.test(id)) return SHOP_ID_FORMAT;
  return "";
}

export function cleanShopName(raw: string): string {
  const issue = shopNameIssue(raw);
  if (issue) throw new Error(issue);
  return raw.trim().replace(/\s+/g, " ");
}

export function cleanShopId(raw: string): string {
  const issue = shopIdIssue(raw);
  if (issue) throw new Error(issue);
  return raw.trim();
}

function realSeatShop(chosenShopId: string | null, userId: string): string {
  const chosen = chosenShopId?.trim() ?? "";
  if (!chosen || isSampleShopId(chosen)) return userId;
  return chosen;
}

/**
 * The shop lists should read. A blank preference, a sample-shop preference,
 * or a person who cannot switch, returns the real seat (or the user id when
 * there is no real seat). The software owner with no usable preference lands
 * on shop 10000 when that company is on this install.
 */
export function resolvedShopId(input: {
  preferred: string;
  softwareOwner: boolean;
  seats: readonly ShopSeatRef[];
  chosenShopId: string | null;
  userId: string;
  companyShopIds: readonly string[];
}): string {
  const companies = input.companyShopIds.map((id) => id.trim()).filter(Boolean);
  const home = input.softwareOwner && companies.includes(MAIN_COMPANY_SHOP_ID) ? MAIN_COMPANY_SHOP_ID : "";
  const fallback = home || realSeatShop(input.chosenShopId, input.userId);
  const preferred = input.preferred.trim();
  if (!preferred || isSampleShopId(preferred)) return fallback;
  if (!maySwitchShop(input)) return fallback;
  const allowed = allowedShopIds(companies, input.seats.map((seat) => seat.shopId));
  if (!allowed.includes(preferred)) return fallback;
  return preferred;
}

/** Company shop ids, then seat shop ids, blanks dropped, first one kept. */
export function allowedShopIds(companyShopIds: readonly string[], seatShopIds: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of [...companyShopIds, ...seatShopIds]) {
    const shop = id.trim();
    if (!shop || seen.has(shop) || isSampleShopId(shop)) continue;
    seen.add(shop);
    out.push(shop);
  }
  return out;
}

export function switchChoices(input: {
  companies: readonly { name: string; shopId: string }[];
  seats: readonly { shopId: string }[];
  current: string;
}): ShopChoice[] {
  const byId = new Map<string, string>();
  for (const seat of input.seats) {
    const id = seat.shopId.trim();
    if (id && !isSampleShopId(id) && !byId.has(id)) byId.set(id, "");
  }
  for (const company of input.companies) {
    const id = company.shopId.trim();
    if (!id || isSampleShopId(id)) continue;
    const name = company.name.trim();
    const prior = byId.get(id);
    if (prior == null || (prior === "" && name)) byId.set(id, name);
  }
  const current = input.current.trim();
  if (current && !isSampleShopId(current) && !byId.has(current)) byId.set(current, "");
  const shops = [...byId.entries()].map(([shopId, name]) => ({
    shopId,
    name,
    current: shopId === current,
  }));
  shops.sort((a, b) => {
    const byName = (a.name || a.shopId).localeCompare(b.name || b.shopId);
    if (byName !== 0) return byName;
    return a.shopId.localeCompare(b.shopId);
  });
  return shops;
}

export async function readPreferredShopId(q: Q, userId: string): Promise<string> {
  const rows = await q<{ active_shop_id: string | null }>(
    `select active_shop_id from user_prefs where user_id = $1 limit 1`,
    [userId],
  );
  return String(rows[0]?.active_shop_id ?? "").trim();
}

export async function companyShopIds(q: Q): Promise<string[]> {
  const rows = await q<{ shop_id: string }>(
    `select btrim(shop_id) as shop_id from company where btrim(shop_id) <> '' order by id`,
  );
  return rows.map((row) => row.shop_id).filter(Boolean);
}

export async function listCompanyShopsFor(q: Q, actor: ShopSwitchActor, currentShopId: string): Promise<CompanyShopList> {
  if (!mayAddShop(actor)) return { canManage: false, currentShopId: "", shops: [] };
  const rows = await q<{ id: number; name: string; shop_id: string }>(
    `select id, name, shop_id from company order by id`,
  );
  return {
    canManage: true,
    currentShopId,
    shops: visibleCompanyRows(
      rows.map((row) => ({ id: Number(row.id), name: row.name ?? "", shopId: row.shop_id ?? "" })),
      actor.softwareOwner,
    ),
  };
}

export async function switcherFor(q: Q, actor: ShopSwitchActor, currentShopId: string): Promise<ShopSwitcherState> {
  if (!maySwitchShop(actor)) return { canSwitch: false, shops: [] };
  const rows = await q<{ name: string; shop_id: string }>(
    `select name, shop_id from company where btrim(shop_id) <> '' order by id`,
  );
  return {
    canSwitch: true,
    shops: switchChoices({
      companies: visibleCompanyRows(
        rows.map((row) => ({ name: row.name ?? "", shopId: row.shop_id ?? "" })),
        actor.softwareOwner,
      ),
      seats: actor.seats,
      current: currentShopId,
    }),
  };
}

async function activeShopColumnReady(q: Q): Promise<boolean> {
  const rows = await q<{ n: string | null }>(
    `select column_name as n from information_schema.columns
      where table_schema = 'public' and table_name = 'user_prefs' and column_name = 'active_shop_id'`,
  );
  return Boolean(rows[0]?.n);
}

export async function setActiveShopFor(q: Q, actor: ShopSwitchActor, shopIdRaw: string): Promise<void> {
  if (!maySwitchShop(actor)) throw new Error(SWITCH_DENIED);
  const shopId = shopIdRaw.trim();
  if (!shopId || shopId.length > SHOP_ID_MAX) throw new Error(SHOP_NOT_LISTED);
  const companies = visibleCompanyShopIds(await companyShopIds(q), actor.softwareOwner);
  const allowed = allowedShopIds(companies, actor.seats.map((seat) => seat.shopId));
  if (!allowed.includes(shopId)) throw new Error(SHOP_NOT_LISTED);
  if (!(await activeShopColumnReady(q))) throw new Error(SHOP_SWITCH_UNREADY);
  await q(
    `insert into user_prefs (user_id, temp_unit, active_shop_id) values ($1, 'F', $2)
     on conflict (user_id) do update set active_shop_id = excluded.active_shop_id`,
    [actor.userId, shopId],
  );
}

export async function insertCompanyShop(q: Q, name: string, shopId: string): Promise<CompanyShopRow> {
  const taken = await q<{ id: number }>(
    `select id from company where btrim(shop_id) <> '' and lower(btrim(shop_id)) = lower($1) limit 1`,
    [shopId],
  );
  if (taken[0]) throw new Error(SHOP_ID_TAKEN);
  try {
    const rows = await q<{ id: number; name: string; shop_id: string }>(
      `insert into company (id, name, shop_id)
       select coalesce((select max(id) from company), 0) + 1, $1, $2
       returning id, name, shop_id`,
      [name, shopId],
    );
    const row = rows[0];
    if (!row) throw new Error("The shop was not added.");
    return { id: Number(row.id), name: row.name, shopId: row.shop_id };
  } catch (err) {
    if (isDuplicate(err)) throw new Error(SHOP_ID_TAKEN);
    throw err;
  }
}

/** Rename a company shop. The shop id is left alone. */
export async function renameCompanyShopFor(
  q: Q,
  actor: ShopSwitchActor,
  input: { id: number; name: string },
): Promise<CompanyShopRow> {
  if (!mayAddShop(actor)) throw new Error(RENAME_SHOP_DENIED);
  const name = cleanShopName(input.name);
  const id = Number(input.id);
  if (!Number.isInteger(id) || id < 1) throw new Error(SHOP_NOT_LISTED);
  const rows = await q<{ id: number; name: string; shop_id: string }>(
    `update company set name = $1 where id = $2 returning id, name, shop_id`,
    [name, id],
  );
  const row = rows[0];
  if (!row) throw new Error(SHOP_NOT_LISTED);
  return { id: Number(row.id), name: row.name, shopId: row.shop_id ?? "" };
}

