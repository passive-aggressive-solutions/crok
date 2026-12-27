/**
 * Receiving rules. No database.
 * A receipt is a purchase order, a blind count, customer-supplied material, or a return.
 * On-hand is the sum of ledger rows for one item in one bin. The mark is never color alone.
 */
import { placeDestructiveLast } from "../ui/context-menu.ts";
import type { ManufacturingAccess } from "./roles.ts";

export const RECEIPT_KINDS = ["po", "blind", "customer", "return"] as const;
export type ReceiptKind = (typeof RECEIPT_KINDS)[number];

export const RECEIPT_STATUSES = ["open", "hold", "ready", "closed"] as const;
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];

export const INSPECT_STATUSES = ["pending", "pass", "hold", "returned"] as const;
export type InspectStatus = (typeof INSPECT_STATUSES)[number];

export const LEDGER_KINDS = ["putaway", "return", "adjust", "move", "import", "ship", "kit_pick"] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];

export const ADJUST_REASONS = ["adjust", "cycle"] as const;
export type AdjustReason = (typeof ADJUST_REASONS)[number];

export type MarkTone = "ok" | "warn" | "danger" | "info" | "muted" | "off";
export type Mark = { tone: MarkTone; label: string };

const RANK: Record<ManufacturingAccess, number> = { none: 0, view: 1, edit: 2, admin: 3 };

export function receivingRank(level: string): number {
  return RANK[level as ManufacturingAccess] ?? 0;
}

export function receivingAllows(level: string, need: ManufacturingAccess): boolean {
  return receivingRank(level) >= RANK[need];
}

export function isReceiptKind(value: string): value is ReceiptKind {
  return (RECEIPT_KINDS as readonly string[]).includes(value);
}

export function receiptKindLabel(kind: string): string {
  if (kind === "po") return "Purchase order";
  if (kind === "blind") return "Blind";
  if (kind === "customer") return "Customer supplied";
  if (kind === "return") return "Return";
  return "Receipt";
}

export function receiptStatusMark(status: string): Mark {
  if (status === "hold") return { tone: "warn", label: "Hold" };
  if (status === "ready") return { tone: "info", label: "Put away" };
  if (status === "closed") return { tone: "ok", label: "Closed" };
  return { tone: "muted", label: "Inspect" };
}

export function inspectMark(status: string): Mark {
  if (status === "pass") return { tone: "ok", label: "Pass" };
  if (status === "hold") return { tone: "warn", label: "Hold" };
  if (status === "returned") return { tone: "danger", label: "Returned" };
  return { tone: "muted", label: "Pending" };
}

export function ledgerKindLabel(kind: string): string {
  if (kind === "putaway") return "Put away";
  if (kind === "return") return "Return";
  if (kind === "adjust") return "Adjust";
  if (kind === "move") return "Move";
  if (kind === "import") return "Import";
  if (kind === "ship") return "Ship";
  if (kind === "kit_pick") return "Kit pick";
  return "Movement";
}

export function formatQty(n: number): string {
  const rounded = roundQty(n);
  const text = String(rounded);
  return rounded > 0 ? `+${text}` : text;
}

export function roundQty(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10000) / 10000;
}

export function cleanCode(raw: string): string {
  return String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "-")
    .replace(/[^A-Z0-9-]/g, "")
    .slice(0, 40);
}

export function cleanText(raw: string, max: number): string {
  return String(raw ?? "").trim().replace(/\s+/g, " ").slice(0, max);
}

export function formatReceiptNumber(n: number): string {
  return `RCV-${String(Math.max(1, Math.floor(n))).padStart(6, "0")}`;
}

export type LineRollup = { inspectStatus: string; putawayAt: string | null };

/** Receipt status from its lines. Hold wins over a line that still needs a bin. */
export function rollupReceipt(lines: readonly LineRollup[]): ReceiptStatus {
  if (!lines.length || lines.some((line) => line.inspectStatus === "pending")) return "open";
  if (lines.some((line) => line.inspectStatus === "hold")) return "hold";
  if (lines.some((line) => line.inspectStatus === "pass" && !line.putawayAt)) return "ready";
  return "closed";
}

