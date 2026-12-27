/**
 * Closed-module gate. A module that is not live or beta answers like an unknown path:
 * 404, and the body does not name the module. Engineering and the manufacturing
 * desks use this. The check does not look at who is calling.
 */
import { readModuleOverrides } from "./module-status.ts";
import { MODULE_REGISTRY, effectiveStatus, isOpenStatus } from "./modules.ts";

/** Same shape as a path the desk does not have. */
export const MODULE_NOT_FOUND = { status: 404 as const, error: "not_found" as const };

export type ModuleNotFound = typeof MODULE_NOT_FOUND;
export type ModuleGate = ModuleNotFound | { open: true };

/** Closed-module body. A row that has its own status is not this. */
export function isModuleNotFound(v: unknown): v is ModuleNotFound {
  return Boolean(
    v &&
      typeof v === "object" &&
      (v as { error?: unknown }).error === "not_found" &&
      (v as { status?: unknown }).status === 404,
  );
}

type Sql = { query: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]> };

export async function assertModuleOpen(sql: Pick<Sql, "query">, moduleId: string): Promise<ModuleGate> {
  const mod = MODULE_REGISTRY.find((row) => row.id === moduleId);
  if (!mod) return MODULE_NOT_FOUND;
  const status = effectiveStatus(mod, await readModuleOverrides(sql));
  if (!isOpenStatus(status)) return MODULE_NOT_FOUND;
  return { open: true };
}
