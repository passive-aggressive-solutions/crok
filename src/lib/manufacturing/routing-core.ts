/**
 * Routing templates, the traveler sheet, and the optional time-step pick.
 * Payroll math does not live here.
 */
import { placeDestructiveLast } from "../ui/context-menu.ts";

export const ROUTING_DISCIPLINES = ["mechanical", "electrical", "environmental", "controls"] as const;
export type RoutingDiscipline = (typeof ROUTING_DISCIPLINES)[number];

export const ROUTING_STEP_STATUSES = ["open", "in_progress", "done", "hold"] as const;
export type RoutingStepStatus = (typeof ROUTING_STEP_STATUSES)[number];

export const SIGN_OFF_BOXES = ["Operator", "Date", "QC"] as const;

const RANK = { none: 0, view: 1, edit: 2, admin: 3 } as const;

export function isRoutingDiscipline(value: string): value is RoutingDiscipline {
  return (ROUTING_DISCIPLINES as readonly string[]).includes(value);
}

export function isRoutingStepStatus(value: string): value is RoutingStepStatus {
  return (ROUTING_STEP_STATUSES as readonly string[]).includes(value);
}

export function routingLevelAllows(level: string, need: "view" | "edit"): boolean {
  const rank = RANK[level as keyof typeof RANK] ?? 0;
  return rank >= RANK[need];
}

