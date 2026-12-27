import { isSampleOrDemoShop } from "@/lib/catalog-sample";
import type { Sql } from "@/lib/db";

const seedLocks = new Map<string, Promise<void>>();

function bomSize(index: number, partCount: number): number {
  let n: number;
  if (index === 0 || index === 1) n = 1000;
  else if (index === 2) n = 420;
  else if (index === 3) n = 180;
  else if (index % 19 === 0) n = 80 + (index % 50);
  else if (index % 7 === 0) n = 16 + (index % 24);
  else if (index % 3 === 0) n = 5 + (index % 7);
  else n = 1 + (index % 4);
  return Math.max(1, Math.min(n, partCount));
}

async function insertMemberChunk(
  sql: Sql,
  userId: string,
  rows: { assemblyId: number; componentId: number; qty: number }[],
) {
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
  }
}

async function seedInner(sql: Sql, userId: string) {
  const assemblies = await sql.query<{ id: number; notes: string }>(
    `select id, coalesce(notes,'') as notes from parts
     where user_id = $1 and coalesce(is_assembly, false) = true
     order by part_number`,
    [userId],
  );
  if (!assemblies.length) return;

  const counted = await sql.query<{ assembly_id: number; n: number }>(
    `select assembly_id, count(*)::int as n
     from assembly_members where user_id = $1
     group by assembly_id`,
    [userId],
  );
  const have = new Set(counted.map((r) => Number(r.assembly_id)));
  const targets = assemblies.filter((a) => !have.has(a.id) && a.notes === "seed assembly");
  if (!targets.length) return;

  const parts = await sql.query<{ id: number; unit_cost: number }>(
    `select id, unit_cost from parts
     where user_id = $1 and coalesce(is_assembly, false) = false
       and coalesce(active, true) = true
     order by id`,
    [userId],
  );
  if (!parts.length) return;

  const partIds = parts.map((p) => p.id);
  const costs = new Map(parts.map((p) => [p.id, Number(p.unit_cost) || 0]));
  const rows: { assemblyId: number; componentId: number; qty: number }[] = [];
  const rolls = new Map<number, number>();
  const targetIds = new Set(targets.map((t) => t.id));

  assemblies.forEach((asm, index) => {
    if (!targetIds.has(asm.id)) return;
    const n = bomSize(index, partIds.length);
    const start = (asm.id * 17 + index * 31) % partIds.length;
    const used = new Set<number>();
    let roll = 0;
    for (let i = 0; i < n; i += 1) {
      let pid = partIds[(start + i * 3) % partIds.length];
      let guard = 0;
      while (used.has(pid) && guard < 8) {
        pid = partIds[(start + i * 3 + guard + 1) % partIds.length];
        guard += 1;
      }
      if (used.has(pid)) continue;
      used.add(pid);
      const qty = 1 + ((pid + index) % 4);
      rows.push({ assemblyId: asm.id, componentId: pid, qty });
      roll += qty * (costs.get(pid) ?? 0);
    }
    rolls.set(asm.id, roll);
  });

  if (rows.length) await insertMemberChunk(sql, userId, rows);

  for (const asm of targets) {
    const roll = rolls.get(asm.id) ?? 0;
    await sql.query(
      `update parts set unit_cost = $1, list_price = $1 where id = $2 and user_id = $3`,
      [roll, asm.id, userId],
    );
  }
}

export async function seedAssemblyBoms(sql: Sql, userId: string) {
  if (!isSampleOrDemoShop(userId)) return;
  const pending = seedLocks.get(userId);
  if (pending) return pending;
  const work = seedInner(sql, userId).finally(() => seedLocks.delete(userId));
  seedLocks.set(userId, work);
  return work;
}
