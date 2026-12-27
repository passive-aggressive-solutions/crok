/**
 * Accepting a job receipt. The expense screen calls this only after edit access.
 * View can list receipts. None cannot open them.
 */
import { assertModuleEdit, type ModuleCaller } from "./module-grant-core.ts";

export type RowQuery = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export type ExpenseInsert = {
  userId: string;
  projectId: number;
  documentId: number;
  vendor: string;
  amount: number;
  spentOn: string | null;
  costCode: string;
  notes: string;
  paymentSourceId: number | null;
  costCodeId?: number | null;
  materialId?: number | null;
};

export async function insertExpenseRow(me: ModuleCaller, q: RowQuery, row: ExpenseInsert): Promise<number> {
  assertModuleEdit(me, "expense", "Expense");
  if (row.costCodeId != null) {
    const made = await q<{ id: number }>(
      `insert into expense_items (user_id, project_id, document_id, vendor, amount, spent_on, cost_code, notes, job_cost_code_id, job_material_id, payment_source_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id`,
      [
        row.userId,
        row.projectId,
        row.documentId,
        row.vendor,
        row.amount,
        row.spentOn,
        row.costCode,
        row.notes,
        row.costCodeId,
        row.materialId ?? null,
        row.paymentSourceId,
      ],
    );
    return Number(made[0]?.id);
  }
  const made = await q<{ id: number }>(
    `insert into expense_items (user_id, project_id, document_id, vendor, amount, spent_on, cost_code, notes, payment_source_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
    [row.userId, row.projectId, row.documentId, row.vendor, row.amount, row.spentOn, row.costCode, row.notes, row.paymentSourceId],
  );
  return Number(made[0]?.id);
}
