/** Pure: is the Account module on for this company? Hidden = off. No I/O. */
import { MODULE_REGISTRY, effectiveStatus, type ModuleStatusOverrides } from "./modules.ts";

export const ACCOUNTING_MODULE_ID = "account";

export function accountingEnabled(overrides: ModuleStatusOverrides | null | undefined): boolean {
  const m = MODULE_REGISTRY.find((x) => x.id === ACCOUNTING_MODULE_ID);
  if (!m) return false;
  return effectiveStatus(m, overrides) !== "hidden";
}
