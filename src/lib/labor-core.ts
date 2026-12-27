/**
 * Labor & Resources math and role rules. Pure: no database, no clock of its own.
 * Dates are civil YYYY-MM-DD. Weekday is Monday = 1 … Sunday = 7, from the
 * calendar date, so a server in UTC and a laptop in another zone agree.
 * The screen passes "today" from the device clock. Weekends are not capacity
 * unless the shop's weekday list says so. Holidays are not subtracted yet.
 *
 * Assignments are people in v1. resource_kind stays on the row so equipment
 * and vehicles can be added as kinds without a new assignment table.
 */

import { cvdPtoColor, cvdScheduleColor } from "./theme-cvd.ts";

export const PERSON_KIND = "person";

export const LABOR_VIEW_ONLY =
  "You can view labor, but only an owner, admin, project manager, or supervisor can change assignments.";
export const LABOR_CAPACITY_ONLY = "Only an owner or admin can change labor capacity.";
export const LABOR_PERSON_SHOP = "That person is not on this shop.";
export const LABOR_CODE_JOB = "That cost code is not on this job.";
export const LABOR_CODE_ARCHIVED = "That cost code is archived. Pick an active code.";
export const LABOR_DUPLICATE = "That person is already on this job for those dates.";
export const LABOR_DATES = "End date is before the start date.";
export const LABOR_PCT = "Allocation is a whole percent from 1 to 100.";
export const LABOR_GONE = "That assignment is not on this shop.";
export const LABOR_RANGE = "That window is too long.";
export const LABOR_NOTE = "The note is too long.";
export const LABOR_DAYS = "Pick at least one work day.";

export type Capacity = { dayHours: number; weekdays: number[] };

export const DEFAULT_CAPACITY: Capacity = { dayHours: 8, weekdays: [1, 2, 3, 4, 5] };

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export type LaborCaller = { role: string; isOwner?: boolean; isDeveloper?: boolean };

export function normalizeRole(role: string): string {
  return role.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/** Owner, Admin, Project Manager, and Supervisor. A shop owner or developer seat counts too. */
export function canEditLabor(me: LaborCaller): boolean {
  if (me.isOwner || me.isDeveloper) return true;
  const r = normalizeRole(me.role);
  if (r === "owner" || r === "admin" || r === "supervisor" || r === "pm") return true;
  return /^project_?manager/.test(r);
}

/** Shop capacity is a shop setting. Owners and admins change it. */
export function canEditLaborCapacity(me: LaborCaller): boolean {
  if (me.isOwner) return true;
  const r = normalizeRole(me.role);
  return r === "owner" || r === "admin";
}

export function localToday(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function isIsoDate(value: string): boolean {
  if (!ISO.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  return utc.getUTCFullYear() === y && utc.getUTCMonth() === m - 1 && utc.getUTCDate() === d;
}

export function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + n));
  return utc.toISOString().slice(0, 10);
}

/** Monday = 1 … Sunday = 7. */
export function isoWeekday(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return day === 0 ? 7 : day;
}

export function mondayOf(iso: string): string {
  return addDays(iso, 1 - isoWeekday(iso));
}

/** Week lengths the board already offered, shortest to longest. */
export const LABOR_WEEK_OPTIONS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;
export type LaborWeeks = (typeof LABOR_WEEK_OPTIONS)[number];
/** Month lengths added beside the week choices. */
export const LABOR_RANGES = [3, 6, 9, 12] as const;
export type LaborRange = (typeof LABOR_RANGES)[number];
/** The board opens on 4 weeks. The heat map opens on 12 weeks. A saved choice replaces both. */
export const BOARD_DEFAULT_WEEKS: LaborWeeks = 4;
export const UTIL_DEFAULT_WEEKS: LaborWeeks = 12;
/** This device remembers the last choice. It is not a shop setting. */
export const LABOR_RANGE_KEY = "crok.labor.range";

export type LaborView = { unit: "week"; weeks: LaborWeeks } | { unit: "month"; months: LaborRange };

export function isLaborWeeks(n: number): n is LaborWeeks {
  return (LABOR_WEEK_OPTIONS as readonly number[]).includes(n);
}

