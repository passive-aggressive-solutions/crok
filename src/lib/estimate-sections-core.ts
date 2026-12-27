import { displayHours } from "./catalog-editor.ts";
import { LINE_HOUR_COLUMNS, shopHourTotal, type LineHourKey } from "./line-hours-core.ts";
import { groupOf } from "./sections.ts";

export const PROPOSAL_SHOWS = ["lump", "section", "itemized"] as const;
export type ProposalShow = (typeof PROPOSAL_SHOWS)[number];

export const PROPOSAL_SHOW_LABEL: Record<ProposalShow, string> = {
  lump: "Lump sum",
  section: "By section",
  itemized: "Itemized lines",
};

export type EstimateSection = {
  id: number;
  projectId: number;
  name: string;
  sortOrder: number;
  isDefault: boolean;
  /** Rate copied from the shop default. Unchecked material and labor do nothing. */
  businessPct?: number;
  businessMaterial?: boolean;
  businessLabor?: boolean;
  /** Set when an older entire-job multiplier has to keep hitting this section. */
  businessRest?: boolean;
  /** A locked section stays where it is and keeps its name. Lines stay editable. */
  locked?: boolean;
  /**
   * The blurb under the section name on a by-section proposal.
   * Empty means the print shows the name and one total, with no placeholder.
   * This is not a line's part description.
   */
  description?: string;
  /**
   * When true, the description prints under the section header on an itemized
   * proposal, before the lines. Off by default, including on a new section.
   */
  proposalNotes?: boolean;
  /**
   * When true, each image on this section prints on its own page after the
   * section. Off by default, including on a new section.
   */
  printImages?: boolean;
  /** Section hours for Inhouse management. Used only when that job method is by the hour. */
  inhouseHours?: number;
  /** Section hours for Field management. Field hours on a line stay on SU/DB. */
  fieldHours?: number;
};

export type SectionLine = {
  id?: number;
  section?: string;
  estimateSectionId?: number | null;
  estimateSectionName?: string | null;
  qty: number;
  unit?: string;
  unitCost: number;
  partNumber?: string;
  description?: string;
  engHours?: number;
  engOtHours?: number;
  shopHours?: number;
  suDbHours?: number;
  suDbOtHours?: number;
  sbHours?: number;
  sbOtHours?: number;
  shopWireHours?: number;
};

export type SectionSummary = {
  lineCount: number;
  qty: number;
  unit: string;
  amount: number;
  engHours: number;
  /** SH plus shop wire. Standby is not included. */
  shopHours: number;
  /** Qty times each hour type. Shop wire stays on its own key. */
  hours: Record<LineHourKey, number>;
};

export function proposalShowOf(value: string | null | undefined): ProposalShow {
  if (value === "lump" || value === "section" || value === "itemized") return value;
  return "itemized";
}

/** Stored section names stop at 80 characters. A paste that is longer is an error, not a silent cut. */
export const SECTION_NAME_MAX = 80;

/** The section blurb. Longer text is refused, not cut, and it is not a line description. */
export const SECTION_DESCRIPTION_MAX = 4000;

/** One paste creates at most this many sections. */
export const SECTION_PASTE_CAP = 100;

export function cleanSectionName(raw: string): { ok: true; name: string } | { ok: false; error: string } {
  const name = raw.trim().replace(/\s+/g, " ").slice(0, SECTION_NAME_MAX);
  if (!name) return { ok: false, error: "Name the section." };
  return { ok: true, name };
}

/**
 * "Labor (default)" and "Default labor" are the same section as Labor.
 * The material line list used to show both labels for one row.
 */
const LABOR_SECTION_ALIASES = new Set([
  "labor",
  "labor (default)",
  "default labor",
  "default (labor)",
  "labor default",
]);

export function canonicalSectionName(name: string): string {
  const trimmed = name.trim().replace(/\s+/g, " ");
  if (LABOR_SECTION_ALIASES.has(trimmed.toLowerCase())) return "Labor";
  return trimmed;
}

export function orderedSections<T extends { sortOrder: number; id: number }>(sections: readonly T[]): T[] {
  return [...sections].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
}