export type RecvMenuItem = { id: string; label: string; separator?: boolean };

export function incomingFolderMenu(level: string): RecvMenuItem[] {
  return receivingAllows(level, "edit") ? [{ id: "new", label: "New receipt" }] : [];
}

export function receiptLeafMenu(level: string, lines: readonly LineRollup[]): RecvMenuItem[] {
  const items: RecvMenuItem[] = [];
  if (receivingAllows(level, "view")) items.push({ id: "open", label: "Open" });
  if (!receivingAllows(level, "admin")) return items;
  if (lines.some((line) => line.inspectStatus === "pending")) items.push({ id: "inspect", label: "Inspect" });
  if (lines.some((line) => line.inspectStatus === "pass" && !line.putawayAt)) items.push({ id: "put-away", label: "Put away" });
  if (lines.some((line) => line.inspectStatus === "hold" && !line.putawayAt)) items.push({ id: "vendor-return", label: "Return to vendor" });
  return placeDestructiveLast(items);
}

export function locationMenu(level: string): RecvMenuItem[] {
  return receivingAllows(level, "edit") ? [{ id: "new-bin", label: "New bin" }] : [];
}

export function binMenu(level: string): RecvMenuItem[] {
  const items: RecvMenuItem[] = [];
  if (receivingAllows(level, "edit")) {
    items.push({ id: "adjust", label: "Adjust" });
    items.push({ id: "move", label: "Move" });
  }
  if (receivingAllows(level, "admin")) items.push({ id: "cycle", label: "Cycle count" });
  return items;
}

export function ledgerMenu(level: string): RecvMenuItem[] {
  if (!receivingAllows(level, "admin")) return [];
  return placeDestructiveLast([
    { id: "import", label: "Import stock" },
    { id: "delete", label: "Delete ledger rows" },
  ]);
}

export type StockImportRow = {
  partNumber: string;
  description: string;
  qty: number;
  locationCode: string;
  binCode: string;
  unit: string;
};

/** part|description|qty|location|bin|unit — one opening balance per line. */
export function parseStockImport(text: string): { rows: StockImportRow[]; error: string | null } {
  const lines = String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  if (!lines.length) return { rows: [], error: "The import has no lines." };
  if (lines.length > 200) return { rows: [], error: "An import holds 200 lines." };
  const rows: StockImportRow[] = [];
  for (const line of lines) {
    const parts = line.split("|").map((part) => part.trim());
    if (parts.length < 5) return { rows: [], error: "Each line is part, description, quantity, location, and bin." };
    const qty = roundQty(Number(parts[2]));
    const locationCode = cleanCode(parts[3] ?? "");
    const binCode = cleanCode(parts[4] ?? "");
    const description = cleanText(parts[1] ?? "", 300);
    if (!description) return { rows: [], error: "Each line needs a description." };
    if (!(qty > 0)) return { rows: [], error: "Quantity has to be more than zero." };
    if (!locationCode || !binCode) return { rows: [], error: "Each line needs a location and a bin." };
    rows.push({
      partNumber: cleanText(parts[0] ?? "", 80),
      description,
      qty,
      locationCode,
      binCode,
      unit: cleanText(parts[5] || "ea", 20) || "ea",
    });
  }
  return { rows, error: null };
}

export type OnHandKey = { stockItemId: number; locationId: number; binId: number; qty: number };

/** Sum movements. A bin at zero drops off the list. */
export function onHandFrom(rows: readonly OnHandKey[]): OnHandKey[] {
  const map = new Map<string, OnHandKey>();
  for (const row of rows) {
    const key = `${row.stockItemId}:${row.locationId}:${row.binId}`;
    const prev = map.get(key);
    const qty = roundQty((prev?.qty ?? 0) + row.qty);
    map.set(key, { stockItemId: row.stockItemId, locationId: row.locationId, binId: row.binId, qty });
  }
  return [...map.values()].filter((row) => Math.abs(row.qty) > 0.00001);
}
