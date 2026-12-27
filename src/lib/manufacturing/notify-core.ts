/**
 * Manufacturing notice rules. No database.
 * Bell is always on for a subscribed event. Browser notices are opt-in.
 * Email is only an approval, a hold, or a late item.
 */
import { isManufacturingManagerRole } from "./roles.ts";

export const MFG_EVENT_KINDS = [
  "wo_created",
  "wo_released",
  "wo_held",
  "wo_completed",
  "release_approval_needed",
  "kit_short",
  "kit_picked",
  "handoff_sent",
  "handoff_accepted",
  "routing_step_started",
  "routing_step_done",
  "qc_check_failed",
  "ncr_opened",
  "ncr_close_needed",
  "ncr_closed",
  "ul_label_issued",
  "ul_label_voided",
  "item_late",
  "received",
  "inspection_hold",
  "putaway_done",
  "stock_adjusted",
  "pr.created_from_shortage",
  "po.placed",
  "po.late",
  "stock.ready_for_wo",
  "shipment.shipped",
  "shipment.delivered",
] as const;

export const MFG_SUPPLY_KINDS = ["pr.created_from_shortage", "po.placed", "po.late", "stock.ready_for_wo"] as const;

export const MFG_SHIP_KINDS = ["shipment.shipped", "shipment.delivered"] as const;

export type MfgEventKind = (typeof MFG_EVENT_KINDS)[number];

export const MFG_EVENT_LABELS: Record<MfgEventKind, string> = {
  wo_created: "Work order created",
  wo_released: "Work order released",
  wo_held: "Work order on hold",
  wo_completed: "Work order complete",
  release_approval_needed: "Release approval",
  kit_short: "Kit short",
  kit_picked: "Kit picked",
  handoff_sent: "Handoff sent",
  handoff_accepted: "Handoff accepted",
  routing_step_started: "Step started",
  routing_step_done: "Step done",
  qc_check_failed: "Check failed",
  ncr_opened: "Nonconformance opened",
  ncr_close_needed: "Close-out approval",
  ncr_closed: "Nonconformance closed",
  ul_label_issued: "Label issued",
  ul_label_voided: "Label voided",
  item_late: "Item late",
  received: "Received",
  inspection_hold: "Inspection hold",
  putaway_done: "Put away",
  stock_adjusted: "Stock adjusted",
  "pr.created_from_shortage": "Purchase request",
  "po.placed": "Purchase order",
  "po.late": "PO late",
  "stock.ready_for_wo": "Ready to pick",
  "shipment.shipped": "Shipment shipped",
  "shipment.delivered": "Shipment delivered",
};

/** Approvals, holds, and late items. Everything else stays off email. */
export const MFG_EMAIL_KINDS = ["release_approval_needed", "ncr_close_needed", "wo_held", "item_late", "inspection_hold", "po.late"] as const;

export type MfgEmailKind = (typeof MFG_EMAIL_KINDS)[number];

const EMAIL_SET = new Set<string>(MFG_EMAIL_KINDS);

export function isMfgEventKind(value: string): value is MfgEventKind {
  return (MFG_EVENT_KINDS as readonly string[]).includes(value);
}

export function isSupplyKind(value: string): boolean {
  return (MFG_SUPPLY_KINDS as readonly string[]).includes(value);
}

export function isShipKind(value: string): boolean {
  return (MFG_SHIP_KINDS as readonly string[]).includes(value);
}

/** Purchasing, and a role whose label says purchasing. */
export function isSupplyRole(roleOrLabel: string): boolean {
  return /purchas/i.test(String(roleOrLabel ?? ""));
}

/** Shipping, and a role whose label says shipping. */
export function isShippingRole(roleOrLabel: string): boolean {
  return /shipping/i.test(String(roleOrLabel ?? ""));
}

export function deliversEmail(kind: string): boolean {
  return EMAIL_SET.has(kind);
}

const LEAD = new Set(["owner", "admin", "developer", "manufacturing_manager"]);

