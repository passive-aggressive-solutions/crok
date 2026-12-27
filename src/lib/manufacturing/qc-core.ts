/**
 * QC templates, check results, and nonconformance rules. No database.
 * File size and quantity match the shared upload cap and the stored-file cap.
 * Payroll math does not live here.
 */
import {
  FEEDBACK_FILE_BYTES,
  FEEDBACK_FILE_MAX,
  FEEDBACK_FILE_TOTAL,
  cleanFeedbackFilename,
  sniffFeedbackFile,
} from "../feedback-files-core.ts";
import { uploadMaxLabel } from "../upload-limit.ts";
import { placeDestructiveLast } from "../ui/context-menu.ts";

export const QC_FILE_MAX = FEEDBACK_FILE_MAX;
export const QC_FILE_BYTES = FEEDBACK_FILE_BYTES;
export const QC_FILE_TOTAL = FEEDBACK_FILE_TOTAL;
export const QC_FILE_B64_MAX = Math.ceil(QC_FILE_BYTES / 3) * 4;

export const QC_RESULTS = ["pending", "pass", "fail", "na"] as const;
export type QcResult = (typeof QC_RESULTS)[number];

export const QC_KINDS = ["general", "ul_508a"] as const;
export type QcKind = (typeof QC_KINDS)[number];

export const NCR_DISPOSITIONS = ["use_as_is", "rework", "repair", "scrap", "return_to_vendor"] as const;
export type NcrDisposition = (typeof NCR_DISPOSITIONS)[number];

export const NCR_STATUSES = ["open", "dispositioned", "closed"] as const;
export type NcrStatus = (typeof NCR_STATUSES)[number];

export const UL_508A_FINAL = {
  name: "UL 508A final inspection",
  kind: "ul_508a" as const,
  requiredForUl: true,
  requireUlInspector: true,
  items: [
    "Nameplate shows voltage, current, and the short-circuit rating",
    "Grounding and bonding conductors are landed",
    "Wire bending space is clear",
    "Components match the approved kit",
    "Enclosure door and openings are intact",
    "Markings match the work order",
  ],
};

const RANK = { none: 0, view: 1, edit: 2, admin: 3 } as const;

export type QcTone = "ok" | "warn" | "danger" | "info" | "muted";

export function qcLevelAllows(level: string, need: "view" | "edit"): boolean {
  const rank = RANK[level as keyof typeof RANK] ?? 0;
  return rank >= RANK[need];
}

export function isQcResult(value: string): value is QcResult {
  return (QC_RESULTS as readonly string[]).includes(value);
}

export function isQcKind(value: string): value is QcKind {
  return (QC_KINDS as readonly string[]).includes(value);
}

export function isNcrDisposition(value: string): value is NcrDisposition {
  return (NCR_DISPOSITIONS as readonly string[]).includes(value);
}