export function boardDefaultView(): LaborView {
  return { unit: "week", weeks: BOARD_DEFAULT_WEEKS };
}

export function utilDefaultView(): LaborView {
  return { unit: "week", weeks: UTIL_DEFAULT_WEEKS };
}

export function sameLaborView(a: LaborView, b: LaborView): boolean {
  if (a.unit === "week" && b.unit === "week") return a.weeks === b.weeks;
  if (a.unit === "month" && b.unit === "month") return a.months === b.months;
  return false;
}

export function laborViewKey(view: LaborView): string {
  return view.unit === "week" ? `${view.weeks}w` : `${view.months}m`;
}

export function laborViewLabel(view: LaborView): string {
  return view.unit === "week" ? `${view.weeks} weeks` : `${view.months} months`;
}

/** Stored choice such as "4w" or "12m". Null when nothing valid is saved. */
export function parseLaborView(raw: unknown): LaborView | null {
  const match = /^(\d{1,2})\s*([wm])/.exec(String(raw ?? "").trim().toLowerCase());
  if (!match) return null;
  const n = Number(match[1]);
  if (match[2] === "w") return isLaborWeeks(n) ? { unit: "week", weeks: n } : null;
  return (LABOR_RANGES as readonly number[]).includes(n) ? { unit: "month", months: n as LaborRange } : null;
}

/** Weeks or months, never both. Missing fields keep the heat map's 12-week default. */
export function laborViewFrom(input: { weeks?: number | null; months?: number | null }): LaborView {
  const weeks = input.weeks ?? null;
  const months = input.months ?? null;
  if (weeks != null && months != null) throw new Error("Pick weeks or months.");
  if (months != null) {
    if (!(LABOR_RANGES as readonly number[]).includes(months)) throw new Error("Pick 3, 6, 9, or 12 months.");
    return { unit: "month", months: months as LaborRange };
  }
  if (weeks != null) {
    if (!isLaborWeeks(weeks)) throw new Error("Pick 2 to 12 weeks.");
    return { unit: "week", weeks };
  }
  return utilDefaultView();
}

/** The window the board or the heat map shows. Week ranges start on Monday. */
export function viewWindow(anchor: string, view: LaborView): { start: string; end: string } {
  if (view.unit === "week") {
    const start = mondayOf(anchor);
    return { start, end: addDays(start, view.weeks * 7 - 1) };
  }
  return laborWindow(anchor, view.months);
}

/** Heat-map columns. A week range stays one cell per week. Three months is weeks. Longer ranges are months. */
export function heatGrain(view: LaborView): "week" | "month" {
  if (view.unit === "week") return "week";
  return laborGrain(view.months);
}

/** Three months stays in weeks. Six, nine, and twelve months are one column per month. */
export function laborGrain(months: LaborRange): "week" | "month" {
  return months === 3 ? "week" : "month";
}

export function monthStart(iso: string): string {
  return `${iso.slice(0, 8)}01`;
}

/** Add calendar months, clamping the day so Jan 31 plus one month is Feb 28 or 29. */
export function addMonths(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const total = m - 1 + n;
  const year = y + Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(d, last);
  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
}

export function monthEnd(iso: string): string {
  return addDays(addMonths(monthStart(iso), 1), -1);
}

/** Inclusive window of `months` calendar months, starting the month that contains `anchor`. */
export function laborWindow(anchor: string, months: LaborRange): { start: string; end: string } {
  const start = monthStart(anchor);
  const end = monthEnd(addMonths(start, months - 1));
  return { start, end };
}

export function shiftLaborAnchor(anchor: string, deltaMonths: number): string {
  return addMonths(monthStart(anchor), deltaMonths);
}

export function parseWeekdays(raw: string | null | undefined): number[] {
  const nums = String(raw ?? "")
    .split(/[^0-9]+/)
    .map((part) => Number(part))
    .filter((n) => n >= 1 && n <= 7);
  const uniq = [...new Set(nums)].sort((a, b) => a - b);
  return uniq.length ? uniq : [...DEFAULT_CAPACITY.weekdays];
}

export function weekdaysText(days: readonly number[]): string {
  return [...new Set(days.filter((n) => n >= 1 && n <= 7))].sort((a, b) => a - b).join(",");
}

