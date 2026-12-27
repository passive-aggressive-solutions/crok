/**
 * One transaction writes sort positions for a single estimate version.
 * The project row is locked first. A list that no longer matches what the
 * caller saw is refused, and nothing is written.
 */
import { planLineReorder, planSectionReorder, sectionLockTargets, shellsFollowSectionOrder } from "./estimate-reorder.ts";

type Q = {
  query: <T>(text: string, params?: unknown[]) => Promise<T[]>;
};

async function lockProject(q: Q, projectId: number): Promise<void> {
  await q.query(`select id from projects where id = $1 for update`, [projectId]);
}

export async function applySectionReorder(
  q: Q,
  input: { projectId: number; userId: string; expectedIds: readonly number[]; ids: readonly number[] },
): Promise<{ updated: number; shells: number }> {
  const version = sectionLockTargets(input.projectId);
  await lockProject(q, version.projectId);
  const rows = await q.query<{ id: number; locked: boolean | null }>(
    `select id, locked
       from estimate_sections
      where project_id = $1 and user_id = $2
      order by sort_order, id`,
    [version.projectId, input.userId],
  );
  const sections = rows.map((row) => ({ id: Number(row.id), locked: row.locked === true }));
  const plan = planSectionReorder(sections, input.expectedIds, input.ids);
  if (!plan.ok) throw new Error(plan.error);
  for (const update of plan.updates) {
    await q.query(
      `update estimate_sections set sort_order = $1 where id = $2 and project_id = $3 and user_id = $4`,
      [update.sortOrder, update.id, version.projectId, input.userId],
    );
  }
  const shells = plan.updates.length ? await followShells(q, version.projectId, input.userId) : 0;
  return { updated: plan.updates.length, shells };
}

async function followShells(q: Q, projectId: number, userId: string): Promise<number> {
  const shells = await q.query<{ id: number; section_id: number | null; sort_order: number }>(
    `select id, section_id, sort_order
       from estimate_builder_shells
      where project_id = $1 and user_id = $2`,
    [projectId, userId],
  );
  const sections = await q.query<{ id: number; sort_order: number }>(
    `select id, sort_order from estimate_sections where project_id = $1 and user_id = $2 order by sort_order, id`,
    [projectId, userId],
  );
  const follow = shellsFollowSectionOrder(
    sections.map((row) => ({ id: Number(row.id), sortOrder: Number(row.sort_order) || 0 })),
    shells.map((row) => ({
      id: Number(row.id),
      sectionId: row.section_id == null ? null : Number(row.section_id),
      sortOrder: Number(row.sort_order) || 0,
    })),
  );
  for (const update of follow) {
    await q.query(
      `update estimate_builder_shells set sort_order = $1, updated_at = now()
        where id = $2 and project_id = $3 and user_id = $4`,
      [update.sortOrder, update.id, projectId, userId],
    );
  }
  return follow.length;
}

export async function applyLineReorder(
  q: Q,
  input: {
    projectId: number;
    userId: string;
    sectionId: number;
    expectedIds: readonly number[];
    ids: readonly number[];
  },
): Promise<{ updated: number }> {
  const version = sectionLockTargets(input.projectId);
  await lockProject(q, version.projectId);
  const section = await q.query<{ id: number; locked: boolean | null }>(
    `select id, locked
       from estimate_sections
      where id = $1 and project_id = $2 and user_id = $3`,
    [input.sectionId, version.projectId, input.userId],
  );
  if (!section[0]) throw new Error("Section not found");
  if (section[0].locked === true) throw new Error("That section is locked.");
  const lines = await q.query<{ id: number }>(
    `select id
       from line_items
      where project_id = $1 and user_id = $2 and estimate_section_id = $3
      order by sort_order, id`,
    [version.projectId, input.userId, input.sectionId],
  );
  const plan = planLineReorder(
    lines.map((row) => Number(row.id)),
    input.expectedIds,
    input.ids,
  );
  if (!plan.ok) throw new Error(plan.error);
  for (const update of plan.updates) {
    await q.query(
      `update line_items set sort_order = $1
        where id = $2 and project_id = $3 and user_id = $4 and estimate_section_id = $5`,
      [update.sortOrder, update.id, version.projectId, input.userId, input.sectionId],
    );
  }
  return { updated: plan.updates.length };
}

/** Sets the lock on every section of this estimate version and no other. */
export async function applySectionLocks(
  q: Q,
  input: { projectId: number; userId: string; locked: boolean },
): Promise<{ projectId: number; updated: number }> {
  const version = sectionLockTargets(input.projectId);
  await lockProject(q, version.projectId);
  const rows = await q.query<{ id: number }>(
    `update estimate_sections set locked = $2
      where project_id = $1 and user_id = $3
      returning id`,
    [version.projectId, input.locked, input.userId],
  );
  return { projectId: version.projectId, updated: rows.length };
}
