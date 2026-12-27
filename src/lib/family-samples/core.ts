/**
 * Load and remove the Sample family sample companies (shops 20000-20005).
 *
 * Load is idempotent: a shop whose company row is already a sample is skipped.
 * A shop id in the range that holds anything else is refused, so a real shop
 * is never written into. No demo_company row is written (these never expire)
 * and no shared time code is changed.
 *
 * Remove deletes only rows whose shop_id or user_id is one of the allow-listed
 * ids, the same sweep crok_wipe_shop runs, but as the app role inside the
 * caller's transaction. It counts every row for shops 10000 and 10001 before
 * and after and throws (so the caller rolls back) if anything changed.
 *
 * The caller owns the transaction and the step-up grant. Only the software
 * owner may call these (mayManageFamilySamples).
 *
 * Every sample estimate is a draft. A published or accepted estimate is held by
 * the estimate freeze (0267), which this app role cannot open, so remove stops
 * and names the shop if someone publishes a sample estimate.
 */
import { SAMPLE_COMPANIES, type SampleCompany } from "./data.ts";
import { FAMILY_SAMPLE_SHOP_IDS, FAMILY_SAMPLE_SUFFIX, PROTECTED_SHOP_IDS, isFamilySampleShopId } from "./ids.ts";

export type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export const FAMILY_SAMPLES_DENIED = "Only the software owner can load or remove the Family samples.";
export const SAMPLE_REMOVE_CONFIRM = "Type YES to remove the Family samples.";

export type SampleSampleShop = { shopId: string; name: string; loaded: boolean; projects: number; parts: number };
export type FamilySampleState = { canManage: boolean; shops: SampleSampleShop[] };
export type SampleLoadResult = { loaded: string[]; skipped: string[] };
export type SampleRemoveResult = { removed: string[]; rows: number };

export function mayManageFamilySamples(actor: { softwareOwner: boolean }): boolean {
  return actor.softwareOwner === true;
}

export function assertFamilyShopId(shopId: string): string {
  const id = String(shopId ?? "").trim();
  if ((PROTECTED_SHOP_IDS as readonly string[]).includes(id) || !isFamilySampleShopId(id)) {
    throw new Error("Shop " + (id || "(blank)") + " is not a family sample shop.");
  }
  return id;
}

export function confirmRemoveText(typed: string): void {
  if (String(typed ?? "").trim() !== "YES") throw new Error(SAMPLE_REMOVE_CONFIRM);
}

const ACCESS: Record<string, [string, string][]> = {
  chief_estimator: [["estimate", "admin"], ["job", "view"], ["material", "admin"], ["time", "edit"]],
  project_manager: [["estimate", "edit"], ["job", "admin"], ["time", "edit"], ["expense", "edit"]],
  estimator: [["estimate", "edit"], ["job", "view"], ["material", "view"]],
};

async function scope(q: Q, shopId: string, userId: string): Promise<void> {
  await q("select set_config('crok.shop_id', $1, true), set_config('crok.user_id', $2, true)", [shopId, userId]);
}

async function companyRow(q: Q, shopId: string): Promise<{ id: number; name: string } | null> {
  const rows = await q<{ id: number; name: string }>(
    "select id, name from company where lower(btrim(shop_id)) = lower($1) order by id limit 1",
    [shopId],
  );
  return rows[0] ? { id: Number(rows[0].id), name: String(rows[0].name ?? "") } : null;
}

function isSampleName(name: string): boolean {
  return name.trim().endsWith(FAMILY_SAMPLE_SUFFIX.trim());
}

async function strayRows(q: Q, shopId: string): Promise<number> {
  const rows = await q<{ n: number }>(
    "select ((select count(*) from projects where user_id = $1 or shop_id = $1) + (select count(*) from parts where user_id = $1 or shop_id = $1) + (select count(*) from employees where shop_id = $1))::int as n",
    [shopId],
  );
  return Number(rows[0]?.n ?? 0);
}

