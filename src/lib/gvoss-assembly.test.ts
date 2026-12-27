import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Query } from "./accounting-core.ts";
import { ensureGvossAssembly, GVOSS_CATALOG } from "./gvoss-assembly.ts";

const SHOP = "shop";
const RAW = 295.15;
const LIST = 416.91;

const SCHEMA = `
create table parts (
  id serial primary key,
  user_id text not null,
  part_number text not null default '',
  description text not null default '',
  part_type text,
  section text not null default 'Material',
  manufacturer text not null default '',
  vendor text not null default '',
  uom text,
  unit text not null default 'ea',
  unit_cost double precision not null default 0,
  list_price double precision not null default 0,
  notes text not null default '',
  active boolean not null default true,
  is_assembly boolean not null default false,
  labor_hours double precision not null default 0,
  source_format text,
  catalogs text not null default '[]'
);
create table assembly_members (
  id serial primary key,
  user_id text not null,
  assembly_id int not null references parts(id) on delete cascade,
  component_id int not null references parts(id) on delete restrict,
  qty double precision not null default 1,
  source_format text,
  customer_supplied boolean not null default false,
  group_label text not null default ''
);
create or replace function crok_catalog_names(raw text)
returns text[]
language sql
immutable
as $$
  select case
    when raw is null or btrim(raw) = '' or left(btrim(raw), 1) <> '[' then array[]::text[]
    else coalesce(
      (
        select array_agg(v)
        from (
          select jsonb_array_elements_text(raw::jsonb) as v
        ) s
        where btrim(v) <> ''
      ),
      array[]::text[]
    )
  end
$$;
create or replace function crok_guess_part_type(part_number text, description text, manufacturer text, extra text)
returns text
language sql
immutable
as $$ select 'Material'::text $$;
create table catalog_prices (
  shop_id text not null,
  catalog_name text not null,
  part_id int not null references parts(id) on delete cascade,
  unit_cost double precision not null default 0,
  list_price double precision not null default 0,
  primary key (shop_id, catalog_name, part_id)
);
`;

describe("GVOSS assembly price", () => {
  it("keeps I6 on a template with members and takes the catalog price when there are none", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(SCHEMA);
    const q: Query = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await q(
      `insert into parts (user_id, part_number, description, unit_cost, list_price, is_assembly)
       values ($1, 'WIRE', 'Wire', 4, 4, false),
              ($1, 'MMA_PRB Field', 'Field kit', $2, $2, true),
              ($1, 'BARE', 'Bare kit', 10, 10, true)`,
      [SHOP, RAW],
    );
    const ids = await q<{ id: number; part_number: string }>(
      `select id, part_number from parts where user_id = $1`,
      [SHOP],
    );
    const idOf = (part: string) => ids.find((row) => row.part_number === part)!.id;
    await q(
      `insert into assembly_members (user_id, assembly_id, component_id, qty) values ($1, $2, $3, 1)`,
      [SHOP, idOf("MMA_PRB Field"), idOf("WIRE")],
    );
    const noted: string[] = [];
    const row = (partNumber: string, price: number) => ({
      partNumber,
      description: partNumber,
      price,
      hours: 0,
      manufacturer: "",
      vendor: "",
    });
    await ensureGvossAssembly(q, SHOP, row("MMA_PRB Field", LIST), async (action) => {
      noted.push(action);
    });
    await ensureGvossAssembly(q, SHOP, row("BARE", LIST));
    const parts = await q<{ part_number: string; is_assembly: boolean; unit_cost: number; list_price: number; catalogs: string }>(
      `select part_number, coalesce(is_assembly, false) as is_assembly, unit_cost, list_price, catalogs
       from parts where user_id = $1 order by part_number, is_assembly`,
      [SHOP],
    );
    const line = (part: string, assembly: boolean) =>
      parts.find((row) => row.part_number === part && row.is_assembly === assembly);
    const kit = line("MMA_PRB Field", true);
    assert.equal(Number(kit?.unit_cost), RAW);
    assert.equal(Number(kit?.list_price), RAW);
    assert.equal(JSON.parse(kit?.catalogs ?? "[]").includes(GVOSS_CATALOG), true);
    assert.equal(noted.includes("update"), false);
    const bare = line("BARE", true);
    assert.equal(Number(bare?.unit_cost), LIST);
    assert.equal(Number(bare?.list_price), LIST);
    assert.equal(JSON.parse(bare?.catalogs ?? "[]").includes(GVOSS_CATALOG), true);
    const prices = await q<{ part_number: string; unit_cost: number }>(
      `select p.part_number, c.unit_cost
       from catalog_prices c
       join parts p on p.id = c.part_id
       where c.shop_id = $1 and c.catalog_name = $2 and coalesce(p.is_assembly, false)
       order by p.part_number`,
      [SHOP, GVOSS_CATALOG],
    );
    assert.deepEqual(
      prices.map((row) => `${row.part_number}:${Number(row.unit_cost)}`),
      [`BARE:${LIST}`, `MMA_PRB Field:${LIST}`],
    );
    const members = await q<{ assembly: string; component: string }>(
      `select a.part_number as assembly, c.part_number as component
       from assembly_members m
       join parts a on a.id = m.assembly_id
       join parts c on c.id = m.component_id
       where a.user_id = $1
       order by a.part_number, c.part_number`,
      [SHOP],
    );
    assert.deepEqual(
      members.map((row) => `${row.assembly}:${row.component}`),
      ["BARE:BARE", "MMA_PRB Field:WIRE"],
    );
  });
});