export function parseDayHours(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
  if (!Number.isFinite(n) || n <= 0 || n > 24) return DEFAULT_CAPACITY.dayHours;
  return Math.round(n * 100) / 100;
}

export function assertRange(start: string, end: string, maxDays = 400): void {
  if (!isIsoDate(start) || !isIsoDate(end)) throw new Error("Use a real date.");
  if (end < start) throw new Error(LABOR_DATES);
  let days = 1;
  for (let d = start; d < end; d = addDays(d, 1)) {
    days += 1;
    if (days > maxDays) throw new Error(LABOR_RANGE);
  }
}

export function parseAllocation(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
  if (!Number.isInteger(n) || n < 1 || n > 100) throw new Error(LABOR_PCT);
  return n;
}

export function parseNote(raw: unknown): string {
  const note = String(raw ?? "").trim();
  if (note.length > 500) throw new Error(LABOR_NOTE);
  return note;
}

export function isWorkday(iso: string, cap: Capacity): boolean {
  return cap.weekdays.includes(isoWeekday(iso));
}

/** Shared lists. Callers iterate them and do not mutate them. */
const workdayCache = new Map<string, string[]>();

export function workdaysIn(start: string, end: string, cap: Capacity): string[] {
  const key = `${start}|${end}|${cap.weekdays.join(",")}`;
  const hit = workdayCache.get(key);
  if (hit) return hit;
  const out: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) {
    if (isWorkday(d, cap)) out.push(d);
  }
  if (workdayCache.size >= 64) workdayCache.clear();
  workdayCache.set(key, out);
  return out;
}

export type LaborPerson = {
  employeeId: number;
  userId: string | null;
  name: string;
  role: string;
  roleLabel: string;
  title: string;
};

export type LaborSpan = {
  id: number;
  employeeId: number;
  fieldJobId: number;
  jobNumber: string;
  jobName: string;
  costCodeId: number | null;
  costCode: string;
  /** False when the code was archived after it was saved. Active codes are true. */
  costCodeActive: boolean;
  start: string;
  end: string;
  allocationPct: number;
  note: string;
  isTest: boolean;
  /** Approved vacation. Drawn black, and left out of job hours. */
  pto?: boolean;
};

export function roleKey(role: string): string {
  return normalizeRole(role);
}

/** Title (trade) when the person has one, otherwise the role. */
export function crewKey(person: Pick<LaborPerson, "role" | "title">): string {
  const title = person.title.trim();
  if (title) return `title:${title.toLowerCase()}`;
  return `role:${roleKey(person.role)}`;
}

export function crewLabel(person: Pick<LaborPerson, "role" | "roleLabel" | "title">): string {
  const title = person.title.trim();
  return title || person.roleLabel || person.role;
}

export function peopleForBoard<T extends LaborPerson>(
  people: readonly T[],
  crew: string | null,
  viewerEmployeeId: number | null,
): T[] {
  if (!crew) return [...people];
  return people.filter((p) => crewKey(p) === crew || (viewerEmployeeId != null && p.employeeId === viewerEmployeeId));
}

/** Inclusive civil dates. Sharing one day counts as an overlap. */
export function rangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

/**
 * Same person and same job with overlapping dates. A different job is not a
 * duplicate. The row being edited is ignored.
 */
export function duplicateAssignment(
  spans: readonly Pick<LaborSpan, "id" | "employeeId" | "fieldJobId" | "start" | "end">[],
  input: { id?: number | null; employeeId: number; fieldJobId: number; start: string; end: string },
): boolean {
  return spans.some(
    (span) =>
      span.id !== input.id &&
      span.employeeId === input.employeeId &&
      span.fieldJobId === input.fieldJobId &&
      rangesOverlap(span.start, span.end, input.start, input.end),
  );
}

/** Heat-map role column plus one cell per week. Cells stay at least 40px. */
export const HEAT_ROLE_MIN_PX = 112;
export const HEAT_CELL_MIN_PX = 40;

export function heatGridMinWidth(weeks: number): number {
  const count = Number.isFinite(weeks) && weeks > 0 ? Math.floor(weeks) : 0;
  return HEAT_ROLE_MIN_PX + count * HEAT_CELL_MIN_PX;
}