export async function familySampleState(q: Q, actor: { softwareOwner: boolean }): Promise<FamilySampleState> {
  if (!mayManageFamilySamples(actor)) return { canManage: false, shops: [] };
  const shops: SampleSampleShop[] = [];
  for (const company of SAMPLE_COMPANIES) {
    const row = await companyRow(q, company.shopId);
    const counts = await q<{ projects: number; parts: number }>(
      "select (select count(*) from projects where user_id = $1)::int as projects, (select count(*) from parts where user_id = $1)::int as parts",
      [company.shopId],
    );
    shops.push({
      shopId: company.shopId,
      name: row?.name || company.name,
      loaded: Boolean(row && isSampleName(row.name)),
      projects: Number(counts[0]?.projects ?? 0),
      parts: Number(counts[0]?.parts ?? 0),
    });
  }
  return { canManage: true, shops };
}

function money(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

async function seedCompany(q: Q, company: SampleCompany, userId: string): Promise<void> {
  const shopId = assertFamilyShopId(company.shopId);
  await scope(q, shopId, userId);
  await q(
    "insert into company (id, name, shop_id) select coalesce((select max(id) from company), 0) + 1, $1, $2",
    [company.name, shopId],
  );

  const offices = new Map<string, number>();
  for (const [i, office] of company.offices.entries()) {
    const rows = await q<{ id: number }>(
      "insert into office_locations (shop_id, name, code, address_line1, city, region, postal_code, country, phone, is_main, sort_order, created_by) values ($1, $2, $3, $4, $5, $6, $7, 'US', $8, $9, $10, $11) returning id",
      [shopId, office.name, office.code, office.address, office.city, office.region, office.postal, office.phone, office.main, i, userId],
    );
    offices.set(office.code, Number(rows[0]!.id));
  }
  const mainOffice = company.offices.find((office) => office.main) ?? company.offices[0];
  const mainOfficeId = mainOffice ? offices.get(mainOffice.code) ?? null : null;

  for (const person of company.people) {
    const rows = await q<{ id: number }>(
      "insert into employees (shop_id, user_id, name, email, role, active, home_office_id, is_manager) values ($1, null, $2, $3, $4, true, $5, $6) returning id",
      [shopId, person.name, person.email, person.role, offices.get(person.office) ?? mainOfficeId, person.manager],
    );
    for (const [moduleId, access] of ACCESS[person.role] ?? ACCESS.estimator!) {
      await q("insert into employee_access (employee_id, module_id, access) values ($1, $2, $3)", [rows[0]!.id, moduleId, access]);
    }
  }

  const clients = new Map<string, { id: string; name: string }>();
  for (const client of company.clients) {
    const rows = await q<{ id: string }>(
      "insert into crm_accounts (shop_id, name, kind, industry, phone, address, notes, is_demo, created_by) values ($1, $2, $3, $4, $5, $6, 'sample-sample', false, $7) returning id",
      [shopId, client.name, client.kind, company.industry, client.phone, client.address, userId],
    );
    clients.set(client.key, { id: String(rows[0]!.id), name: client.name });
  }

  const costs = new Map<string, { description: string; unit: string; unitCost: number }>();
  for (const [partNumber, description, partType, uom, unitCost, listPrice] of company.parts) {
    await q(
      "insert into parts (user_id, shop_id, part_number, description, section, unit, unit_cost, part_type, uom, list_price, active, is_assembly, office_id) values ($1, $1, $2, $3, 'Material', $4, $5, $6, $4, $7, true, false, $8)",
      [shopId, partNumber, description, uom, unitCost, partType, listPrice, mainOfficeId],
    );
    costs.set(partNumber, { description, unit: uom, unitCost });
  }
  for (const [i, [section, code, name, uom, unitCost]] of company.tabs.entries()) {
    await q(
      "insert into tab_items (user_id, shop_id, section, code, name, uom, unit_cost, sort_order, active) values ($1, $1, $2, $3, $4, $5, $6, $7, true)",
      [shopId, section, code, name, uom, unitCost, i],
    );
    costs.set(code, { description: name, unit: uom, unitCost });
  }

  const pm = company.people.find((person) => person.role === "project_manager")?.name ?? "";
  for (const project of company.projects) {
    const client = clients.get(project.clientKey);
    if (!client) throw new Error("Sample estimate " + project.number + " names an unknown client.");
    const lines = project.lines.map(([section, code, qty]) => {
      const item = costs.get(code);
      if (!item) throw new Error("Sample estimate " + project.number + " names an unknown item " + code + ".");
      return { section, code, qty, ...item };
    });
    const created = "2026-11-" + String(10 + (project.seq % 9)).padStart(2, "0") + "T15:00:00Z";
    const rows = await q<{ id: number }>(
      "insert into projects (user_id, shop_id, year, seq, number, name, client, description, overhead_pct, profit_pct, tax_pct, status, bid_state, created_by, crm_account_id, pm_owner, created_at) values ($1, $1, 2026, $2, $3, $4, $5, $6, $7, $8, $9, 'estimate', 'draft', $10, $11, $12, $13) returning id",
      [shopId, project.seq, project.number, project.name, client.name, project.description, company.markup.overhead, company.markup.profit, company.markup.tax, userId, client.id, pm, created],
    );
    const projectId = Number(rows[0]!.id);
    const sections = new Map<string, number>();
    for (const [sort, line] of lines.entries()) {
      let sectionId = sections.get(line.section);
      if (!sectionId) {
        const made = await q<{ id: number }>(
          "insert into estimate_sections (user_id, project_id, name, sort_order, is_default) values ($1, $2, $3, $4, $5) returning id",
          [shopId, projectId, line.section, sections.size, sections.size === 0],
        );
        sectionId = Number(made[0]!.id);
        sections.set(line.section, sectionId);
      }
      await q(
        "insert into line_items (user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order, estimate_section_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        [shopId, projectId, line.section, line.code, line.description, line.qty, line.unit, money(line.unitCost), sort, sectionId],
      );
    }
  }
}

/** Insert every sample shop that is not loaded yet. Safe to run again. */
export async function loadFamilySamples(q: Q, actor: { userId: string; softwareOwner: boolean }): Promise<SampleLoadResult> {
  if (!mayManageFamilySamples(actor)) throw new Error(FAMILY_SAMPLES_DENIED);
  const loaded: string[] = [];
  const skipped: string[] = [];
  for (const company of SAMPLE_COMPANIES) {
    const shopId = assertFamilyShopId(company.shopId);
    const row = await companyRow(q, shopId);
    if (row) {
      if (!isSampleName(row.name)) throw new Error("Shop " + shopId + " is a company that is not a sample. Nothing was loaded.");
      skipped.push(shopId);
      continue;
    }
    if ((await strayRows(q, shopId)) > 0) {
      throw new Error("Shop " + shopId + " already has rows with no sample company. Remove the samples first. Nothing was loaded.");
    }
    await seedCompany(q, company, actor.userId);
    loaded.push(shopId);
  }
  await scope(q, "", "");
  return { loaded, skipped };
}

type Rel = { name: string; cols: string[] };

const SKIP_TABLES = new Set(["_migrations", "shop_wipe_audit", "crok_shop_wipe_gate", "ai_access"]);

async function shopTables(q: Q): Promise<Rel[]> {
  const rows = await q<{ name: string; col: string }>(
    "select c.relname as name, a.attname as col from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped where n.nspname = 'public' and c.relkind in ('r', 'p') and a.attname in ('shop_id', 'user_id') and format_type(a.atttypid, a.atttypmod) in ('text', 'character varying') order by c.relname, a.attname",
  );
  const map = new Map<string, string[]>();
  for (const row of rows) {
    if (SKIP_TABLES.has(row.name)) continue;
    map.set(row.name, [...(map.get(row.name) ?? []), row.col]);
  }
  return [...map.entries()].map(([name, cols]) => ({ name, cols }));
}

function ident(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error("Refusing identifier " + name);
  return '"' + name + '"';
}

async function guarded<T>(q: Q, run: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; err: unknown }> {
  await q("savepoint sample_sample");
  try {
    const value = await run();
    await q("release savepoint sample_sample");
    return { ok: true, value };
  } catch (err) {
    await q("rollback to savepoint sample_sample");
    return { ok: false, err };
  }
}

function denied(err: unknown): boolean {
  const code = String((err as { code?: string } | null)?.code ?? "");
  return code === "42501" || /permission denied/i.test(String((err as Error)?.message ?? err));
}

/** Rows per table for one shop. Tables this role cannot read count as unknown and are skipped. */
async function shopCounts(q: Q, rels: Rel[], shopId: string, userId: string): Promise<Map<string, number>> {
  await scope(q, shopId, userId);
  const out = new Map<string, number>();
  for (const rel of rels) {
    const where = rel.cols.map((col) => ident(col) + " = $1").join(" or ");
    const got = await guarded(q, () => q<{ n: number }>("select count(*)::int as n from " + ident(rel.name) + " where " + where, [shopId]));
    if (got.ok) {
      const n = Number(got.value[0]?.n ?? 0);
      if (n) out.set(rel.name, n);
    } else if (!denied(got.err)) {
      throw got.err;
    }
  }
  return out;
}

function sameCounts(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, n] of a) if (b.get(key) !== n) return false;
  return true;
}

