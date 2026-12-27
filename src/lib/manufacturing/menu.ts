import type { ManufacturingAccess } from "./roles.ts";

export type ManufacturingMenuId = "open" | "new" | "release" | "inspect" | "put-away" | "ship" | "void";

export type ManufacturingMenuItem = { id: ManufacturingMenuId; label: string };

export type ManufacturingDeskId = "manufacture" | "receiving" | "shipping";

const RANK: Record<ManufacturingAccess, number> = { none: 0, view: 1, edit: 2, admin: 3 };

/** The level an action needs. A lower level does not see the item. */
export const MANUFACTURING_ACTION_LEVEL: Record<ManufacturingMenuId, ManufacturingAccess> = {
  open: "view",
  new: "edit",
  release: "admin",
  inspect: "admin",
  "put-away": "admin",
  ship: "admin",
  void: "admin",
};

/**
 * Right-click items for one desk. Items the level cannot use are left out.
 * The menu does not show them grey.
 */
export function manufacturingMenuItems(moduleId: ManufacturingDeskId, level: ManufacturingAccess): ManufacturingMenuItem[] {
  const items: ManufacturingMenuItem[] = [];
  const allow = (id: ManufacturingMenuId, label: string) => {
    if (RANK[level] >= RANK[MANUFACTURING_ACTION_LEVEL[id]]) items.push({ id, label });
  };
  allow("open", "Open");
  if (moduleId === "manufacture") {
    allow("new", "New work order");
    allow("release", "Release");
  } else if (moduleId === "receiving") {
    allow("new", "New receipt");
    allow("inspect", "Inspect");
    allow("put-away", "Put away");
  } else {
    allow("new", "New shipment");
    allow("ship", "Ship");
    allow("void", "Void label");
  }
  return items;
}

export function manufacturingActionAllowed(
  moduleId: ManufacturingDeskId,
  level: ManufacturingAccess,
  action: string,
): action is ManufacturingMenuId {
  return manufacturingMenuItems(moduleId, level).some((item) => item.id === action);
}