export function cleanQcName(raw: string): string {
  return String(raw ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
}

export function cleanQcLabel(raw: string): string {
  return String(raw ?? "").trim().replace(/\s+/g, " ").slice(0, 160);
}

export function cleanNote(raw: string, max = 500): string {
  return String(raw ?? "").trim().replace(/\s+/g, " ").slice(0, max);
}

export function qcResultMark(result: string): { tone: QcTone; label: string } {
  if (result === "pass") return { tone: "ok", label: "Pass" };
  if (result === "fail") return { tone: "danger", label: "Fail" };
  if (result === "na") return { tone: "info", label: "N/A" };
  return { tone: "muted", label: "Pending" };
}

export function ncrStatusMark(status: string): { tone: QcTone; label: string } {
  if (status === "closed") return { tone: "ok", label: "Closed" };
  if (status === "dispositioned") return { tone: "warn", label: "Disposition" };
  if (status === "open") return { tone: "danger", label: "Open" };
  return { tone: "muted", label: "Unknown" };
}

export function dispositionLabel(value: string | null | undefined): string {
  if (value === "use_as_is") return "Use as is";
  if (value === "rework") return "Rework";
  if (value === "repair") return "Repair";
  if (value === "scrap") return "Scrap";
  if (value === "return_to_vendor") return "Return to vendor";
  return "";
}

export function dispositionMark(value: string | null | undefined): { tone: QcTone; label: string } {
  const label = dispositionLabel(value);
  if (!label) return { tone: "muted", label: "No disposition" };
  if (value === "scrap" || value === "return_to_vendor") return { tone: "danger", label };
  if (value === "use_as_is") return { tone: "ok", label };
  return { tone: "warn", label };
}

export type QcMenuItem = { id: string; label: string; separator?: boolean };

export function qcTemplateMenu(level: string, kind: "folder" | "leaf"): QcMenuItem[] {
  if (!qcLevelAllows(level, "view")) return [];
  const items: QcMenuItem[] = [];
  if (kind === "leaf") items.push({ id: "open", label: "Open" });
  if (!qcLevelAllows(level, "edit")) return items;
  if (kind === "folder") {
    items.push({ id: "new", label: "New template" });
    items.push({ id: "import", label: "Import templates" });
    items.push({ id: "delete-all", label: "Delete templates" });
  }
  if (kind === "leaf") items.push({ id: "delete", label: "Delete" });
  return placeDestructiveLast(items);
}

export function ncrMenu(level: string, kind: "folder" | "leaf"): QcMenuItem[] {
  if (!qcLevelAllows(level, "view")) return [];
  const items: QcMenuItem[] = [];
  if (kind === "leaf") items.push({ id: "open", label: "Open" });
  if (!qcLevelAllows(level, "edit")) return items;
  if (kind === "folder") {
    items.push({ id: "new", label: "New NCR" });
    items.push({ id: "import", label: "Import NCRs" });
    items.push({ id: "delete-all", label: "Delete NCRs" });
  }
  if (kind === "leaf") items.push({ id: "delete", label: "Delete" });
  return placeDestructiveLast(items);
}

export function qcFolders() {
  return [
    { id: "ul_508a", parentId: null as string | null, name: "UL 508A" },
    { id: "general", parentId: null as string | null, name: "General" },
  ];
}

export function ncrFolders() {
  return [
    { id: "open", parentId: null as string | null, name: "Open" },
    { id: "dispositioned", parentId: null as string | null, name: "Disposition" },
    { id: "closed", parentId: null as string | null, name: "Closed" },
  ];
}

export type QcGateRow = {
  label: string;
  result: string;
  required: boolean;
  requireUlInspector: boolean;
  inspectorAuthorized: boolean;
};

/**
 * Reasons a UL work order is not ready because required QC is open.
 * A pass needs a UL-authorized inspector only when the template requires one.
 * N/A closes the line. Fail and pending stay open.
 */
export function qcReleaseReasons(missing: boolean, rows: readonly QcGateRow[]): string[] {
  const reasons: string[] = [];
  if (missing) reasons.push("Required QC is not on this work order.");
  for (const row of rows) {
    if (!row.required) continue;
    if (row.result !== "pass" && row.result !== "na") {
      reasons.push(`${row.label} is a required QC check.`);
      continue;
    }
    if (row.result === "pass" && row.requireUlInspector && !row.inspectorAuthorized) {
      reasons.push(`${row.label} needs a UL-authorized inspector.`);
    }
  }
  return reasons;
}

export type QcItemDraft = { label: string; detail: string; required: boolean };

export type QcTemplateDraft = {
  name: string;
  kind: QcKind;
  notes: string;
  requiredForUl: boolean;
  requireUlInspector: boolean;
  items: QcItemDraft[];
};

export function templateBlock(draft: QcTemplateDraft): string | null {
  if (!isQcKind(draft.kind)) return "A template is General or UL 508A.";
  if (!cleanQcName(draft.name)) return "Name the template.";
  if (!draft.items.length) return "Add at least one check.";
  if (draft.items.length > 40) return "A template holds 40 checks.";
  for (const item of draft.items) {
    if (!cleanQcLabel(item.label)) return "Every check needs a label.";
  }
  if (draft.kind === "ul_508a" && !draft.requiredForUl) return "The UL 508A template is required on a UL work order.";
  return null;
}

export type ParsedTemplate = QcTemplateDraft;

/** Lines are `template|name|kind|ul|inspector` then `item|label`. A hash line is a note. */
export function parseQcImport(text: string): { templates: ParsedTemplate[]; error: string | null } {
  const templates: ParsedTemplate[] = [];
  let current: ParsedTemplate | null = null;
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split("|").map((part) => part.trim());
    const head = (parts[0] ?? "").toLowerCase();
    if (head === "template") {
      if (current) templates.push(current);
      const kind = (parts[2] ?? "general").toLowerCase() === "ul_508a" || (parts[2] ?? "").toLowerCase() === "ul" ? "ul_508a" : "general";
      const yes = (value: string | undefined) => /^(yes|y|true|1)$/i.test(value ?? "");
      current = {
        name: parts[1] ?? "",
        kind,
        notes: "",
        requiredForUl: kind === "ul_508a" || yes(parts[3]),
        requireUlInspector: kind === "ul_508a" || yes(parts[4]),
        items: [],
      };
      continue;
    }
    if (head === "item" || head === "check") {
      if (!current) return { templates: [], error: "A check needs a template line first." };
      current.items.push({ label: parts[1] ?? "", detail: parts[2] ?? "", required: true });
      continue;
    }
    return { templates: [], error: `Could not read "${line}". Use template|name|kind|ul|inspector and item|label.` };
  }
  if (current) templates.push(current);
  if (!templates.length) return { templates: [], error: "The import has no templates." };
  for (const draft of templates) {
    const block = templateBlock(draft);
    if (block) return { templates: [], error: block };
  }
  return { templates, error: null };
}

