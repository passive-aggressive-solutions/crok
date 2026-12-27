// No catalog data ships with CROK. The sample catalog files that used to be bundled
// here were removed, so the seed below has nothing to load and leaves every shop as is.
// Shops fill their catalog with their own uploaded files (assembly and price imports).
const assembliesCsv = "";
const membersCsv = "";
const materialCsv = "";
import { catalogSeedPlan, isSampleOrDemoShop, readSampleState } from "@/lib/catalog-sample";
import { catalogNamesFromJson, syncShopCatalogs, tombstoneNames } from "@/lib/shop-catalog-core";
import { csvBool, csvNum, parseCsv } from "@/lib/csv";
import type { Sql } from "@/lib/db";
import { partOfficeFor, partsHaveOfficeColumn } from "@/lib/part-office";

export type ImportResult = {
  parts: number;
  assemblies: number;
  members: number;
  skipped: boolean;
};

const seedLocks = new Map<string, Promise<ImportResult>>();

function readCsv(text: string): Record<string, string>[] {
  return parseCsv(text);
}

async function insertChunk(
  sql: Sql,
  userId: string,
  officeId: number | null,
  rows: {
    part_number: string;
    description: string;
    part_type: string;
    manufacturer: string;
    mfg_part: string;
    vendor: string;
    uom: string;
    unit_cost: number;
    list_price: number;
    notes: string;
    active: boolean;
    is_assembly: boolean;
    is_locked: boolean;
    source_id: number | null;
    catalogs: string;
    from_sample: boolean;
  }[],
) {
  const cols = officeId == null ? 19 : 20;
  for (let i = 0; i < rows.length; i += 80) {
    const chunk = rows.slice(i, i + 80);
    const params: unknown[] = [];
    const tuples = chunk.map((r, idx) => {
      const b = idx * cols;
      params.push(
        userId,
        r.part_number,
        r.description,
        r.part_type,
        r.part_type,
        r.manufacturer,
        r.mfg_part,
        r.vendor,
        r.uom,
        r.uom,
        r.unit_cost,
        r.list_price,
        r.notes,
        r.active,
        r.is_assembly,
        r.is_locked,
        r.source_id,
        r.catalogs,
        r.from_sample,
      );
      if (officeId != null) params.push(officeId);
      const placeholders = Array.from({ length: cols }, (_, n) => `$${b + n + 1}`).join(",");
      return `(${placeholders})`;
    });
    await sql.query(
      `insert into parts (
         user_id, part_number, description, part_type, section, manufacturer, mfg_part,
         vendor, uom, unit, unit_cost, list_price, notes, active, is_assembly, is_locked, source_id, catalogs, from_sample
         ${officeId == null ? "" : ", office_id"}
       ) values ${tuples.join(",")}`,
      params,
    );
  }
}

function mapRow(r: Record<string, string>, asAssembly: boolean) {
  const partType = (r.part_type ?? (asAssembly ? "Assembly" : "Misc")).trim() || (asAssembly ? "Assembly" : "Misc");
  const catalog = asAssembly ? partType : partType;
  return {
    part_number: (r.part_number ?? "").trim(),
    description: (r.description ?? "").trim() || (r.part_number ?? "").trim() || (asAssembly ? "Assembly" : "Part"),
    part_type: asAssembly ? "Assembly" : partType,
    manufacturer: (r.manufacturer ?? (asAssembly ? "Assembly" : "")).trim() || (asAssembly ? "Assembly" : ""),
    mfg_part: (r.mfg_part ?? r.part_number ?? "").trim(),
    vendor: (r.vendor ?? (asAssembly ? "Internal" : "")).trim() || (asAssembly ? "Internal" : ""),
    uom: (r.uom ?? "ea").trim() || "ea",
    unit_cost: csvNum(r.unit_cost),
    list_price: csvNum(r.list_price) || csvNum(r.unit_cost),
    notes: r.notes ?? "",
    active: r.active === "" ? true : csvBool(r.active),
    is_assembly: asAssembly || csvBool(r.is_assembly),
    is_locked: csvBool(r.is_locked),
    source_id: r.id ? csvNum(r.id) : null,
    catalogs: JSON.stringify(catalog && catalog !== "Assembly" ? [catalog] : []),
    // Bundled rows are sample rows, including materials that have no source id.
    // A later edit clears the flag so Clear leaves that part alone.
    from_sample: true,
  };
}

