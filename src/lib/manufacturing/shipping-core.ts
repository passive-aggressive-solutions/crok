/**
 * Shipping rules. No database.
 * A shipment moves draft, packed, shipped, delivered. Cancel is only before it ships.
 * The status word is the status. A mark is never the only signal.
 */
import { placeDestructiveLast } from "../ui/context-menu.ts";
import type { ManufacturingAccess } from "./roles.ts";
import { roundQty } from "./receiving-core.ts";

export const SHIPMENT_SOURCES = ["wo", "job", "adhoc"] as const;
export type ShipmentSource = (typeof SHIPMENT_SOURCES)[number];

export const SHIPMENT_STATUSES = ["draft", "packed", "shipped", "delivered", "cancelled"] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export const SHIP_TO_KINDS = ["job_site", "customer", "free"] as const;
export type ShipToKind = (typeof SHIP_TO_KINDS)[number];

export const SHIPMENT_ACTIONS = ["pack", "ship", "deliver", "cancel"] as const;
export type ShipmentAction = (typeof SHIPMENT_ACTIONS)[number];

export const POD_FILE_BYTES = 8 * 1024 * 1024;
export const POD_FILE_MAX = 8;
export const POD_FILE_TOTAL = 16 * 1024 * 1024;
export const POD_B64_MAX = Math.ceil(POD_FILE_BYTES / 3) * 4;

const RANK: Record<ManufacturingAccess, number> = { none: 0, view: 1, edit: 2, admin: 3 };

export function shippingRank(level: string): number {
  return RANK[level as ManufacturingAccess] ?? 0;
}

export function shippingAllows(level: string, need: ManufacturingAccess): boolean {
  return shippingRank(level) >= RANK[need];
}

export function isShipmentSource(value: string): value is ShipmentSource {
  return (SHIPMENT_SOURCES as readonly string[]).includes(value);
}

export function isShipToKind(value: string): value is ShipToKind {
  return (SHIP_TO_KINDS as readonly string[]).includes(value);
}

export function shipmentStatusLabel(status: string): string {
  if (status === "packed") return "Packed";
  if (status === "shipped") return "Shipped";
  if (status === "delivered") return "Delivered";
  if (status === "cancelled") return "Cancelled";
  return "Draft";
}

export function shipmentStatusMark(status: string): { tone: "ok" | "warn" | "danger" | "info" | "muted"; label: string } {
  const label = shipmentStatusLabel(status);
  if (status === "delivered") return { tone: "ok", label };
  if (status === "cancelled") return { tone: "danger", label };
  if (status === "shipped" || status === "packed") return { tone: "info", label };
  return { tone: "muted", label };
}

export function shipToKindLabel(kind: string): string {
  if (kind === "job_site") return "Job site";
  if (kind === "customer") return "Customer";
  return "Free text";
}

export function sourceLabel(source: string): string {
  if (source === "wo") return "Work order";
  if (source === "job") return "Job";
  return "Ad hoc";
}

export function formatShipmentNumber(n: number): string {
  return `SHP-${String(Math.max(1, Math.floor(n))).padStart(6, "0")}`;
}

/** Draft packs, packed ships, shipped is delivered. Cancel stops a draft or a packed shipment. */
export function nextShipmentStatus(status: string, action: ShipmentAction): ShipmentStatus | null {
  if (action === "pack" && status === "draft") return "packed";
  if (action === "ship" && status === "packed") return "shipped";
  if (action === "deliver" && status === "shipped") return "delivered";
  if (action === "cancel" && (status === "draft" || status === "packed")) return "cancelled";
  return null;
}

export function shipmentActionLevel(action: ShipmentAction | "new" | "open" | "delete" | "import" | "override"): ManufacturingAccess {
  if (action === "open") return "view";
  if (action === "new" || action === "pack" || action === "delete") return "edit";
  return "admin";
}