export type ParsedNcr = { title: string; description: string; disposition: NcrDisposition | null };

/** One report per line: title | description | disposition. A hash line is a note. */
export function parseNcrImport(text: string): { rows: ParsedNcr[]; error: string | null } {
  const rows: ParsedNcr[] = [];
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split("|").map((part) => part.trim());
    const title = cleanQcLabel(parts[0] ?? "");
    if (!title) return { rows: [], error: "Every report needs a title." };
    const dispositionRaw = (parts[2] ?? "").toLowerCase().replace(/\s+/g, "_");
    if (dispositionRaw && !isNcrDisposition(dispositionRaw)) {
      return { rows: [], error: `Disposition "${parts[2]}" is not use as is, rework, repair, scrap, or return to vendor.` };
    }
    rows.push({
      title,
      description: cleanNote(parts[1] ?? "", 2000),
      disposition: dispositionRaw ? (dispositionRaw as NcrDisposition) : null,
    });
  }
  if (!rows.length) return { rows: [], error: "The import has no reports." };
  if (rows.length > 100) return { rows: [], error: "An import holds 100 reports." };
  return { rows, error: null };
}

export function formatNcrNumber(n: number): string {
  return `NCR-${String(n).padStart(6, "0")}`;
}

export type QcFileRoom = { count: number; bytes: number };

/** Type, size, and how many files already sit on the check. The scan is the caller's next step. */
export function prepareQcFile(
  name: string,
  bytes: Uint8Array,
  room: QcFileRoom,
): { filename: string; contentType: string } {
  if (!bytes.byteLength) throw new Error("That file is empty.");
  if (bytes.byteLength > QC_FILE_BYTES) throw new Error(`That file is over ${uploadMaxLabel()}.`);
  if (room.count >= QC_FILE_MAX) throw new Error(`A check can have ${QC_FILE_MAX} files.`);
  if (room.bytes + bytes.byteLength > QC_FILE_TOTAL) throw new Error("Files on a check stay under 16 MB together.");
  const filename = cleanFeedbackFilename(name);
  const contentType = sniffFeedbackFile(filename, bytes);
  if (!contentType) throw new Error("Use a PNG, JPG, GIF, WebP, PDF, text, or Word file.");
  return { filename, contentType };
}
