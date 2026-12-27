/**
 * What happens to the books when something is approved, rejected or reopened. This is the only
 * place Approvals touches Accounting, and only when the Account module is switched on.
 * With Account hidden (CROKPIT > Company Modules), approvals still work; nothing is posted.
 */
import { getSql } from "@/lib/db";
import { readModuleOverrides } from "@/lib/module-status";
import { accountingEnabled } from "@/lib/approval-effects-core";

export async function accountingOn(): Promise<boolean> {
  const sql = await getSql();
  return accountingEnabled(await readModuleOverrides(sql));
}

export type LedgerSource = { type: "receipt" | "labor"; id: string };

/** Accounting's own effect of approving a receipt: post it. No-op when Accounting is off. */
export async function onReceiptApproved(userId: string, item: { expenseId?: number; accountItemId?: number }): Promise<void> {
  if (!(await accountingOn())) return;
  const { postReceiptToLedger } = await import("@/lib/accounting");
  await postReceiptToLedger(userId, item);
}

/** Accounting's own effect of rejecting/reopening: reverse what was posted. 0 when Accounting is off. */
export async function onApprovalUndone(userId: string, sources: LedgerSource[], why: string): Promise<number> {
  if (!sources.length || !(await accountingOn())) return 0;
  const { reverseLedger } = await import("@/lib/accounting");
  return reverseLedger(userId, sources, why);
}
