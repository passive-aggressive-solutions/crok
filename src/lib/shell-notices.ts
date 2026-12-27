/**
 * Header notices: the timesheet reminder, the system patch line, and scheduled banners.
 * The patch line is not limited to timesheet hours. One message stays put.
 * Several messages flip, or stack when motion should stay still.
 */
import { LAB_GPU_NOTICE } from "./lab-gpu-core.ts";
import { PATCH_NOTICE_TEXT } from "./patch-notice-core.ts";

export const TIMESHEET_NOTICE_TEXT = "Please submit your time";
export const LAB_GPU_NOTICE_TEXT = LAB_GPU_NOTICE;
/** Device-local weekday window for the timesheet line. 3:00 PM inclusive, 6:00 PM exclusive. */
export const TIMESHEET_NOTICE_START_HOUR = 15;
export const TIMESHEET_NOTICE_END_HOUR = 18;
export const NOTICE_ROTATE_MS = 5_000;
export const SHELL_NOTICE_POLL_MS = 60_000;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const TIME_ENTERED_SQL = `
select 1 as hit
from time_segments
where user_id = $1 and work_date = $2::date
limit 1
`;

export type ShellBanner = {
  id: number;
  message: string;
  severity: "info" | "warning" | "critical";
};

export type ShellNotice = {
  id: string;
  text: string;
  tone: "info" | "warning" | "critical";
  kind: "timesheet" | "patch" | "banner" | "lab";
  bannerId?: number;
};

export type ShellNoticePayload = {
  patch: { on: boolean; message: string; expiresAt: string | null };
  timesheetEntered: boolean | null;
  labGpu: boolean;
};

type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

/** Weekdays, on the device clock. No time zone option, so the browser hour is the one that counts. */
export function inTimesheetHours(now: Date): boolean {
  const day = now.getDay();
  if (day === 0 || day === 6) return false;
  const hour = now.getHours();
  return hour >= TIMESHEET_NOTICE_START_HOUR && hour < TIMESHEET_NOTICE_END_HOUR;
}

export function shellNoticeItems(input: {
  timesheetOn: boolean;
  patchOn: boolean;
  banners: ShellBanner[];
  labGpuOn?: boolean;
}): ShellNotice[] {
  const items: ShellNotice[] = [];
  if (input.labGpuOn) {
    items.push({ id: "lab-gpu", text: LAB_GPU_NOTICE_TEXT, tone: "warning", kind: "lab" });
  }
  if (input.patchOn) {
    items.push({ id: "patch", text: PATCH_NOTICE_TEXT, tone: "warning", kind: "patch" });
  }
  const scheduled = new Set(input.banners.map((banner) => banner.message));
  if (input.timesheetOn && !scheduled.has(TIMESHEET_NOTICE_TEXT)) {
    items.push({ id: "timesheet", text: TIMESHEET_NOTICE_TEXT, tone: "warning", kind: "timesheet" });
  }
  for (const banner of input.banners) {
    items.push({
      id: `banner-${banner.id}`,
      text: banner.message,
      tone: banner.severity,
      kind: "banner",
      bannerId: banner.id,
    });
  }
  return items;
}

/** Indexes to paint. One message, or reduced motion, paints every line. A flip paints one. */
export function visibleNoticeIndexes(length: number, index: number, reducedMotion: boolean): number[] {
  if (length <= 0) return [];
  if (length === 1 || reducedMotion) return Array.from({ length }, (_, i) => i);
  const i = ((index % length) + length) % length;
  return [i];
}

export function noticeMode(length: number, reducedMotion: boolean): "empty" | "static" | "stack" | "flip" {
  if (length <= 0) return "empty";
  if (length === 1) return "static";
  if (reducedMotion) return "stack";
  return "flip";
}

/** Hold the current line while the pointer is over the bar. */
export function stepNoticeIndex(index: number, length: number, paused: boolean): number {
  if (paused || length <= 1) return index;
  return index + 1;
}

export function shellNoticePayload(
  patch: { on: boolean; expiresAt: string | null },
  timesheetEntered: boolean | null,
  labGpuOn = false,
): ShellNoticePayload {
  return {
    patch: {
      on: patch.on,
      message: PATCH_NOTICE_TEXT,
      expiresAt: patch.on ? patch.expiresAt : null,
    },
    timesheetEntered,
    labGpu: labGpuOn,
  };
}

export async function timeEnteredOn(q: Query, userId: string, day: string): Promise<boolean | null> {
  if (!DAY.test(day)) return null;
  try {
    const rows = await q<{ hit: number }>(TIME_ENTERED_SQL, [userId, day]);
    return rows.length > 0;
  } catch {
    return null;
  }
}

export async function fetchShellNotices(day: string): Promise<ShellNoticePayload> {
  const res = await fetch(`/api/shell-notices?day=${encodeURIComponent(day)}`, {
    credentials: "same-origin",
    cache: "no-store",
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error("notices unavailable");
  return (await res.json()) as ShellNoticePayload;
}