async function seedInner(sql: Sql, userId: string): Promise<ImportResult> {
  // Real shops stay empty. Never delete parts or assemblies to make room.
  if (!materialCsv.trim() && !assembliesCsv.trim() && !membersCsv.trim()) {
    return { parts: 0, assemblies: 0, members: 0, skipped: true };
  }
  if (!isSampleOrDemoShop(userId)) {
    return { parts: 0, assemblies: 0, members: 0, skipped: true };
  }
  const stateRows = await sql.query<{ state: string }>(
    "select state from catalog_sample_state where shop_id = $1",
    [userId],
  );
  const existing = await sql.query<{ n: number }>(
    "select count(*)::int as n from parts where user_id = $1",
    [userId],
  );
  const n = Number(existing[0]?.n ?? 0);
  if (catalogSeedPlan(userId, n, readSampleState(stateRows[0]?.state)) !== "load") {
    const assemblies = await sql.query<{ n: number }>(
      "select count(*)::int as n from parts where user_id = $1 and coalesce(is_assembly,false) = true",
      [userId],
    );
    return { parts: n, assemblies: Number(assemblies[0]?.n ?? 0), members: 0, skipped: true };
  }

  const blocked = await tombstoneNames((text, params) => sql.query(text, params), userId);
  const partRows = readCsv(materialCsv)
    .map((r) => mapRow(r, false))
    .filter((row) => !catalogNamesFromJson(row.catalogs).some((name) => blocked.has(name)));
  const assemblyRows = readCsv(assembliesCsv).map((r) => mapRow(r, true));
  const members = readCsv(membersCsv);

  const probe = <T>(text: string, params?: unknown[]) => sql.query<T>(text, params);
  const officeId = (await partsHaveOfficeColumn(probe)) ? await partOfficeFor(probe, { shopId: userId }) : null;
  if (partRows.length) await insertChunk(sql, userId, officeId, partRows);
  if (assemblyRows.length) await insertChunk(sql, userId, officeId, assemblyRows);

  await sql.query(
    `update parts p
        set part_type = g.guess,
            section = g.guess
       from (
         select id, crok_guess_part_type(part_number, description, manufacturer, mfg_part) as guess
           from parts
          where user_id = $1 and coalesce(is_assembly, false) = false
       ) g
      where p.id = g.id`,
    [userId],
  );

  let memberCount = 0;
  if (members.length) {
    const mapRows = await sql.query<{ id: number; source_id: number }>(
      `select id, source_id from parts where user_id = $1 and source_id is not null`,
      [userId],
    );
    const bySource = new Map(mapRows.map((r) => [Number(r.source_id), r.id]));
    const rows: { assemblyId: number; componentId: number; qty: number }[] = [];
    for (const m of members) {
      const assemblyId = bySource.get(csvNum(m.assembly_id));
      const componentId = bySource.get(csvNum(m.component_id));
      if (!assemblyId || !componentId) continue;
      rows.push({ assemblyId, componentId, qty: csvNum(m.qty) || 1 });
    }
    for (let i = 0; i < rows.length; i += 120) {
      const chunk = rows.slice(i, i + 120);
      const params: unknown[] = [];
      const tuples = chunk.map((r, idx) => {
        const b = idx * 4;
        params.push(userId, r.assemblyId, r.componentId, r.qty);
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4})`;
      });
      await sql.query(
        `insert into assembly_members (user_id, assembly_id, component_id, qty)
         values ${tuples.join(",")}`,
        params,
      );
      memberCount += chunk.length;
    }
  }

  const totals = await sql.query<{ parts: number; assemblies: number }>(
    `select
       count(*) filter (where coalesce(is_assembly,false) = false)::int as parts,
       count(*) filter (where coalesce(is_assembly,false) = true)::int as assemblies
     from parts where user_id = $1`,
    [userId],
  );
  await sql.query(
    `insert into catalog_sample_state (shop_id, state) values ($1, 'loaded')
     on conflict (shop_id) do update set state = 'loaded', at = now()
     where catalog_sample_state.state is distinct from 'cleared'`,
    [userId],
  );

  await syncShopCatalogs((text, params) => sql.query(text, params), userId);

  return {
    parts: Number(totals[0]?.parts ?? partRows.length),
    assemblies: Number(totals[0]?.assemblies ?? assemblyRows.length),
    members: memberCount,
    skipped: false,
  };
}

export async function seedShopCatalog(sql: Sql, userId: string): Promise<ImportResult> {
  const running = seedLocks.get(userId);
  if (running) return running;
  const run = seedInner(sql, userId).finally(() => seedLocks.delete(userId));
  seedLocks.set(userId, run);
  return run;
}
