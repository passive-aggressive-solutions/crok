/**
 * UL program rules. No database.
 * The worksheet result is the lowest rating the shop entered.
 * CROK keeps the record. It does not certify the panel.
 */
import { placeDestructiveLast } from "../ui/context-menu.ts";
import { isManufacturingManagerRole } from "./roles.ts";

export const UL_508A = { code: "508A", name: "UL 508A" } as const;

export const UL_LABEL_LIMIT = 200;

export const UL_DEFAULT_CHECKS = [
  { code: "components", label: "BOM components approved", kind: "components", sort: 1 },
  { code: "sccr", label: "SCCR worksheet", kind: "sccr", sort: 2 },
  { code: "release", label: "Release sign-off", kind: "sign", sort: 3 },
] as const;

export type UlCheckKind = "components" | "sccr" | "sign";

export type UlTone = "ok" | "warn" | "danger" | "info" | "muted" | "off";

export type SccrInput = {
  availableKa: number | null;
  mainKa: number | null;
  branchKa: number | null;
  letThroughKa: number | null;
};

export type UlReleaseInput = {
  woType: string;
  programCode: string | null;
  programActive: boolean;
  lines: { partNumber: string; description: string }[];
  approvals: { partNumber: string; status: string }[];
  checks: { code: string; label: string; kind: string }[];
  sccrKa: number | null;
  signoffs: { code: string; authorized: boolean }[];
  /** Set when the QC tables exist. Required lines count as a sign-off. */
  qc?: { label: string; result: string; required: boolean; requireUlInspector: boolean; inspectorAuthorized: boolean }[];
  qcMissing?: boolean;
};

const KA = /^\d{1,7}(\.\d{1,3})?$/;

function finitePositive(value: number | null): number | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

/** Lowest of the ratings that were entered. Missing required ratings leave the result empty. */
export function sccrResultKa(input: SccrInput): number | null {
  const available = finitePositive(input.availableKa);
  const main = finitePositive(input.mainKa);
  const branch = finitePositive(input.branchKa);
  if (available == null || main == null || branch == null) return null;
  const values = [available, main, branch];
  const letThrough = finitePositive(input.letThroughKa);
  if (input.letThroughKa != null && letThrough == null) return null;
  if (letThrough != null) values.push(letThrough);
  const min = Math.min(...values);
  return Math.round(min * 1000) / 1000;
}

export function sccrMethodNote(): string {
  return "The result is the lowest of the available fault current, the main device interrupting rating, the lowest power-circuit component rating, and the let-through when one is entered.";
}

export function formatKa(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "";
  return String(Math.round(value * 1000) / 1000);
}

export function parseKa(raw: string): number | null {
  const text = raw.trim();
  if (!text) return null;
  if (!KA.test(text)) return null;
  const n = Number(text);
  return n > 0 ? n : null;
}

/**
 * Every reason a UL work order is not ready to release or to leave as shipped-ready.
 * A General order has none. Component approval and the SCCR result always apply.
 * Each sign check on the program needs a UL-authorized signature.
 */
export function ulReleaseReasons(input: UlReleaseInput): string[] {
  if (input.woType !== "ul") return [];
  const reasons: string[] = [];
  if (!input.programCode || !input.programActive) {
    reasons.push("Tie this work order to an active UL program.");
  }
  const approved = new Set(
    input.approvals
      .filter((row) => row.status === "approved")
      .map((row) => row.partNumber.trim().toUpperCase())
      .filter(Boolean),
  );
  if (!input.lines.length) {
    reasons.push("The kit has no components.");
  }
  for (const line of input.lines) {
    const part = line.partNumber.trim();
    if (!part) {
      const name = line.description.trim();
      reasons.push(name ? `Kit line ${name} has no part number.` : "A kit line has no part number.");
      continue;
    }
    if (!approved.has(part.toUpperCase())) {
      reasons.push(`${part} is not an approved component for this program.`);
    }
  }
  if (input.sccrKa == null) reasons.push("The SCCR worksheet has no result.");
  const signed = (code: string) => input.signoffs.some((row) => row.code === code && row.authorized);
  if (!signed("release")) reasons.push("Release sign-off needs a UL-authorized person.");
  for (const check of input.checks) {
    if (check.kind !== "sign" || check.code === "release") continue;
    if (!signed(check.code)) reasons.push(`${check.label} needs a UL-authorized sign-off.`);
  }
  if (input.qc) {
    if (input.qcMissing) reasons.push("Required QC is not on this work order.");
    for (const row of input.qc) {
      if (!row.required) continue;
      if (row.result !== "pass" && row.result !== "na") {
        reasons.push(`${row.label} is a required QC check.`);
        continue;
      }
      if (row.result === "pass" && row.requireUlInspector && !row.inspectorAuthorized) {
        reasons.push(`${row.label} needs a UL-authorized inspector.`);
      }
    }
  }
  return reasons;
}

export function cleanProgramCode(raw: string): string {
  return String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "")
    .slice(0, 12);
}

