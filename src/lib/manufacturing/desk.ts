/**
 * Empty manufacturing desks. Folders are placeholders. Nothing is stored.
 * A closed module, or a person at none, is a 404.
 */
import { assertModuleOpen, isModuleNotFound, MODULE_NOT_FOUND, type ModuleNotFound } from "../module-gate.ts";
import { manufacturingActionAllowed, type ManufacturingDeskId, type ManufacturingMenuId } from "./menu.ts";
import { canViewArea, manufacturingAreaLevel, type ManufacturingActor, type ManufacturingAccess } from "./roles.ts";

export type DeskFolder = {
  id: string;
  name: string;
  tab: "floor" | "quality" | "desk";
};

export function deskFolders(moduleId: ManufacturingDeskId): DeskFolder[] {
  if (moduleId === "manufacture") {
    return [
      { id: "ul", name: "UL", tab: "floor" },
      { id: "general", name: "General", tab: "floor" },
      { id: "ncr", name: "NCR", tab: "quality" },
    ];
  }
  if (moduleId === "receiving") return [{ id: "incoming", name: "Incoming", tab: "desk" }];
  return [{ id: "outgoing", name: "Outgoing", tab: "desk" }];
}

export type ManufacturingDeskView = {
  moduleId: ManufacturingDeskId;
  level: Exclude<ManufacturingAccess, "none">;
  folders: DeskFolder[];
};

type Sql = { query: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]> };

export async function readManufacturingDesk(
  sql: Pick<Sql, "query">,
  actor: ManufacturingActor,
  moduleId: ManufacturingDeskId,
): Promise<ManufacturingDeskView | ModuleNotFound> {
  const gate = await assertModuleOpen(sql, moduleId);
  if (isModuleNotFound(gate)) return MODULE_NOT_FOUND;
  const level = manufacturingAreaLevel(actor, moduleId);
  if (!canViewArea(actor, moduleId) || level === "none") return MODULE_NOT_FOUND;
  return { moduleId, level, folders: deskFolders(moduleId) };
}

/** The server refuses an action the menu would have hidden. */
export async function runManufacturingMenu(
  sql: Pick<Sql, "query">,
  actor: ManufacturingActor,
  moduleId: ManufacturingDeskId,
  action: ManufacturingMenuId,
): Promise<{ ok: true; action: ManufacturingMenuId } | ModuleNotFound> {
  const gate = await assertModuleOpen(sql, moduleId);
  if (isModuleNotFound(gate)) return MODULE_NOT_FOUND;
  const level = manufacturingAreaLevel(actor, moduleId);
  if (!manufacturingActionAllowed(moduleId, level, action)) return MODULE_NOT_FOUND;
  return { ok: true, action };
}