export function allocationOnDay(spans: readonly Pick<LaborSpan, "employeeId" | "start" | "end" | "allocationPct" | "pto">[], employeeId: number, iso: string): number {
  let pct = 0;
  for (const span of spans) {
    if (span.pto) continue;
    if (span.employeeId !== employeeId) continue;
    if (span.start <= iso && iso <= span.end) pct += span.allocationPct;
  }
  return pct;
}

export function dayOver(spans: readonly Pick<LaborSpan, "employeeId" | "start" | "end" | "allocationPct">[], employeeId: number, iso: string): boolean {
  return allocationOnDay(spans, employeeId, iso) > 100;
}

export function roundHours(n: number): number {
  return Math.round(n * 100) / 100;
}

export function roundPct(n: number): number {
  return Math.round(n * 10) / 10;
}

export function personLoad(
  spans: readonly Pick<LaborSpan, "employeeId" | "start" | "end" | "allocationPct" | "fieldJobId" | "pto">[],
  employeeId: number,
  start: string,
  end: string,
  cap: Capacity,
  fieldJobId?: number,
): { hours: number; available: number; pct: number } {
  const days = workdaysIn(start, end, cap);
  const available = days.length * cap.dayHours;
  let hours = 0;
  for (const day of days) {
    let pct = 0;
    for (const span of spans) {
      if (span.pto) continue;
      if (span.employeeId !== employeeId) continue;
      if (fieldJobId != null && span.fieldJobId !== fieldJobId) continue;
      if (span.start <= day && day <= span.end) pct += span.allocationPct;
    }
    hours += (pct / 100) * cap.dayHours;
  }
  return {
    hours: roundHours(hours),
    available: roundHours(available),
    pct: available > 0 ? roundPct((hours / available) * 100) : 0,
  };
}

export type UtilWeek = { start: string; end: string };
export type UtilCell = { crew: string; label: string; weekStart: string; assignedHours: number; availableHours: number; pct: number };
export type UtilPersonWeek = { weekStart: string; pct: number; hours: number; jobs: string[] };
export type UtilPerson = {
  employeeId: number;
  name: string;
  crew: string;
  label: string;
  thisPct: number;
  nextPct: number;
  /** Load across the selected weeks or months. The bench uses this, not this week alone. */
  rangePct: number;
  bench: boolean;
  weeks: UtilPersonWeek[];
};
export type UtilModel = {
  view: LaborView;
  grain: "week" | "month";
  thisPct: number | null;
  nextPct: number | null;
  weeks: UtilWeek[];
  cells: UtilCell[];
  people: UtilPerson[];
  bench: UtilPerson[];
};

/** One list per person, so a shop-wide scan is not repeated for every day. */
function spansByEmployee<T extends { employeeId: number }>(spans: readonly T[]): Map<number, T[]> {
  const by = new Map<number, T[]>();
  for (const span of spans) {
    const list = by.get(span.employeeId);
    if (list) list.push(span);
    else by.set(span.employeeId, [span]);
  }
  return by;
}

function jobsOn(spans: readonly LaborSpan[], employeeId: number, start: string, end: string): string[] {
  const names: string[] = [];
  for (const span of spans) {
    if (span.pto) continue;
    if (span.employeeId !== employeeId) continue;
    if (span.end < start || span.start > end) continue;
    const label = `${span.jobNumber} ${span.jobName}`.trim();
    if (!names.includes(label)) names.push(label);
  }
  return names;
}

/**
 * Company percent for this week and next week, plus a heat map for the selected
 * range. With no range, that is the next 12 weeks. Week ranges stay weekly.
 * Three months is weekly. Six, nine, and twelve months are calendar months.
 * Bench is under 50% across that whole range.
 */