export function defaultSection<T extends { isDefault: boolean; sortOrder: number; id: number }>(
  sections: readonly T[],
): T | null {
  const ordered = orderedSections(sections);
  return ordered.find((section) => section.isDefault) ?? ordered[0] ?? null;
}

export function sectionNameKey(name: string): string {
  return canonicalSectionName(name).toLowerCase();
}

export function sectionNameTaken(name: string, sections: readonly { id: number; name: string }[], exceptId?: number): boolean {
  const want = sectionNameKey(name);
  return sections.some((section) => section.id !== exceptId && sectionNameKey(section.name) === want);
}

/** Next sort_order, matching a single add: one past the highest, or 0 when there are none. */
export function nextSectionSort(existing: readonly { sortOrder: number }[]): number {
  return Math.max(0, ...existing.map((section) => section.sortOrder + 1));
}

function isSectionControl(code: number): boolean {
  return code <= 8 || (code >= 14 && code <= 31) || code === 127;
}

function hasSectionControl(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (isSectionControl(value.charCodeAt(i))) return true;
  }
  return false;
}

function stripSectionControl(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    if (!isSectionControl(value.charCodeAt(i))) out += value[i];
  }
  return out;
}

export type SectionNameCheck =
  | { ok: true; name: string }
  | { ok: false; empty: true }
  | { ok: false; empty: false; error: string; name: string };

/**
 * The paste rule, shared by the preview and the server.
 * Trim ends, collapse runs of spaces or tabs (including Excel trailing tabs) to one space,
 * and reject a name that is too long, has a newline, or has a control character.
 * Blank lines are empty, not an error.
 */
export function inspectSectionName(raw: string): SectionNameCheck {
  if (/[\r\n]/.test(raw)) {
    const name = raw.trim().replace(/[\r\n]+/g, " ").replace(/[^\S\r\n]+/g, " ").trim();
    return { ok: false, empty: false, error: "One name per line.", name: name || "Invalid name" };
  }
  const collapsed = raw.trim().replace(/[^\S\r\n]+/g, " ");
  if (!collapsed) return { ok: false, empty: true };
  if (hasSectionControl(collapsed)) {
    const name = stripSectionControl(collapsed).replace(/[^\S\r\n]+/g, " ").trim();
    return { ok: false, empty: false, error: "Remove control characters.", name: name || "Invalid name" };
  }
  if (collapsed.length > SECTION_NAME_MAX) {
    return { ok: false, empty: false, error: "Use 80 characters or fewer.", name: collapsed };
  }
  return { ok: true, name: canonicalSectionName(collapsed) };
}

export type SectionPasteLine = {
  /** 1-based line in the paste. Blank lines are omitted. */
  sourceLine: number;
  name: string;
  error: string | null;
  /** Duplicate of a tab already on the estimate, or of an earlier line in this paste. */
  duplicate: "existing" | "earlier" | null;
};

export type SectionPaste = {
  lines: SectionPasteLine[];
  overCap: boolean;
  nonEmpty: number;
};

/** Split a paste into section names. Order is the paste order. Blank lines are skipped. */
export function parseSectionPaste(raw: string, existingNames: readonly string[]): SectionPaste {
  const existing = new Set(existingNames.map((name) => sectionNameKey(name)));
  const seen = new Set<string>();
  const lines: SectionPasteLine[] = [];
  let nonEmpty = 0;
  const parts = raw.split(/\r\n|\n|\r/);
  for (let i = 0; i < parts.length; i += 1) {
    const named = inspectSectionName(parts[i] ?? "");
    if (!named.ok && named.empty) continue;
    nonEmpty += 1;
    if (nonEmpty > SECTION_PASTE_CAP) continue;
    if (!named.ok) {
      lines.push({ sourceLine: i + 1, name: named.name, error: named.error, duplicate: null });
      continue;
    }
    const key = sectionNameKey(named.name);
    let duplicate: SectionPasteLine["duplicate"] = null;
    if (existing.has(key)) duplicate = "existing";
    else if (seen.has(key)) duplicate = "earlier";
    else seen.add(key);
    lines.push({ sourceLine: i + 1, name: named.name, error: null, duplicate });
  }
  return { lines, overCap: nonEmpty > SECTION_PASTE_CAP, nonEmpty };
}