export type ShipMenuItem = { id: string; label: string; separator?: boolean };

export function shipmentFolderMenu(level: string): ShipMenuItem[] {
  return shippingAllows(level, "edit") ? [{ id: "new", label: "New shipment" }] : [];
}

/** Items the level cannot use are left out. */
export function shipmentLeafMenu(level: string, status: string): ShipMenuItem[] {
  const items: ShipMenuItem[] = [];
  if (shippingAllows(level, "view")) {
    items.push({ id: "open", label: "Open" });
    items.push({ id: "print-pack", label: "Print packing list" });
    items.push({ id: "print-bol", label: "Print bill of lading" });
  }
  if (shippingAllows(level, "edit") && status === "draft") items.push({ id: "pack", label: "Pack" });
  if (shippingAllows(level, "admin") && status === "packed") items.push({ id: "ship", label: "Ship" });
  if (shippingAllows(level, "admin") && status === "shipped") items.push({ id: "deliver", label: "Mark delivered" });
  if (shippingAllows(level, "admin") && (status === "draft" || status === "packed")) {
    items.push({ id: "void", label: "Void label" });
  }
  if (shippingAllows(level, "edit") && (status === "draft" || status === "cancelled")) {
    items.push({ id: "delete", label: "Delete" });
  }
  return placeDestructiveLast(items);
}

/** Null when the pull is allowed. Override is the admin exception. */
export function stockOutBlock(onHand: number, qty: number, override: boolean): string | null {
  const take = roundQty(qty);
  if (!(take > 0)) return "Enter a quantity.";
  if (roundQty(onHand - take) < 0 && !override) return "That bin does not have enough on hand.";
  return null;
}

export function cleanShipText(raw: string, max: number): string {
  return String(raw ?? "").trim().replace(/\s+/g, " ").slice(0, max);
}

export type ImportLine = { description: string; qty: number; unit: string };

/** CSV of description, quantity, unit. A header row is skipped. */
export function parseShipmentImport(text: string): ImportLine[] {
  const lines = String(text ?? "").replace(/^\uFEFF/, "").split(/\r?\n/);
  const out: ImportLine[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const cells = line.split(",").map((cell) => cell.trim());
    if (/^description$/i.test(cells[0] ?? "")) continue;
    const description = cleanShipText(cells[0] ?? "", 300);
    const qty = roundQty(Number(cells[1]));
    const unit = cleanShipText(cells[2] || "ea", 20) || "ea";
    if (!description || !(qty > 0)) continue;
    out.push({ description, qty, unit });
  }
  return out.slice(0, 40);
}

const POD_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
};

export function preparePodFile(
  filename: string,
  bytes: Uint8Array,
  room: { count: number; bytes: number },
): { filename: string; contentType: string } {
  const base = String(filename ?? "").replace(/\\/g, "/").split("/").pop() ?? "";
  const clean = base.replace(/[^\w.\- ()]+/g, "").trim().slice(0, 180);
  const ext = clean.includes(".") ? clean.slice(clean.lastIndexOf(".") + 1).toLowerCase() : "";
  const contentType = POD_TYPES[ext];
  if (!clean || !contentType) throw new Error("Use a photo or a PDF.");
  if (bytes.byteLength <= 0) throw new Error("That file is empty.");
  if (bytes.byteLength > POD_FILE_BYTES) throw new Error("That file is over 8 MB.");
  if (room.count >= POD_FILE_MAX) throw new Error(`A shipment can have ${POD_FILE_MAX} proof files.`);
  if (room.bytes + bytes.byteLength > POD_FILE_TOTAL) throw new Error("Proof files stay under 16 MB together.");
  return { filename: clean, contentType };
}

export const STOCK_OFF_NOTE = "Receiving is off, so these lines are descriptions and are not posted to the stock ledger.";
export const MANUFACTURE_OFF_NOTE = "Manufacture is off. Ship from a job or enter the shipment directly.";