export function buildUtilization(
  people: readonly LaborPerson[],
  spans: readonly LaborSpan[],
  today: string,
  cap: Capacity,
  view: LaborView = utilDefaultView(),
): UtilModel {
  const grain = heatGrain(view);
  const window = viewWindow(today, view);
  const weeks: UtilWeek[] = boardColumns(window.start, window.end, grain);
  const thisStart = mondayOf(today);
  const nextStart = addDays(thisStart, 7);
  const byEmployee = spansByEmployee(spans);
  const load = (employeeId: number, start: string, end: string) =>
    personLoad(byEmployee.get(employeeId) ?? [], employeeId, start, end, cap);

  const company = (start: string, end: string) => {
    if (!people.length) return null;
    let hours = 0;
    for (const person of people) hours += load(person.employeeId, start, end).hours;
    const available = people.length * workdaysIn(start, end, cap).length * cap.dayHours;
    if (available <= 0) return 0;
    return roundPct((hours / available) * 100);
  };

  const crews = new Map<string, { label: string; people: LaborPerson[] }>();
  for (const person of people) {
    const key = crewKey(person);
    const cur = crews.get(key) ?? { label: crewLabel(person), people: [] };
    cur.people.push(person);
    crews.set(key, cur);
  }
  const crewOrder = [...crews.entries()].sort((a, b) => a[1].label.localeCompare(b[1].label));

  const cells: UtilCell[] = [];
  for (const [crew, group] of crewOrder) {
    for (const week of weeks) {
      let hours = 0;
      for (const person of group.people) hours += load(person.employeeId, week.start, week.end).hours;
      const available = group.people.length * workdaysIn(week.start, week.end, cap).length * cap.dayHours;
      cells.push({
        crew,
        label: group.label,
        weekStart: week.start,
        assignedHours: roundHours(hours),
        availableHours: roundHours(available),
        pct: available > 0 ? roundPct((hours / available) * 100) : 0,
      });
    }
  }

  const detail: UtilPerson[] = people.map((person) => {
    const mine = byEmployee.get(person.employeeId) ?? [];
    const thisLoad = load(person.employeeId, thisStart, addDays(thisStart, 6));
    const nextLoad = load(person.employeeId, nextStart, addDays(nextStart, 6));
    const rangeLoad = load(person.employeeId, window.start, window.end);
    return {
      employeeId: person.employeeId,
      name: person.name,
      crew: crewKey(person),
      label: crewLabel(person),
      thisPct: thisLoad.pct,
      nextPct: nextLoad.pct,
      rangePct: rangeLoad.pct,
      bench: rangeLoad.pct < 50,
      weeks: weeks.map((week) => {
        const cell = load(person.employeeId, week.start, week.end);
        return {
          weekStart: week.start,
          pct: cell.pct,
          hours: cell.hours,
          jobs: jobsOn(mine, person.employeeId, week.start, week.end),
        };
      }),
    };
  });
  detail.sort((a, b) => a.name.localeCompare(b.name));
  const bench = detail.filter((p) => p.bench).sort((a, b) => a.rangePct - b.rangePct || a.name.localeCompare(b.name));

  return {
    view,
    grain,
    thisPct: company(thisStart, addDays(thisStart, 6)),
    nextPct: company(nextStart, addDays(nextStart, 6)),
    weeks,
    cells,
    people: detail,
    bench,
  };
}

export type HeatTone = "empty" | "low" | "ok" | "full" | "over";

export function heatTone(pct: number): HeatTone {
  if (pct <= 0) return "empty";
  if (pct < 50) return "low";
  if (pct < 80) return "ok";
  if (pct <= 100) return "full";
  return "over";
}

export type ClockRow = { userId: string; fieldJobId: number | null; workDate: string; hours: number };

export type VarianceRow = {
  key: string;
  label: string;
  planned: number;
  actual: number;
  variance: number;
  bookedNotClocked: boolean;
  clockedNotBooked: boolean;
};

function flagRow(key: string, label: string, planned: number, actual: number): VarianceRow {
  const p = roundHours(planned);
  const a = roundHours(actual);
  return {
    key,
    label,
    planned: p,
    actual: a,
    variance: roundHours(a - p),
    bookedNotClocked: p > 0.05 && a <= 0.05,
    clockedNotBooked: a > 0.05 && p <= 0.05,
  };
}

export type VarianceJob = { id: number; number: string; name: string };

/**
 * Planned hours are allocation on shop workdays. Actual hours are time_segments
 * in the range, including weekends, joined on the person's user id and the job.
 */