export function cleanTemplateName(raw: string): string {
  return String(raw ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
}

export type TemplateStepDraft = { title: string; detail: string };

export type TemplateDraft = {
  discipline: string;
  name: string;
  steps: TemplateStepDraft[];
};

export function templateBlock(draft: TemplateDraft): string | null {
  if (!isRoutingDiscipline(draft.discipline)) return "Pick mechanical, electrical, environmental, or controls.";
  const name = cleanTemplateName(draft.name);
  if (!name) return "Name the template.";
  if (!draft.steps.length) return "Add at least one step.";
  if (draft.steps.length > 40) return "A template holds 40 steps.";
  for (const step of draft.steps) {
    const title = step.title.trim();
    if (!title) return "Every step needs a title.";
    if (title.length > 120) return "A step title is 120 characters.";
    if (step.detail.trim().length > 300) return "A step detail is 300 characters.";
  }
  return null;
}

export type StepMark = { tone: "muted" | "info" | "ok" | "warn"; label: string };

export function stepMark(status: string): StepMark {
  if (status === "done") return { tone: "ok", label: "Done" };
  if (status === "in_progress") return { tone: "info", label: "In progress" };
  if (status === "hold") return { tone: "warn", label: "Hold" };
  return { tone: "muted", label: "Open" };
}

export function routingFolders() {
  return ROUTING_DISCIPLINES.map((code) => ({
    id: code,
    parentId: null as string | null,
    name: code.charAt(0).toUpperCase() + code.slice(1),
  }));
}

export type RoutingMenuItem = { id: "open" | "new" | "import" | "delete" | "delete-all"; label: string; separator?: boolean };

/** Items the level can use. A lower level does not see the rest. */
export function routingMenu(level: string, kind: "folder" | "leaf"): RoutingMenuItem[] {
  const items: RoutingMenuItem[] = [];
  if (kind === "leaf" && routingLevelAllows(level, "view")) items.push({ id: "open", label: "Open" });
  if (!routingLevelAllows(level, "edit")) return items;
  if (kind === "folder") {
    items.push({ id: "new", label: "New template" });
    items.push({ id: "import", label: "Import templates" });
    items.push({ id: "delete-all", label: "Delete templates" });
  } else {
    items.push({ id: "delete", label: "Delete" });
  }
  return placeDestructiveLast(items);
}

export type ImportRow = { discipline: RoutingDiscipline; name: string; title: string; detail: string };

export function parseRoutingImport(text: string): { rows: ImportRow[]; error: string | null } {
  const lines = String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  if (!lines.length) return { rows: [], error: "The file has no steps." };
  if (lines.length > 400) return { rows: [], error: "Import 400 lines at a time." };
  const rows: ImportRow[] = [];
  for (const line of lines) {
    const parts = line.split("|").map((part) => part.trim());
    if (parts.length < 3) return { rows: [], error: "Each line is discipline | name | step | detail." };
    const discipline = parts[0]!.toLowerCase();
    if (!isRoutingDiscipline(discipline)) return { rows: [], error: "Discipline is mechanical, electrical, environmental, or controls." };
    const name = cleanTemplateName(parts[1] ?? "");
    const title = (parts[2] ?? "").trim();
    if (!name || !title) return { rows: [], error: "Each line needs a template name and a step title." };
    if (title.length > 120) return { rows: [], error: "A step title is 120 characters." };
    rows.push({ discipline, name, title, detail: (parts[3] ?? "").trim().slice(0, 300) });
  }
  return { rows, error: null };
}

export function groupImport(rows: readonly ImportRow[]): TemplateDraft[] {
  const map = new Map<string, TemplateDraft>();
  for (const row of rows) {
    const key = `${row.discipline}\n${row.name}`;
    const draft = map.get(key) ?? { discipline: row.discipline, name: row.name, steps: [] };
    draft.steps.push({ title: row.title, detail: row.detail });
    map.set(key, draft);
  }
  return [...map.values()];
}

export type TravelerStep = {
  stepNo: number;
  title: string;
  detail: string;
  status: string;
  tone: StepMark["tone"];
  label: string;
};

export type TravelerLine = {
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  pickedQty: number;
};

export type TravelerDoc = {
  number: string;
  title: string;
  discipline: string;
  woType: string;
  jobLabel: string;
  steps: TravelerStep[];
  lines: TravelerLine[];
  signOff: readonly string[];
};

export function travelerDocument(input: {
  number: string | null;
  title: string;
  discipline: string;
  woType: string;
  jobLabel: string;
  steps: { stepNo: number; title: string; detail: string; status: string }[];
  lines: TravelerLine[];
}): TravelerDoc {
  return {
    number: input.number || "Draft",
    title: input.title,
    discipline: input.discipline,
    woType: input.woType === "ul" ? "UL" : "General",
    jobLabel: input.jobLabel || "Stock",
    steps: input.steps.map((step) => {
      const mark = stepMark(step.status);
      return { ...step, tone: mark.tone, label: mark.label };
    }),
    lines: input.lines,
    signOff: SIGN_OFF_BOXES,
  };
}

/** "12:34" is work order 12, step 34. Blank is no pick. */
export function parseRoutingPick(value: string): { workOrderId: number; routingStepId: number } | null {
  const match = /^(\d+):(\d+)$/.exec(value.trim());
  if (!match) return null;
  const workOrderId = Number(match[1]);
  const routingStepId = Number(match[2]);
  if (!Number.isInteger(workOrderId) || !Number.isInteger(routingStepId) || workOrderId < 1 || routingStepId < 1) return null;
  return { workOrderId, routingStepId };
}

/**
 * Fields for one time save.
 * A picked step is sent. Clearing a pick that was touched sends nulls.
 * Leaving the control alone sends nothing, so an existing row keeps its columns.
 */
export function routingSaveFields(
  value: string,
  touched: boolean,
): { workOrderId?: number | null; routingStepId?: number | null } {
  const ids = parseRoutingPick(value);
  if (ids) return ids;
  if (touched) return { workOrderId: null, routingStepId: null };
  return {};
}

export type RoutingLink =
  | { kind: "omit" }
  | { kind: "clear" }
  | { kind: "set"; workOrderId: number; routingStepId: number };

/** Absent fields leave the time row alone. Both null clear the link. Both ids set it. */
export function routingLinkFromInput(input: {
  workOrderId?: number | null;
  routingStepId?: number | null;
}): RoutingLink {
  const wo = input.workOrderId;
  const step = input.routingStepId;
  if (wo === undefined && step === undefined) return { kind: "omit" };
  if (wo === undefined || step === undefined || (wo === null) !== (step === null)) {
    throw new Error("Pick a work order and a step together.");
  }
  if (wo === null || step === null) return { kind: "clear" };
  return { kind: "set", workOrderId: wo, routingStepId: step };
}
