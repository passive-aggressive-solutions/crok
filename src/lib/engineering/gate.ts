/**
 * Server gate for Engineering. The built-in status is planned, so the module
 * stays closed until an owner sets company_module.status to live or beta.
 * A closed module stays closed for every caller. It answers like an unknown path:
 * 404, and the body does not say Engineering.
 */
import type { DrawingHistory } from "./store.ts";
import { assertModuleOpen, isModuleNotFound, MODULE_NOT_FOUND, type ModuleGate, type ModuleNotFound } from "../module-gate.ts";

export const ENGINEERING_MODULE_ID = "engineering";

/** Same shape as a path the desk does not have. */
export const ENGINEERING_NOT_FOUND = MODULE_NOT_FOUND;

export type EngineeringNotFound = ModuleNotFound;
export type EngineeringGate = ModuleGate;

/** Closed-module body. A drawing, revision, or hold that has its own status is not this. */
export function isEngineeringNotFound(v: unknown): v is EngineeringNotFound {
  return isModuleNotFound(v);
}

/**
 * A signed-in person can see Engineering and still cannot change a file.
 * The message stays the look-only sentence. The status is 403.
 */
export class DrawingForbidden extends Error {
  readonly status = 403 as const;
  readonly error = "forbidden" as const;
  constructor(message = "You can look at drawings. You cannot change them.") {
    super(message);
    this.name = "DrawingForbidden";
  }
}

/** Drawing history, or null when the desk answered not-found. */
export function asHistory(value: unknown): DrawingHistory | null {
  if (!value || typeof value !== "object" || isEngineeringNotFound(value) || !("revisions" in value)) return null;
  return value as DrawingHistory;
}

type Sql = { query: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]> };

export async function assertEngineeringOpen(sql: Pick<Sql, "query">): Promise<EngineeringGate> {
  return assertModuleOpen(sql, ENGINEERING_MODULE_ID);
}
