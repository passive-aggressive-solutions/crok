/**
 * Section schedules are internal planning rows. A null section is a general
 * row. The proposal never reads these; accepting a bid copies them onto the job.
 */

export type ScheduleQuery = <T>(text: string, params?: unknown[]) => Promise<T[]>;

export type DatedScheduleRow = {
  id: number;
  name: string;
  startOn: string | null;
  finishOn: string | null;
  estimateSectionId: number | null;
};

export type ScheduleSectionRef = {
  id: number;
  name: string;
  sortOrder: number;
};

export type ScheduleSummary = {
  count: number;
  start: string | null;
  finish: string | null;
};

export type ScheduleGroup = {
  sectionId: number | null;
  name: string;
  rows: DatedScheduleRow[];
};

export type ScheduleBar = {
  id: number;
  name: string;
  group: string;
  start: string;
  finish: string;
  left: number;
  width: number;
};

export type ScheduleChart = {
  start: string;
  finish: string;
  bars: ScheduleBar[];
};

const CIVIL = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Calendar day as YYYY-MM-DD. Anything else is not a date we can place. */
export function civilDate(value: string | null | undefined): string | null {
  if (value == null) return null;
  const text = String(value).trim();
  const match = CIVIL.exec(text);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const stamp = Date.UTC(year, month - 1, day);
  const check = new Date(stamp);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function dayNumber(iso: string): number {
  const [year, month, day] = iso.split("-").map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
}

/** Change orders belong on a job. An estimate keeps changes in revisions. */
export function showChangeOrders(status: string): boolean {
  return status !== "estimate";
}

/** An estimate has nothing to track. A job schedule still records percent complete. */
export function scheduleTracksPercent(status: string): boolean {
  return status !== "estimate";
}

/** Dates for one schedule row. Pass null to leave the stored percent off the screen. */
export function scheduleRowDates(start: string | null, finish: string | null, pct: number | null): string {
  const dates = `${start || "—"} → ${finish || "—"}`;
  return pct == null ? dates : `${dates} · ${pct}%`;
}

/** Earliest start, latest finish, and how many rows there are. Undated rows still count. */
export function scheduleRollupSummary(
  rows: readonly { startOn: string | null; finishOn: string | null }[],
): ScheduleSummary {
  let start: string | null = null;
  let finish: string | null = null;
  for (const row of rows) {
    const rowStart = civilDate(row.startOn);
    const rowFinish = civilDate(row.finishOn);
    if (rowStart && (start == null || rowStart < start)) start = rowStart;
    if (rowFinish && (finish == null || rowFinish > finish)) finish = rowFinish;
  }
  return { count: rows.length, start, finish };
}

export function scheduleSummaryLine(summary: ScheduleSummary): string {
  const count = `${summary.count} ${summary.count === 1 ? "item" : "items"}`;
  if (!summary.start && !summary.finish) {
    return summary.count === 0 ? "No schedule rows" : count;
  }
  return `${summary.start ?? "—"} – ${summary.finish ?? "—"} · ${count}`;
}

/** General rows first, then each section that has rows, in section order. */
export function scheduleGroups(
  rows: readonly DatedScheduleRow[],
  sections: readonly ScheduleSectionRef[],
): ScheduleGroup[] {
  const ordered = [...sections].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  const known = new Map(ordered.map((section) => [section.id, section]));
  const buckets = new Map<number | null, DatedScheduleRow[]>();
  for (const row of rows) {
    const key = row.estimateSectionId != null && known.has(row.estimateSectionId) ? row.estimateSectionId : null;
    const list = buckets.get(key);
    if (list) list.push(row);
    else buckets.set(key, [row]);
  }
  const groups: ScheduleGroup[] = [];
  const general = buckets.get(null);
  if (general?.length) groups.push({ sectionId: null, name: "General", rows: general });
  for (const section of ordered) {
    const list = buckets.get(section.id);
    if (list?.length) groups.push({ sectionId: section.id, name: section.name, rows: list });
  }
  return groups;
}

/**
 * One bar per dated row on one date axis. A row with one date is a single day.
 * Undated rows stay in the list and are not drawn.
 */
export function scheduleChart(
  rows: readonly DatedScheduleRow[],
  sections: readonly ScheduleSectionRef[],
): ScheduleChart | null {
  const dated: { id: number; name: string; group: string; start: string; finish: string }[] = [];
  const ends: string[] = [];
  for (const group of scheduleGroups(rows, sections)) {
    for (const row of group.rows) {
      const start = civilDate(row.startOn);
      const finish = civilDate(row.finishOn);
      const pair = [start, finish].filter((day): day is string => Boolean(day)).sort();
      if (!pair.length) continue;
      const barStart = pair[0]!;
      const barFinish = pair[pair.length - 1]!;
      dated.push({ id: row.id, name: row.name, group: group.name, start: barStart, finish: barFinish });
      ends.push(barStart, barFinish);
    }
  }
  if (!dated.length) return null;
  ends.sort();
  const axisStart = ends[0]!;
  const axisFinish = ends[ends.length - 1]!;
  const span = Math.max(1, dayNumber(axisFinish) - dayNumber(axisStart) + 1);
  return {
    start: axisStart,
    finish: axisFinish,
    bars: dated.map((bar) => {
      const leftDays = dayNumber(bar.start) - dayNumber(axisStart);
      const widthDays = dayNumber(bar.finish) - dayNumber(bar.start) + 1;
      return {
        ...bar,
        left: (leftDays / span) * 100,
        width: (widthDays / span) * 100,
      };
    }),
  };
}

export function barsOverlap(a: { left: number; width: number }, b: { left: number; width: number }): boolean {
  return a.left < b.left + b.width && b.left < a.left + a.width;
}

export async function insertScheduleItem(
  query: ScheduleQuery,
  input: {
    userId: string;
    projectId: number;
    name: string;
    startOn: string | null;
    finishOn: string | null;
    pct: number;
    notes: string;
    estimateSectionId: number | null;
  },
): Promise<void> {
  const name = input.name.trim();
  if (!name) throw new Error("Name the task.");
  const sectionId = input.estimateSectionId;
  if (sectionId != null) {
    const found = await query<{ id: number }>(
      `select id from estimate_sections
        where id = $1 and project_id = $2 and user_id = $3`,
      [sectionId, input.projectId, input.userId],
    );
    if (!found[0]) throw new Error("That section is not on this job.");
  }
  await query(
    `insert into schedule_items
       (user_id, project_id, name, start_on, finish_on, pct, notes, estimate_section_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      input.userId,
      input.projectId,
      name,
      input.startOn,
      input.finishOn,
      input.pct,
      input.notes,
      sectionId,
    ],
  );
}

/** Deletes one row on this shop's job. Another job's id deletes nothing. */
export async function removeScheduleItem(
  query: ScheduleQuery,
  input: { userId: string; projectId: number; id: number },
): Promise<number> {
  const rows = await query<{ id: number }>(
    `delete from schedule_items
      where id = $1 and user_id = $2 and project_id = $3
      returning id`,
    [input.id, input.userId, input.projectId],
  );
  return rows.length;
}

type ScheduleCopyRow = {
  user_id: string;
  name: string;
  start_on: string | null;
  finish_on: string | null;
  pct: number;
  notes: string | null;
  estimate_section_id: number | null;
};

/**
 * Copy every schedule row onto another project. Section ids are remapped
 * through `sectionIds`. A section that was not copied becomes a general row
 * so the new project never points at the source project's section.
 */
export async function copyProjectSchedule(
  query: ScheduleQuery,
  sourceProjectId: number,
  destProjectId: number,
  sectionIds: ReadonlyMap<number, number>,
): Promise<number> {
  const ready = await query<{ t: string | null }>(`select to_regclass('public.schedule_items')::text as t`);
  if (!ready[0]?.t) return 0;
  const cols = await query<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'schedule_items' and column_name = 'estimate_section_id'`,
  );
  if (!cols[0]) {
    const copied = await query<{ id: number }>(
      `insert into schedule_items (user_id, project_id, name, start_on, finish_on, pct, notes)
       select user_id, $2, name, start_on, finish_on, pct, notes
         from schedule_items
        where project_id = $1
        order by id
       returning id`,
      [sourceProjectId, destProjectId],
    );
    return copied.length;
  }
  const rows = await query<ScheduleCopyRow>(
    `select user_id, name, start_on, finish_on, pct, notes, estimate_section_id
       from schedule_items
      where project_id = $1
      order by id`,
    [sourceProjectId],
  );
  for (const row of rows) {
    const raw = row.estimate_section_id == null ? null : Number(row.estimate_section_id);
    const sectionId = raw == null ? null : (sectionIds.get(raw) ?? null);
    await query(
      `insert into schedule_items
         (user_id, project_id, name, start_on, finish_on, pct, notes, estimate_section_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        row.user_id,
        destProjectId,
        row.name,
        row.start_on,
        row.finish_on,
        Number(row.pct) || 0,
        row.notes ?? "",
        sectionId,
      ],
    );
  }
  return rows.length;
}