export function cleanPartNumber(raw: string): string {
  return String(raw ?? "").trim().toUpperCase().replace(/\s+/g, " ").slice(0, 80);
}

export function cleanPrefix(raw: string): string {
  return String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "")
    .slice(0, 12);
}

export function serialFor(prefix: string, n: number, end: number): string {
  const width = Math.max(6, String(end).length);
  return `${prefix}${String(n).padStart(width, "0")}`;
}

/** Inclusive serials for one received range. The list is unique inside the range. */
export function expandSerialRange(prefixRaw: string, start: number, end: number): string[] {
  const prefix = cleanPrefix(prefixRaw);
  if (!prefix) throw new Error("A label range needs a prefix.");
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
    throw new Error("The serial range is not valid.");
  }
  if (end - start + 1 > UL_LABEL_LIMIT) throw new Error(`A range can hold at most ${UL_LABEL_LIMIT} labels.`);
  const serials: string[] = [];
  for (let n = start; n <= end; n += 1) serials.push(serialFor(prefix, n, end));
  return serials;
}

export type LabelRange = { prefix: string; start: number; end: number };

/** Lines are prefix, start, end. A hash line is a note. */
export function parseLabelImport(text: string): { ranges: LabelRange[]; error: string | null } {
  const ranges: LabelRange[] = [];
  const lines = String(text ?? "").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/[,\s]+/).filter(Boolean);
    if (parts.length !== 3) return { ranges: [], error: `Could not read "${line}". Use prefix, start, end.` };
    const prefix = cleanPrefix(parts[0] ?? "");
    const start = Number(parts[1]);
    const end = Number(parts[2]);
    if (!prefix || !Number.isInteger(start) || !Number.isInteger(end)) {
      return { ranges: [], error: `Could not read "${line}". Use prefix, start, end.` };
    }
    try {
      expandSerialRange(prefix, start, end);
    } catch (err) {
      return { ranges: [], error: err instanceof Error ? err.message : "The serial range is not valid." };
    }
    ranges.push({ prefix, start, end });
  }
  if (!ranges.length) return { ranges: [], error: "The import has no serial ranges." };
  const seen = new Set<string>();
  for (const range of ranges) {
    for (const serial of expandSerialRange(range.prefix, range.start, range.end)) {
      if (seen.has(serial)) return { ranges: [], error: `Serial ${serial} is listed twice.` };
      seen.add(serial);
    }
  }
  return { ranges, error: null };
}

export function canSetUlAuthorized(role: string): boolean {
  return isManufacturingManagerRole(role);
}

export function approvalMark(status: string): { tone: UlTone; label: string } {
  if (status === "approved") return { tone: "ok", label: "Approved" };
  if (status === "revoked") return { tone: "danger", label: "Revoked" };
  return { tone: "warn", label: "Pending" };
}

export function labelMark(status: string): { tone: UlTone; label: string } {
  if (status === "issued") return { tone: "ok", label: "Issued" };
  if (status === "void") return { tone: "danger", label: "Void" };
  if (status === "stock") return { tone: "info", label: "In stock" };
  return { tone: "muted", label: "Unknown" };
}

export type UlMenuItem = { id: string; label: string; separator?: boolean };

function canEdit(level: string): boolean {
  return level === "edit" || level === "admin";
}

export function ulProgramMenu(level: string, kind: "folder" | "leaf"): UlMenuItem[] {
  if (level === "none") return [];
  const items: UlMenuItem[] = [];
  if (kind === "leaf") items.push({ id: "open", label: "Open" });
  if (kind === "folder" && canEdit(level)) {
    items.push({ id: "new-program", label: "New program" });
    items.push({ id: "new-component", label: "New component" });
  }
  if (kind === "leaf" && canEdit(level)) items.push({ id: "revoke", label: "Revoke approval" });
  return placeDestructiveLast(items);
}

export function ulLabelMenu(level: string, kind: "folder" | "leaf", status = ""): UlMenuItem[] {
  if (level === "none") return [];
  const items: UlMenuItem[] = [];
  if (kind === "leaf") items.push({ id: "open", label: "Open" });
  if (kind === "folder" && canEdit(level)) {
    items.push({ id: "receive", label: "Receive label range" });
    items.push({ id: "import", label: "Import serials" });
    if (status === "stock" || status === "void") items.push({ id: "delete-all", label: "Delete labels" });
  }
  if (kind === "leaf" && canEdit(level)) {
    if (status === "stock") items.push({ id: "issue", label: "Issue label" });
    if (status === "stock" || status === "issued") items.push({ id: "void", label: "Void label" });
    if (status === "stock" || status === "void") items.push({ id: "delete", label: "Delete" });
  }
  return placeDestructiveLast(items);
}

export function ulPeopleMenu(canAuthorize: boolean, authorized: boolean): UlMenuItem[] {
  if (!canAuthorize) return [];
  return placeDestructiveLast(
    authorized
      ? [{ id: "clear", label: "Remove UL authorization" }]
      : [{ id: "grant", label: "Set UL authorized" }],
  );
}
