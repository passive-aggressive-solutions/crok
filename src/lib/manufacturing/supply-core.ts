/**
 * Shortage purchase rules. No database.
 * One request can cover several lines. Lines group by vendor when one is known.
 * Status is a word. Color is never the only signal.
 */

export type SupplyGroup<T> = { vendor: string; lines: T[] };

export function groupByVendor<T extends { vendor: string }>(lines: readonly T[]): SupplyGroup<T>[] {
  const map = new Map<string, T[]>();
  for (const line of lines) {
    const vendor = line.vendor.trim();
    const key = vendor.toLowerCase();
    const bag = map.get(key) ?? [];
    bag.push(line);
    map.set(key, bag);
  }
  return [...map.values()].map((rows) => ({ vendor: rows[0]?.vendor.trim() ?? "", lines: rows }));
}

export function poStatusText(status: string | null | undefined): string {
  switch ((status ?? "").trim()) {
    case "requested":
      return "PR requested";
    case "approved":
      return "PR approved";
    case "quoting":
      return "Quoting";
    case "ordered":
      return "PO ordered";
    case "partial":
      return "PO partial";
    case "received":
      return "PO received";
    case "closed":
      return "PO closed";
    case "rejected":
      return "PR rejected";
    default:
      return "No request";
  }
}

export function supplyStatusText(status: string, orderRef: string, readyToPick: boolean): string {
  const base = poStatusText(status);
  const ref = orderRef.trim();
  const withRef = ref && base.startsWith("PO") ? `${base} ${ref}` : base;
  return readyToPick ? `${withRef} · Ready to pick` : withRef;
}

export function showPurchaseRequest(purchasingOpen: boolean, level: string): boolean {
  return purchasingOpen && (level === "edit" || level === "admin");
}

export function shortageVisible(line: { qty: number; pickedQty: number; shortQty: number; supplyRequestId: number | null }): boolean {
  if (line.shortQty > 0) return true;
  return line.supplyRequestId != null && line.pickedQty + 0.0005 < line.qty;
}

export function readyToBuild(lines: readonly { qty: number; pickedQty: number; shortQty: number }[]): boolean {
  return lines.length > 0 && lines.every((line) => line.shortQty <= 0 && line.pickedQty + 0.0005 >= line.qty);
}

export type ShortageCsvRow = {
  workOrder: string;
  job: string;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  shortQty: number;
  status: string;
};

function csvCell(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

export function shortageCsv(rows: readonly ShortageCsvRow[]): string {
  const header = "Work order,Job,Part,Description,Qty,Unit,Short,Status";
  const body = rows.map((row) =>
    [row.workOrder, row.job, row.partNumber, row.description, String(row.qty), row.unit, String(row.shortQty), row.status]
      .map(csvCell)
      .join(","),
  );
  return [header, ...body].join("\n");
}

export function coveredOnHand(qty: number, sources: readonly number[]): number {
  const best = Math.max(0, ...sources.map((value) => Number(value) || 0), 0);
  const need = Math.max(0, Number(qty) || 0);
  return Math.round(Math.min(need, best) * 1000) / 1000;
}