async function sweepShop(q: Q, rels: Rel[], shopId: string, userId: string): Promise<number> {
  assertFamilyShopId(shopId);
  await scope(q, shopId, userId);
  let pending = rels;
  let removed = 0;
  for (let pass = 0; pass < 12 && pending.length; pass += 1) {
    const again: Rel[] = [];
    for (const rel of pending) {
      let retry = false;
      for (const col of rel.cols) {
        const got = await guarded(q, () => q<{ n: number }>("delete from " + ident(rel.name) + " where " + ident(col) + " = $1 returning 1 as n", [shopId]));
        if (got.ok) removed += got.value.length;
        else if (!denied(got.err)) retry = true;
      }
      if (retry) again.push(rel);
    }
    if (again.length === pending.length && pass > 0) break;
    pending = again;
  }
  const left = await shopCounts(q, rels, shopId, userId);
  if (left.size) {
    const hint = left.has("projects") ? " A published or accepted estimate stays frozen; return it to draft first." : "";
    throw new Error("Shop " + shopId + " still has rows in " + [...left.keys()].sort().join(", ") + ". Nothing was removed." + hint);
  }
  return removed;
}

/** Remove every allow-listed sample shop. Throws (caller rolls back) if 10000 or 10001 changed. */
export async function removeFamilySamples(
  q: Q,
  actor: { userId: string; softwareOwner: boolean },
  confirm: string,
): Promise<SampleRemoveResult> {
  if (!mayManageFamilySamples(actor)) throw new Error(FAMILY_SAMPLES_DENIED);
  confirmRemoveText(confirm);
  const rels = await shopTables(q);
  const before = new Map<string, Map<string, number>>();
  for (const id of PROTECTED_SHOP_IDS) before.set(id, await shopCounts(q, rels, id, actor.userId));

  const removed: string[] = [];
  let rows = 0;
  for (const id of FAMILY_SAMPLE_SHOP_IDS) {
    const row = await companyRow(q, id);
    if (row && !isSampleName(row.name)) throw new Error("Shop " + id + " is a company that is not a sample. Nothing was removed.");
    const n = await sweepShop(q, rels, id, actor.userId);
    if (n || row) removed.push(id);
    rows += n;
  }
  await scope(q, "", actor.userId);
  await guarded(q, () => q("update user_prefs set active_shop_id = null where active_shop_id = any($1::text[])", [[...FAMILY_SAMPLE_SHOP_IDS]]));

  for (const id of PROTECTED_SHOP_IDS) {
    const after = await shopCounts(q, rels, id, actor.userId);
    if (!sameCounts(before.get(id)!, after)) throw new Error("Shop " + id + " changed during remove. Nothing was removed.");
  }
  await scope(q, "", "");
  return { removed, rows };
}