/** Duplicates start dropped so the person can keep one. Other lines start included. */
export function defaultDroppedLines(lines: readonly SectionPasteLine[]): number[] {
  return lines.filter((line) => line.duplicate != null).map((line) => line.sourceLine);
}

/** Keep one line, or drop it. Keeping a paste duplicate drops the other copies of that name. */
export function togglePasteLine(
  lines: readonly SectionPasteLine[],
  dropped: ReadonlySet<number>,
  sourceLine: number,
  keep: boolean,
): number[] {
  const line = lines.find((row) => row.sourceLine === sourceLine);
  if (!line) return [...dropped];
  const next = new Set(dropped);
  if (!keep) {
    next.add(sourceLine);
    return [...next];
  }
  next.delete(sourceLine);
  if (line.error || line.duplicate === "existing") return [...next];
  const key = sectionNameKey(line.name);
  for (const other of lines) {
    if (other.sourceLine === sourceLine || other.error || other.duplicate === "existing") continue;
    if (sectionNameKey(other.name) === key) next.add(other.sourceLine);
  }
  return [...next];
}

/**
 * Names that would be created, in paste order.
 * A kept error, a kept existing tab, or two kept copies of one name blocks the add.
 */
export function sectionPasteSelection(
  lines: readonly SectionPasteLine[],
  dropped: ReadonlySet<number>,
  overCap: boolean,
): { names: string[]; problem: string | null } {
  if (overCap) return { names: [], problem: `Paste ${SECTION_PASTE_CAP} sections or fewer.` };
  const names: string[] = [];
  let problem: string | null = null;
  const seen = new Set<string>();
  for (const line of lines) {
    if (dropped.has(line.sourceLine)) continue;
    if (line.error) {
      problem ??= line.error;
      continue;
    }
    const key = sectionNameKey(line.name);
    if (line.duplicate === "existing") {
      problem ??= "That section is already on this estimate.";
      continue;
    }
    if (seen.has(key)) {
      problem ??= `${line.name} is listed more than once.`;
      continue;
    }
    seen.add(key);
    names.push(line.name);
  }
  return { names, problem };
}

/**
 * The names array from a request. Sort indexes and every other field are ignored.
 * The batch plan trims, skips blanks, and rejects a bad or duplicate name.
 */
export function sectionNamesFromInput(input: unknown): string[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Name the section.");
  const names = (input as { names?: unknown }).names;
  if (!Array.isArray(names) || names.some((name) => typeof name !== "string")) throw new Error("Name the section.");
  if (names.length > SECTION_PASTE_CAP) throw new Error(`Paste ${SECTION_PASTE_CAP} sections or fewer.`);
  return names.slice();
}

export function planSectionBatch(
  rawNames: readonly string[],
  existing: readonly { name: string }[],
): { ok: true; names: string[] } | { ok: false; error: string } {
  if (rawNames.length > SECTION_PASTE_CAP) return { ok: false, error: `Paste ${SECTION_PASTE_CAP} sections or fewer.` };
  const taken = new Set(existing.map((section) => sectionNameKey(section.name)));
  const seen = new Set<string>();
  const names: string[] = [];
  for (const raw of rawNames) {
    const named = inspectSectionName(raw);
    if (!named.ok) {
      if (named.empty) continue;
      return { ok: false, error: named.error };
    }
    const key = sectionNameKey(named.name);
    if (taken.has(key)) return { ok: false, error: "That section is already on this estimate." };
    if (seen.has(key)) return { ok: false, error: `${named.name} is listed more than once.` };
    seen.add(key);
    names.push(named.name);
  }
  if (!names.length) return { ok: false, error: "Name the section." };
  return { ok: true, names };
}

export function sectionKey(line: SectionLine, sections: readonly EstimateSection[]): string {
  const named = (line.estimateSectionName || "").trim();
  if (named) return named;
  const found = sections.find((section) => section.id === line.estimateSectionId);
  if (found) return found.name;
  return groupOf(line.section || "");
}

