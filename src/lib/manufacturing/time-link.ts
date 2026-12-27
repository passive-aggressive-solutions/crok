/**
 * Optional link from a time row to a work-order step.
 * The write sets work_order_id and routing_step_id only.
 * Hours, pay, charge, and the weekend rule stay on the time row as saved.
 */
import type { Query } from "../approvals-settings.ts";
import { assertModuleOpen, isModuleNotFound } from "../module-gate.ts";
import { manufacturingAreaLevel, type ManufacturingActor } from "./roles.ts";

export async function assertRoutingBooking(
  sql: { query: Query },
  actor: ManufacturingActor,
  input: { shopId: string; fieldJobId: number | null; workOrderId: number; routingStepId: number },
): Promise<void> {
  if (manufacturingAreaLevel(actor, "manufacture") === "none") throw new Error("Not found");
  const gate = await assertModuleOpen(sql, "manufacture");
  if (isModuleNotFound(gate)) throw new Error("Not found");
  if (input.fieldJobId == null) throw new Error("A work order step is for a job.");
  const rows = await sql.query<{ id: number }>(
    `select s.id
       from work_order_routing_steps s
       join work_orders w on w.id = s.work_order_id and w.shop_id = s.shop_id
      where s.shop_id = $1 and s.id = $2 and s.work_order_id = $3 and w.field_job_id = $4`,
    [input.shopId, input.routingStepId, input.workOrderId, input.fieldJobId],
  );
  if (!rows[0]) throw new Error("That step is not on this job.");
}

/** Sets or clears the two link columns. Does not read or write hours or pay. */
export async function writeRoutingColumns(
  sql: { query: Query },
  segmentId: number,
  userId: string,
  workOrderId: number | null,
  routingStepId: number | null,
): Promise<void> {
  await sql.query(
    `update time_segments set work_order_id = $2, routing_step_id = $3 where id = $1 and user_id = $4`,
    [segmentId, workOrderId, routingStepId, userId],
  );
}