export function buildVariance(
  people: readonly LaborPerson[],
  spans: readonly LaborSpan[],
  clocks: readonly ClockRow[],
  jobs: readonly VarianceJob[],
  start: string,
  end: string,
  cap: Capacity,
): { people: VarianceRow[]; jobs: VarianceRow[] } {
  const inRange = (iso: string) => iso >= start && iso <= end;
  const byUser = new Map<string, LaborPerson>();
  for (const person of people) {
    if (person.userId) byUser.set(person.userId, person);
  }
  const byEmployee = spansByEmployee(spans);
  const clocksForUser = new Map<string, ClockRow[]>();
  const clocksForJob = new Map<number, ClockRow[]>();
  for (const clock of clocks) {
    if (!inRange(clock.workDate)) continue;
    const forUser = clocksForUser.get(clock.userId);
    if (forUser) forUser.push(clock);
    else clocksForUser.set(clock.userId, [clock]);
    if (clock.fieldJobId == null) continue;
    const forJob = clocksForJob.get(clock.fieldJobId);
    if (forJob) forJob.push(clock);
    else clocksForJob.set(clock.fieldJobId, [clock]);
  }

  const personRows: VarianceRow[] = [];
  const plannedByJob = new Map<number, number>();
  for (const person of people) {
    const mine = byEmployee.get(person.employeeId) ?? [];
    const planned = personLoad(mine, person.employeeId, start, end, cap).hours;
    let actual = 0;
    if (person.userId) {
      for (const clock of clocksForUser.get(person.userId) ?? []) actual += Number(clock.hours) || 0;
    }
    if (planned > 0.05 || actual > 0.05) personRows.push(flagRow(`p:${person.employeeId}`, person.name, planned, actual));
    const seenJobs = new Set<number>();
    for (const span of mine) {
      if (span.pto || span.end < start || span.start > end) continue;
      seenJobs.add(span.fieldJobId);
    }
    for (const id of seenJobs) {
      const hours = personLoad(mine, person.employeeId, start, end, cap, id).hours;
      plannedByJob.set(id, (plannedByJob.get(id) ?? 0) + hours);
    }
  }
  personRows.sort((a, b) => a.label.localeCompare(b.label));

  const jobIds = new Set<number>(jobs.map((job) => job.id));
  for (const id of plannedByJob.keys()) jobIds.add(id);
  for (const id of clocksForJob.keys()) jobIds.add(id);

  const jobRows: VarianceRow[] = [];
  for (const id of jobIds) {
    const job = jobs.find((row) => row.id === id);
    const label = job ? `${job.number} ${job.name}`.trim() : `Job ${id}`;
    const planned = plannedByJob.get(id) ?? 0;
    let actual = 0;
    for (const clock of clocksForJob.get(id) ?? []) {
      if (!byUser.has(clock.userId)) continue;
      actual += Number(clock.hours) || 0;
    }
    if (planned <= 0.05 && actual <= 0.05) continue;
    jobRows.push(flagRow(`j:${id}`, label, planned, actual));
  }
  jobRows.sort((a, b) => a.label.localeCompare(b.label));
  return { people: personRows, jobs: jobRows };
}

const JOB_COLORS = ["#b4532a", "#2f6f8f", "#3d6b4f", "#6b4a7a", "#8a5a2a", "#3d5c6b", "#8a3d4a", "#4a6b3d", "#6b5a3d", "#3a4a8a"];

/** Approved PTO is the only black bar on the labor board. */
export const PTO_BAR_COLOR = "#000000";

/** Each channel at or under this is black or near-black, so it cannot be a job color. */
const NEAR_BLACK = 48;

export function isNearBlack(hex: string): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return false;
  const n = Number.parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return r <= NEAR_BLACK && g <= NEAR_BLACK && b <= NEAR_BLACK;
}

export function jobColor(id: number, colorBlind = false): string {
  if (colorBlind) return cvdScheduleColor(id);
  const raw = JOB_COLORS[Math.abs(Math.trunc(id)) % JOB_COLORS.length] ?? JOB_COLORS[0];
  if (!isNearBlack(raw)) return raw;
  return JOB_COLORS.find((color) => !isNearBlack(color)) ?? "#3a4a8a";
}