function sectionQtyHours(lines: readonly SectionLine[], key: LineHourKey): number {
  return lines.reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line[key]) || 0), 0);
}

export function sectionHourMap(lines: readonly SectionLine[]): Record<LineHourKey, number> {
  const hours = {} as Record<LineHourKey, number>;
  for (const col of LINE_HOUR_COLUMNS) hours[col.key] = sectionQtyHours(lines, col.key);
  return hours;
}

/**
 * The hour shown in a section-rollup column.
 * SH is shop hours: DC shop plus shop wire. The WIRE column is the wire portion.
 * SB and SB OT stay on their own columns.
 */
export function sectionShownHour(summary: Pick<SectionSummary, "shopHours" | "hours">, key: LineHourKey): number {
  if (key === "shopHours") return summary.shopHours;
  return Number(summary.hours[key]) || 0;
}

export function sectionSummary(lines: readonly SectionLine[]): SectionSummary {
  const units = new Set(lines.map((line) => (line.unit || "").trim()).filter(Boolean));
  const hours = sectionHourMap(lines);
  return {
    lineCount: lines.length,
    qty: lines.reduce((sum, line) => sum + (Number(line.qty) || 0), 0),
    unit: units.size === 1 ? [...units][0] : "",
    amount: lines.reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.unitCost) || 0), 0),
    engHours: hours.engHours,
    shopHours: shopHourTotal(lines),
    hours,
  };
}

/** A section-grid cell. Zero and blank values are a dash, with no hour-type prefix. */
export function sectionStatCell(value: number, kind: "count" | "qty" | "hours" | "money", unit = ""): string {
  const n = Number(value);
  if (!Number.isFinite(n) || n === 0) return "—";
  if (kind === "count") return String(Math.round(n));
  if (kind === "hours") return displayHours(n);
  if (kind === "money") return formatSectionMoney(n);
  const qty = Math.round(n * 1000) / 1000;
  return unit ? `${qty} ${unit}` : String(qty);
}

/** One total for every section on the estimate. */
export function grandSectionSummary(groups: readonly { items: readonly SectionLine[] }[]) {
  return sectionSummary(groups.flatMap((group) => group.items));
}

export function sectionSummaryText(summary: { lineCount: number; qty: number; unit: string; amount: number }): string {
  const parts = [`${summary.lineCount} line${summary.lineCount === 1 ? "" : "s"}`];
  if (summary.lineCount) {
    parts.push(summary.unit ? `qty ${summary.qty} ${summary.unit}` : `qty ${summary.qty}`);
  }
  parts.push(formatSectionMoney(summary.amount));
  return parts.join(" · ");
}