export function isNoticeLead(roleOrLabel: string): boolean {
  const key = String(roleOrLabel ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  return LEAD.has(key) || isManufacturingManagerRole(roleOrLabel);
}

const ATTENTION: readonly MfgEventKind[] = [
  "release_approval_needed",
  "ncr_close_needed",
  "wo_held",
  "item_late",
  "qc_check_failed",
  "ncr_opened",
  "inspection_hold",
];

/** Manufacturing Manager, owner, admin, and developer start with every event. Purchasing starts with the supply events. Shipping starts with shipment events. */
export function defaultKinds(roleOrLabel: string): readonly MfgEventKind[] {
  if (isNoticeLead(roleOrLabel)) return MFG_EVENT_KINDS;
  if (isSupplyRole(roleOrLabel)) return MFG_SUPPLY_KINDS;
  if (isShippingRole(roleOrLabel)) return MFG_SHIP_KINDS;
  return ATTENTION;
}

export function defaultEmail(roleOrLabel: string, kind: string): boolean {
  return isNoticeLead(roleOrLabel) && deliversEmail(kind);
}

export function wantsEvent(input: {
  role: string;
  roleLabel?: string;
  kind: string;
  customized: boolean;
  savedKinds: readonly string[];
}): boolean {
  if (!isMfgEventKind(input.kind)) return false;
  if (input.customized) return input.savedKinds.includes(input.kind);
  if (isNoticeLead(input.role) || isNoticeLead(input.roleLabel ?? "")) return true;
  if (isSupplyRole(input.role) || isSupplyRole(input.roleLabel ?? "")) return isSupplyKind(input.kind);
  if (isShippingRole(input.role) || isShippingRole(input.roleLabel ?? "")) return isShipKind(input.kind);
  return (ATTENTION as readonly string[]).includes(input.kind);
}

export function emailWanted(input: {
  role: string;
  roleLabel?: string;
  kind: string;
  customized: boolean;
  savedEmail: boolean;
}): boolean {
  if (!deliversEmail(input.kind)) return false;
  if (input.customized) return input.savedEmail;
  const lead = isNoticeLead(input.role) || isNoticeLead(input.roleLabel ?? "");
  return defaultEmail(lead ? "manufacturing_manager" : input.role, input.kind);
}

/** Text and a mark. Status is never color alone. */
export function eventMark(kind: string): { label: string; mark: string } {
  if (kind === "wo_held" || kind === "item_late" || kind === "inspection_hold" || kind === "po.late") {
    return { label: kind === "item_late" || kind === "po.late" ? "Late" : "Hold", mark: "!" };
  }
  if (kind === "stock.ready_for_wo") return { label: "Ready", mark: "•" };
  if (kind === "shipment.shipped") return { label: "Shipped", mark: "•" };
  if (kind === "shipment.delivered") return { label: "Delivered", mark: "✓" };
  if (kind === "release_approval_needed" || kind === "ncr_close_needed") return { label: "Approval", mark: "…" };
  if (kind === "qc_check_failed") return { label: "Fail", mark: "×" };
  if (
    kind === "wo_completed" ||
    kind === "ncr_closed" ||
    kind === "routing_step_done" ||
    kind === "handoff_accepted" ||
    kind === "putaway_done"
  ) {
    return { label: "Done", mark: "✓" };
  }
  if (kind === "stock_adjusted") return { label: "Adjust", mark: "±" };
  if (kind === "ul_label_voided") return { label: "Void", mark: "×" };
  return { label: "Open", mark: "•" };
}

export function eventGroup(kind: string): { id: string; name: string } {
  if (kind.startsWith("kit_")) return { id: "kit", name: "Kit" };
  if (kind.startsWith("handoff_")) return { id: "handoff", name: "Handoffs" };
  if (kind.startsWith("routing_")) return { id: "routing", name: "Routing" };
  if (kind.startsWith("qc_") || kind.startsWith("ncr_")) return { id: "quality", name: "Quality" };
  if (kind.startsWith("ul_")) return { id: "labels", name: "Labels" };
  if (kind === "received" || kind === "inspection_hold" || kind === "putaway_done" || kind === "stock_adjusted") {
    return { id: "receiving", name: "Receiving" };
  }
  if (isSupplyKind(kind)) return { id: "supply", name: "Supply" };
  if (isShipKind(kind)) return { id: "shipping", name: "Shipping" };
  return { id: "orders", name: "Work orders" };
}

/** Next action for stock that can be picked onto the work order. */
export function pickHref(workOrderId: number): string {
  return `/manufacture?wo=${workOrderId}&tab=pick`;
}

export function deliveryWord(status: string): string {
  if (status === "delivered") return "Sent";
  if (status === "dead") return "Stopped";
  return "Waiting";
}

export const MFG_MAX_ATTEMPTS = 6;

/** 1, 2, 4, 8, 16, then 60 minutes. */
export function nextAttemptAt(attempts: number, now: Date): Date {
  const step = Math.max(1, Math.floor(attempts));
  const minutes = Math.min(60, 2 ** (step - 1));
  return new Date(now.getTime() + minutes * 60_000);
}

/** Shop calendar day for late items. America/New_York, same zone as job numbers. */
export function shopDay(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function approvalHref(kind: "work_order" | "ncr" | "stock_adjust", id: number): string {
  return `/approvals?tab=shop&kind=${kind}&id=${id}`;
}