export function barColor(bar: { pto?: boolean; fieldJobId: number }, colorBlind = false): string {
  if (bar.pto) return colorBlind ? cvdPtoColor() : PTO_BAR_COLOR;
  const color = jobColor(bar.fieldJobId, colorBlind);
  if (!isNearBlack(color)) return color;
  return colorBlind ? cvdScheduleColor(bar.fieldJobId + 1) : "#3a4a8a";
}

export type BoardColumn = { start: string; end: string };
export type BoardGrain = "day" | "week" | "month";

export function boardColumns(start: string, end: string, grain: BoardGrain): BoardColumn[] {
  if (grain === "day") {
    const out: BoardColumn[] = [];
    for (let d = start; d <= end; d = addDays(d, 1)) out.push({ start: d, end: d });
    return out;
  }
  const out: BoardColumn[] = [];
  let d = start;
  while (d <= end) {
    const bucketEnd = grain === "month" ? monthEnd(d) : addDays(mondayOf(d), 6);
    const colEnd = bucketEnd < end ? bucketEnd : end;
    out.push({ start: d, end: colEnd });
    d = addDays(colEnd, 1);
  }
  return out;
}

export type BoardBar = {
  id: number;
  employeeId: number;
  fieldJobId: number;
  jobNumber: string;
  jobName: string;
  start: string;
  end: string;
  allocationPct: number;
  lane: number;
  startCol: number;
  span: number;
  pto?: boolean;
};

/** Clip assignments to the window and stack overlaps on lanes. No dragging. */
export function layoutBars(spans: readonly LaborSpan[], columns: readonly BoardColumn[], jobId: number | null): BoardBar[] {
  if (!columns.length) return [];
  const windowStart = columns[0].start;
  const windowEnd = columns[columns.length - 1].end;
  const clipped: Omit<BoardBar, "lane" | "startCol" | "span">[] = [];
  for (const span of spans) {
    if (jobId != null && span.fieldJobId !== jobId && !span.pto) continue;
    if (span.end < windowStart || span.start > windowEnd) continue;
    clipped.push({
      id: span.id,
      employeeId: span.employeeId,
      fieldJobId: span.fieldJobId,
      jobNumber: span.jobNumber,
      jobName: span.jobName,
      start: span.start < windowStart ? windowStart : span.start,
      end: span.end > windowEnd ? windowEnd : span.end,
      allocationPct: span.allocationPct,
      pto: span.pto === true,
    });
  }
  const byPerson = new Map<number, typeof clipped>();
  for (const bar of clipped) {
    const list = byPerson.get(bar.employeeId) ?? [];
    list.push(bar);
    byPerson.set(bar.employeeId, list);
  }
  const out: BoardBar[] = [];
  for (const list of byPerson.values()) {
    list.sort((a, b) => a.start.localeCompare(b.start) || a.id - b.id);
    const laneEnd: string[] = [];
    for (const bar of list) {
      let lane = laneEnd.findIndex((end) => end < bar.start);
      if (lane < 0) {
        lane = laneEnd.length;
        laneEnd.push(bar.end);
      } else {
        laneEnd[lane] = bar.end;
      }
      let startCol = columns.findIndex((col) => col.end >= bar.start && col.start <= bar.end);
      if (startCol < 0) startCol = 0;
      let endCol = startCol;
      for (let i = startCol; i < columns.length; i++) {
        if (columns[i].start <= bar.end && columns[i].end >= bar.start) endCol = i;
      }
      out.push({ ...bar, lane, startCol, span: endCol - startCol + 1 });
    }
  }
  return out;
}

export function columnOver(
  spans: readonly Pick<LaborSpan, "employeeId" | "start" | "end" | "allocationPct">[],
  employeeId: number,
  col: BoardColumn,
): boolean {
  for (let d = col.start; d <= col.end; d = addDays(d, 1)) {
    if (dayOver(spans, employeeId, d)) return true;
  }
  return false;
}

export function formatPct(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const r = roundPct(n);
  return Number.isInteger(r) ? `${r}%` : `${r.toFixed(1)}%`;
}

export function formatHours(n: number): string {
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

/** Device calendar label. `iso` is a civil date, read in local time. */
export function formatDay(iso: string, opts: Intl.DateTimeFormatOptions): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, opts);
}

const WEEKDAY_NAME = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function weekdayName(n: number): string {
  return WEEKDAY_NAME[n] ?? "";
}
