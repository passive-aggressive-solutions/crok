/**
 * Manufacturing Manager recognition.
 * A shop may already have a custom role with this label. CROK matches that row
 * and does not insert a second one. Missing levels are filled. A saved level stays.
 */

const LEVELS = ["none", "view", "edit", "admin"] as const;
export type ManufacturingAccess = (typeof LEVELS)[number];

export const MANUFACTURING_MANAGER_SLUG = "manufacturing_manager";
export const MANUFACTURING_MANAGER_LABEL = "Manufacturing Manager";

/** Manufacture, Receiving, and Shipping admin. Purchasing (module id material) is edit. */
export const MANUFACTURING_MANAGER_LEVELS = {
  manufacture: "admin",
  receiving: "admin",
  shipping: "admin",
  material: "edit",
} as const;

export type ManufacturingArea = keyof typeof MANUFACTURING_MANAGER_LEVELS;

export const MANUFACTURING_AREAS = Object.keys(MANUFACTURING_MANAGER_LEVELS) as ManufacturingArea[];

function roleKey(slugOrLabel: string): string {
  return String(slugOrLabel ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/** "Manufacturing Manager", "manufacturing-manager", and the manufacturing_manager slug. */
export function isManufacturingManagerRole(slugOrLabel: string): boolean {
  return roleKey(slugOrLabel) === MANUFACTURING_MANAGER_SLUG;
}

function asObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return { ...(raw as Record<string, unknown>) };
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

function isLevel(value: unknown): value is ManufacturingAccess {
  return typeof value === "string" && (LEVELS as readonly string[]).includes(value);
}

/**
 * Fill Manufacture, Receiving, and Shipping admin, and Purchasing edit,
 * only where the row has no saved level. None, view, edit, and admin stay.
 */
export function withManufacturingManagerDefaults(raw: unknown): { defaults: Record<string, unknown>; changed: boolean } {
  const defaults = asObject(raw);
  let changed = false;
  for (const area of MANUFACTURING_AREAS) {
    if (isLevel(defaults[area])) continue;
    defaults[area] = MANUFACTURING_MANAGER_LEVELS[area];
    changed = true;
  }
  return { defaults, changed };
}

export function manufacturingLevel(raw: unknown, area: ManufacturingArea): ManufacturingAccess | null {
  const value = asObject(raw)[area];
  return isLevel(value) ? value : null;
}

export type ManufacturingActor = {
  userId: string;
  role: string;
  isOwner: boolean;
  isDeveloper?: boolean;
  access?: Record<string, string | undefined> | null;
};

/**
 * Owner and developer are admin.
 * A saved level wins, including on Manufacturing Manager.
 * Manufacturing Manager with no level stored uses the mapped level.
 * Everyone else with no level is none.
 */
export function manufacturingAreaLevel(actor: ManufacturingActor, area: ManufacturingArea): ManufacturingAccess {
  if (actor.isOwner || actor.isDeveloper) return "admin";
  const key = roleKey(actor.role);
  if (key === "owner" || key === "developer") return "admin";
  const raw = actor.access?.[area];
  if (isLevel(raw)) return raw;
  if (isManufacturingManagerRole(actor.role)) return MANUFACTURING_MANAGER_LEVELS[area];
  return "none";
}

export function canViewArea(actor: ManufacturingActor, area: ManufacturingArea): boolean {
  return manufacturingAreaLevel(actor, area) !== "none";
}