function formatSectionMoney(n: number): string {
  const rounded = Math.round(((Number(n) || 0) + 1e-9) * 100) / 100;
  return rounded.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export type DetailBlock<T extends SectionLine = SectionLine> = {
  id: string;
  /** 0 is the unassigned block. It is not a section row, so it cannot be renamed. */
  sectionId: number;
  name: string;
  isDefault: boolean;
  items: T[];
};

/**
 * One section absorbs lines that have no section, so that block keeps the real
 * id and can be renamed. A second section leaves those lines in their own block.
 */
export function estimateDetailBlocks<T extends SectionLine>(
  sections: readonly EstimateSection[],
  items: readonly T[],
): DetailBlock<T>[] {
  const ordered = orderedSections(sections);
  const known = new Set(ordered.map((section) => section.id));
  const placed = (item: T) => item.estimateSectionId != null && known.has(item.estimateSectionId);
  const loose = items.filter((item) => !placed(item));
  const only = ordered.length === 1 ? ordered[0] : null;
  const blocks: DetailBlock<T>[] = ordered.map((section) => ({
    id: String(section.id),
    sectionId: section.id,
    name: section.name,
    isDefault: section.isDefault,
    items: items.filter((item) =>
      only ? !placed(item) || item.estimateSectionId === section.id : item.estimateSectionId === section.id,
    ),
  }));
  if (!only && loose.length) {
    blocks.push({
      id: "loose",
      sectionId: 0,
      name: defaultSection(ordered)?.name ? "No section" : "Default",
      isDefault: false,
      items: [...loose],
    });
  }
  return blocks.filter((block) => block.items.length > 0 || block.sectionId > 0);
}

/** Lines the server will move or refuse. Unassigned lines are not on a section. */
export function linesHeldBySection(
  items: readonly { estimateSectionId?: number | null }[],
  sectionId: number,
): number {
  return items.filter((item) => item.estimateSectionId === sectionId).length;
}

/** YES, in any case, is the only typed confirm. The section name is not the check. */
export function sectionRemoveConfirmed(typed: string): boolean {
  return typed.trim().toLowerCase() === "yes";
}

/**
 * A section with lines is not removed until the person confirms.
 * The only section that still has lines cannot be removed. Lines are never deleted.
 */
export function sectionRemovePlan(
  sections: readonly EstimateSection[],
  sectionId: number,
  lineCount: number,
): { ok: true; confirm: string | null } | { ok: false; error: string } {
  const section = sections.find((row) => row.id === sectionId);
  if (!section) return { ok: false, error: "Section not found" };
  const next = sectionAfterRemove(sections, sectionId);
  if (lineCount > 0 && !next) {
    return { ok: false, error: "Keep this section. It is the only place for these lines." };
  }
  if (lineCount > 0 && next) {
    const noun = lineCount === 1 ? "line" : "lines";
    return {
      ok: true,
      confirm: `Remove ${section.name}? ${lineCount} ${noun} will move to ${next.name}. Lines stay on the estimate.`,
    };
  }
  return { ok: true, confirm: null };
}

/**
 * Remove stays off until the plan is confirmed.
 * A null grant is not a pass. An empty grant is only the explicit step-up-off sentinel.
 */
export function sectionRemoveReady(input: {
  planOk: boolean;
  nameOk: boolean;
  pending: boolean;
  needsStep: boolean;
  grant: string | null;
}): boolean {
  if (!input.planOk || !input.nameOk || input.pending) return false;
  if (input.needsStep && input.grant == null) return false;
  return true;
}

/** New order after a drag or a Move left / Move right. Null when the move does not change anything. */
export function moveSection(ids: readonly number[], id: number, toIndex: number): number[] | null {
  const from = ids.indexOf(id);
  if (from < 0 || toIndex < 0 || toIndex >= ids.length || from === toIndex) return null;
  const next = [...ids];
  const [item] = next.splice(from, 1);
  next.splice(toIndex, 0, item!);
  return next;
}

export function moveSectionBy(ids: readonly number[], id: number, dir: -1 | 1): number[] | null {
  const from = ids.indexOf(id);
  if (from < 0) return null;
  return moveSection(ids, id, from + dir);
}

export const SECTION_FOCUS_EVENT = "crok-section-focus";

/** The add-line row follows the one open section. */
export const SECTION_TARGET_EVENT = "crok-section-target";

/**
 * On-screen By section order. The selected section rides to the top.
 * Every other block stays in saved order. Saved order, totals, and print stay as they are.
 */
export function bubbleSelectedSection<T extends { sectionId: number }>(
  blocks: readonly T[],
  selectedId: number | null | undefined,
): T[] {
  if (selectedId == null || !(selectedId > 0)) return [...blocks];
  const index = blocks.findIndex((block) => block.sectionId === selectedId);
  if (index <= 0) return [...blocks];
  const next = blocks.slice();
  const [picked] = next.splice(index, 1);
  return picked ? [picked, ...next] : [...blocks];
}

/**
 * View only. The section list moves this section to the top and opens it,
 * closing every other section. Saved order stays as it is.
 */
export function focusEstimateSection(id: number): void {
  if (typeof window === "undefined" || !id) return;
  window.dispatchEvent(new CustomEvent(SECTION_FOCUS_EVENT, { detail: id }));
}

/** View only. Points Add at this section. Saved order stays as it is. */
export function targetEstimateSection(id: number): void {
  if (typeof window === "undefined" || !id) return;
  window.dispatchEvent(new CustomEvent(SECTION_TARGET_EVENT, { detail: id }));
}

/**
 * One open section from a stored collapsed list.
 * None open stays closed. One open stays open.
 * Several open (an older visit) collapses to `preferred` when that id is among them, otherwise the first open id.
 */
export function openSectionFromCollapsed(
  ids: readonly string[],
  collapsed: readonly string[],
  preferred: string | null,
): string | null {
  const closed = new Set(collapsed);
  const open = ids.filter((id) => !closed.has(id));
  if (open.length === 0) return null;
  if (open.length === 1) return open[0] ?? null;
  if (preferred != null && open.includes(preferred)) return preferred;
  return open[0] ?? null;
}

/** Collapsed ids when at most one section is open. Every id is stored when none is open. */
export function collapsedIdsForOpen(ids: readonly string[], openId: string | null): string[] {
  if (openId == null) return [...ids];
  return ids.filter((id) => id !== openId);
}

/** Stored Expand all. A legacy visit is still a list of collapsed ids. */
export const SECTION_ROLLUP_ALL = "*";

export type SectionRollupV2 = { v: 2; open: typeof SECTION_ROLLUP_ALL | readonly string[] };

/** Legacy storage is collapsed ids. v2 stores which sections are open, or Expand all. Null is no visit. */
export type StoredSectionRollup = readonly string[] | SectionRollupV2 | null;

export function parseSectionRollup(value: unknown): StoredSectionRollup {
  if (Array.isArray(value) && value.every((id) => typeof id === "string")) return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as { v?: unknown; open?: unknown };
  if (row.v !== 2) return null;
  if (row.open === SECTION_ROLLUP_ALL) return { v: 2, open: SECTION_ROLLUP_ALL };
  if (Array.isArray(row.open) && row.open.every((id) => typeof id === "string")) return { v: 2, open: row.open };
  return null;
}

export function isSectionRollupV2(stored: StoredSectionRollup): stored is SectionRollupV2 {
  return stored != null && !Array.isArray(stored);
}

/**
 * Sections to show open. Expand all opens every id.
 * A legacy list still follows one-open rules. No visit opens `preferred` only.
 */
export function sectionRollupOpenIds(
  ids: readonly string[],
  stored: StoredSectionRollup,
  preferred: string | null,
): string[] {
  if (isSectionRollupV2(stored)) {
    if (stored.open === SECTION_ROLLUP_ALL) return [...ids];
    const wanted = new Set(stored.open);
    return ids.filter((id) => wanted.has(id));
  }
  const one = openSectionFromCollapsed(ids, stored ?? [], preferred);
  return one == null ? [] : [one];
}

/**
 * Toolbar on the section list. Expand all and Collapse all are view actions
 * on a draft, a submitted estimate, and a won copy. Prices and Copy section
 * stay on a draft.
 */
export function sectionListControls(input: { proposalEditable: boolean }): {
  expandAll: boolean;
  collapseAll: boolean;
  prices: boolean;
  copySection: boolean;
} {
  return {
    expandAll: true,
    collapseAll: true,
    prices: input.proposalEditable,
    copySection: input.proposalEditable,
  };
}

/**
 * Fields and line rows on a section. Expand all, Collapse all, and opening a section do not grant a write.
 * View-only access stays read-only, and so does a held or won estimate.
 * A locked section keeps its line rows read-only.
 */
export function sectionLinesEditable(input: {
  canEdit: boolean;
  recordLocked: boolean;
  sectionLocked?: boolean;
}): boolean {
  if (!input.canEdit || input.recordLocked || input.sectionLocked === true) return false;
  return true;
}

/** A reorder is allowed when every locked section keeps its place. */
export function orderKeepsLocks(sections: readonly { id: number; locked?: boolean }[], nextIds: readonly number[]): boolean {
  if (nextIds.length !== sections.length) return false;
  for (let i = 0; i < sections.length; i += 1) {
    if (!sections[i]?.locked) continue;
    if (nextIds[i] !== sections[i]?.id) return false;
  }
  return true;
}

/** Flip one section's lock on the open estimate. Lines and totals stay put. */
export function sectionLockPatch<T extends { sections?: { id: number; locked?: boolean }[] | null }>(
  job: T,
  sectionId: number,
  locked: boolean,
): T {
  const sections = job.sections;
  if (!sections?.length) return job;
  let changed = false;
  const next = sections.map((section) => {
    if (section.id !== sectionId || Boolean(section.locked) === locked) return section;
    changed = true;
    return { ...section, locked };
  });
  if (!changed) return job;
  return { ...job, sections: next };
}

/** Move left or right. A locked section, and the locked neighbor it would swap with, stay put. */
export function sectionMoveEnabled(sections: readonly { id: number; locked?: boolean }[], id: number, dir: -1 | 1): boolean {
  const from = sections.findIndex((section) => section.id === id);
  const next = from + dir;
  if (from < 0 || next < 0 || next >= sections.length) return false;
  if (sections[from]?.locked || sections[next]?.locked) return false;
  return true;
}

/** One menu for the selected section. Order is the order shown. */
export const SECTION_MENU_ITEMS = [
  { id: "rename", label: "Rename" },
  { id: "left", label: "Move left" },
  { id: "right", label: "Move right" },
  { id: "remove", label: "Remove" },
] as const;

export type SectionMenuItemId = (typeof SECTION_MENU_ITEMS)[number]["id"];

/** Move left is off on the first tab. Move right is off on the last. */
export function sectionMenuEnds(index: number, count: number): { left: boolean; right: boolean } {
  return {
    left: index > 0,
    right: count > 1 && index >= 0 && index < count - 1,
  };
}

/**
 * Who may rename, reorder, or remove a section.
 * Matches the estimate edit scope: owner and developer always, view never,
 * and "none" still edits their own rows.
 */
export function canEditEstimateSections(me: {
  isOwner?: boolean;
  isDeveloper?: boolean;
  role?: string | null;
  access?: { estimate?: string | null } | null;
}): boolean {
  if (me.isOwner || me.isDeveloper) return true;
  const role = (me.role ?? "").trim().toLowerCase();
  if (role === "owner" || role === "developer") return true;
  return String(me.access?.estimate ?? "none") !== "view";
}

/** Next menu row for arrows, or close / activate. Null when the key is not a menu key. */
export function nextSectionMenuIndex(
  current: number,
  enabled: readonly boolean[],
  key: string,
): number | "close" | "activate" | null {
  const count = enabled.length;
  if (key === "Escape") return "close";
  if (key === "Enter" || key === " ") return "activate";
  if (count === 0) return null;
  if (key === "Home") return firstEnabled(enabled, 0, 1);
  if (key === "End") return firstEnabled(enabled, count - 1, -1);
  const dir = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
  if (dir === 0) return null;
  const start = current >= 0 && current < count && enabled[current] ? current : dir > 0 ? -1 : 0;
  for (let step = 1; step <= count; step++) {
    const i = (start + dir * step + count) % count;
    if (enabled[i]) return i;
  }
  return current >= 0 ? current : 0;
}

function firstEnabled(enabled: readonly boolean[], start: number, dir: 1 | -1): number {
  const count = enabled.length;
  if (count === 0) return 0;
  for (let step = 0; step < count; step++) {
    const i = (start + dir * step + count) % count;
    if (enabled[i]) return i;
  }
  return start;
}

/** Where a removed section's lines go. Null when this is the only section. */
export function sectionAfterRemove(sections: readonly EstimateSection[], removeId: number): EstimateSection | null {
  const rest = orderedSections(sections).filter((section) => section.id !== removeId);
  return rest.find((section) => section.isDefault) ?? rest[0] ?? null;
}

export type ProposalBlock = {
  name: string;
  items: SectionLine[];
  amount: number;
  sectionId?: number;
  description?: string;
  proposalNotes?: boolean;
};

/** Itemized print groups. Lump sum has no blocks. Empty sections stay off the page. */
export function proposalBlocks(items: readonly SectionLine[], sections: readonly EstimateSection[]): ProposalBlock[] {
  const ordered = orderedSections(sections);
  const used = new Set<number>();
  const blocks: ProposalBlock[] = [];
  for (const section of ordered) {
    const rows = items.filter((item) => item.estimateSectionId === section.id);
    if (!rows.length) continue;
    used.add(section.id);
    blocks.push({
      name: section.name,
      items: [...rows],
      amount: sectionSummary(rows).amount,
      sectionId: section.id,
      description: (section.description || "").trim(),
      proposalNotes: section.proposalNotes === true,
    });
  }
  const loose = new Map<string, SectionLine[]>();
  for (const item of items) {
    if (item.estimateSectionId != null && used.has(item.estimateSectionId)) continue;
    if (item.estimateSectionId != null && ordered.some((section) => section.id === item.estimateSectionId)) continue;
    const name = sectionKey(item, sections);
    const list = loose.get(name) ?? [];
    list.push(item);
    loose.set(name, list);
  }
  for (const [name, rows] of loose) {
    if (!rows.length) continue;
    blocks.push({ name, items: rows, amount: sectionSummary(rows).amount });
  }
  return blocks;
}

export type ProposalSectionRow = {
  name: string;
  /** Trimmed section blurb. Empty when the section has none. Never a line description. */
  description: string;
  /** Labor, material, and every other line in the section, as one figure. */
  amount: number;
  /** Set when the row belongs to a stored section. */
  sectionId?: number;
};

/**
 * By-section print. One row per estimate section that has lines.
 * The name is that section (for example VL B-107), never the Labor or
 * Material cost tab. A missing section list still uses the section name
 * stored on the line. Lines with neither a section id nor a section name
 * stay off this schedule. Empty sections stay off the page.
 */
export function proposalSectionSchedule(
  items: readonly SectionLine[],
  sections: readonly EstimateSection[],
): ProposalSectionRow[] {
  const ordered = orderedSections(sections);
  const byId = new Map(ordered.map((section) => [section.id, section]));
  type Bucket = { name: string; description: string; sort: number; seq: number; sectionId?: number; items: SectionLine[] };
  const buckets: Bucket[] = [];
  const byKey = new Map<string, Bucket>();

  function take(name: string, description: string, sort: number, key: string, sectionId?: number): Bucket {
    const found = byKey.get(key);
    if (found) {
      if (!found.description && description) found.description = description;
      if (found.sectionId == null && sectionId != null) found.sectionId = sectionId;
      return found;
    }
    const bucket: Bucket = { name, description: description.trim(), sort, seq: buckets.length, sectionId, items: [] };
    buckets.push(bucket);
    byKey.set(key, bucket);
    return bucket;
  }

  for (const item of items) {
    const id = item.estimateSectionId ?? null;
    const named = (item.estimateSectionName || "").trim();
    const bySectionId = id != null ? byId.get(id) : undefined;
    const bySectionName = !bySectionId && named
      ? ordered.find((section) => sectionNameKey(section.name) === sectionNameKey(named))
      : undefined;
    const section = bySectionId ?? bySectionName;
    const name = (section?.name || named).trim();
    if (!name) continue;
    const key = section ? `id:${section.id}` : `name:${sectionNameKey(name)}`;
    const bucket = take(name, (section?.description || "").trim(), section?.sortOrder ?? 1_000_000, key, section?.id);
    bucket.items.push(item);
  }

  return buckets
    .filter((bucket) => bucket.items.length > 0)
    .sort((a, b) => a.sort - b.sort || a.seq - b.seq)
    .map((bucket) => ({
      name: bucket.name,
      description: bucket.description,
      amount: sectionSummary(bucket.items).amount,
      ...(bucket.sectionId != null ? { sectionId: bucket.sectionId } : {}),
    }));
}

export type PurchasableLine = {
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  unitCost: number;
  section: string;
};

/** One job-material row per estimate line that purchasing can take. Qty must be above zero. */
export function purchasableLines(items: readonly SectionLine[]): PurchasableLine[] {
  const out: PurchasableLine[] = [];
  for (const item of items) {
    const description = (item.description || "").trim();
    const qty = Number(item.qty) || 0;
    if (!description || !(qty > 0)) continue;
    out.push({
      partNumber: (item.partNumber || "").trim().slice(0, 80),
      description: description.slice(0, 300),
      qty,
      unit: (item.unit || "ea").trim().slice(0, 20) || "ea",
      unitCost: Number(item.unitCost) || 0,
      section: sectionKey(item, []).slice(0, 80),
    });
  }
  return out;
}
