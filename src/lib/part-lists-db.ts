import { getSql } from "@/lib/db";
import { requireTables } from "@/lib/schema-ready";
import type { PartList } from "@/lib/types";

let ready = false;

/** Part lists come from migrations. A request only checks that the catalog has them. */
export async function ensurePartLists() {
  if (ready) return;
  const sql = await getSql();
  await requireTables(sql.query, ["part_lists", "part_list_events"], "Part lists");
  ready = true;
}

type ListRow = {
  id: number;
  project_id: number;
  name: string;
  sort_order: number;
  created_by: string;
  created_at: string | Date;
};

export async function loadPartLists(userId: string, projectId: number): Promise<PartList[]> {
  await ensurePartLists();
  const sql = await getSql();
  const rows = await sql<ListRow>`
    select id, project_id, name, sort_order, created_by, created_at from part_lists
    where user_id = ${userId} and project_id = ${projectId}
    order by sort_order, id
  `;
  return rows.map((r) => ({
    id: Number(r.id),
    projectId: Number(r.project_id),
    name: r.name,
    sortOrder: Number(r.sort_order),
    createdBy: r.created_by,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}
