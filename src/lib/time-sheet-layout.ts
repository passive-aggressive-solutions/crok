/**
 * Desktop timesheet panels (Jobs, Categories, Start time, This day).
 *
 * Positions are pixels in the content area. The layout is remembered per person
 * in localStorage, the same way the job-list filters are (`time-job-list.ts`).
 * No database column: a view arrangement is not shop data.
 *
 * This day may grow as tall as its entries. Nothing may overlap it or sit in
 * the column under it; that growth lengthens the page. The other panels stay
 * inside the content width and do not overlap each other.
 */

export const TIME_SHEET_PANEL_IDS = ["jobs", "categories", "start", "day"] as const;
export type TimeSheetPanelId = (typeof TIME_SHEET_PANEL_IDS)[number];

export type TimeSheetRect = { x: number; y: number; w: number; h: number };
export type TimeSheetPanel = TimeSheetRect & { pinned: boolean };
export type TimeSheetLayout = Record<TimeSheetPanelId, TimeSheetPanel>;

export const TIME_SHEET_GAP = 16;
export const TIME_SHEET_NUDGE = 8;
export const TIME_SHEET_NUDGE_BIG = 32;

/** Smallest useful box. Start time fits four quarter-hour tiles. This day fits its header. */
export const TIME_SHEET_MIN: Record<TimeSheetPanelId, { w: number; h: number }> = {
  jobs: { w: 200, h: 160 },
  categories: { w: 144, h: 140 },
  start: { w: 288, h: 160 },
  day: { w: 240, h: 96 },
};

const PREFERRED_W: Record<TimeSheetPanelId, number> = {
  jobs: 224,
  categories: 160,
  start: 300,
  day: 300,
};
const PREFERRED_H = 420;

export function timeSheetLayoutKey(userId: string): string {
  return `crok.time.panels.v1:${userId.trim() || "this-browser"}`;
}

/** Decimal hours from the same rounded minutes the day tile uses. `6:27` is `6.45`. */
export function formatDayHours(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return "0.00";
  const minutes = Math.round(hours * 60);
  return (minutes / 60).toFixed(2);
}

export function rectsOverlap(a: TimeSheetRect, b: TimeSheetRect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** True when `box` is in the column under `day` (touching the bottom counts). */
export function placedUnderDay(box: TimeSheetRect, day: TimeSheetRect): boolean {
  const xOverlap = box.x < day.x + day.w && day.x < box.x + box.w;
  return xOverlap && box.y >= day.y + day.h;
}

export function timeSheetCanvasHeight(layout: TimeSheetLayout): number {
  let bottom = 0;
  for (const id of TIME_SHEET_PANEL_IDS) bottom = Math.max(bottom, layout[id].y + layout[id].h);
  return bottom;
}

function cloneLayout(layout: TimeSheetLayout): TimeSheetLayout {
  return {
    jobs: { ...layout.jobs },
    categories: { ...layout.categories },
    start: { ...layout.start },
    day: { ...layout.day },
  };
}

/** Four panels in one row. Widths shrink toward the minimum when the area is narrow. */
export function defaultTimeSheetLayout(areaWidth: number): TimeSheetLayout {
  const widths = TIME_SHEET_PANEL_IDS.map((id) => PREFERRED_W[id]);
  if (areaWidth > 0) {
    const gaps = TIME_SHEET_GAP * (TIME_SHEET_PANEL_IDS.length - 1);
    let overflow = widths.reduce((sum, w) => sum + w, 0) + gaps - areaWidth;
    while (overflow > 0) {
      let cut = false;
      for (let i = widths.length - 1; i >= 0 && overflow > 0; i--) {
        const room = widths[i] - TIME_SHEET_MIN[TIME_SHEET_PANEL_IDS[i]].w;
        if (room <= 0) continue;
        const take = Math.min(room, overflow);
        widths[i] -= take;
        overflow -= take;
        cut = true;
      }
      if (!cut) break;
    }
  }
  const layout = {} as TimeSheetLayout;
  let x = 0;
  for (let i = 0; i < TIME_SHEET_PANEL_IDS.length; i++) {
    const id = TIME_SHEET_PANEL_IDS[i];
    layout[id] = { x: Math.round(x), y: 0, w: Math.round(widths[i]), h: PREFERRED_H, pinned: false };
    x += widths[i] + TIME_SHEET_GAP;
  }
  return layout;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Saved JSON, or null when missing or unusable. Partial boxes fall back per panel. */
export function readStoredTimeSheetLayout(raw: string | null): TimeSheetLayout | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const layout = defaultTimeSheetLayout(0);
  let any = false;
  for (const id of TIME_SHEET_PANEL_IDS) {
    const item = record[id];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const box = item as Record<string, unknown>;
    const x = finite(box.x);
    const y = finite(box.y);
    const w = finite(box.w);
    const h = finite(box.h);
    if (x == null || y == null || w == null || h == null) continue;
    any = true;
    layout[id] = {
      x: Math.round(x),
      y: Math.round(Math.max(0, y)),
      w: Math.round(Math.max(TIME_SHEET_MIN[id].w, w)),
      h: Math.round(Math.max(TIME_SHEET_MIN[id].h, h)),
      pinned: box.pinned === true,
    };
  }
  return any ? layout : null;
}

function clampIntoArea(panel: TimeSheetPanel, id: TimeSheetPanelId, areaWidth: number): TimeSheetPanel {
  const min = TIME_SHEET_MIN[id];
  let w = Math.max(min.w, Math.round(panel.w));
  const h = Math.max(min.h, Math.round(panel.h));
  if (areaWidth > 0) w = Math.min(w, Math.max(min.w, areaWidth));
  const maxX = areaWidth > 0 ? Math.max(0, areaWidth - w) : Math.max(0, Math.round(panel.x));
  const x = Math.min(Math.max(0, Math.round(panel.x)), maxX);
  const y = Math.max(0, Math.round(panel.y));
  return { ...panel, x, y, w, h };
}

function slotFree(layout: TimeSheetLayout, id: TimeSheetPanelId, rect: TimeSheetRect, areaWidth: number): boolean {
  if (rect.x < 0 || rect.y < 0 || rect.w <= 0 || rect.h <= 0) return false;
  if (areaWidth > 0 && rect.x + rect.w > areaWidth) return false;
  for (const other of TIME_SHEET_PANEL_IDS) {
    if (other === id) continue;
    const box = layout[other];
    if (rectsOverlap(rect, box)) return false;
    if (id === "day" && placedUnderDay(box, rect)) return false;
    if (other === "day" && placedUnderDay(rect, box)) return false;
  }
  return true;
}

function findSlot(layout: TimeSheetLayout, id: TimeSheetPanelId, areaWidth: number): TimeSheetRect | null {
  const box = layout[id];
  const maxX = areaWidth > 0 ? Math.max(0, areaWidth - box.w) : Math.max(0, box.x);
  const day = layout.day;
  const yLimit = Math.max(box.y, day.y + day.h);
  const seeds = [
    [box.x, box.y],
    [box.x, 0],
    [0, 0],
    [day.x + day.w + TIME_SHEET_GAP, Math.min(box.y, Math.max(0, day.y + day.h - box.h))],
    [day.x - box.w - TIME_SHEET_GAP, Math.min(box.y, Math.max(0, day.y + day.h - box.h))],
  ];
  for (const [sx, sy] of seeds) {
    const rect = { x: Math.min(Math.max(0, Math.round(sx)), maxX), y: Math.max(0, Math.round(sy)), w: box.w, h: box.h };
    if (slotFree(layout, id, rect, areaWidth)) return rect;
  }
  const step = TIME_SHEET_NUDGE;
  for (let y = 0; y <= yLimit; y += step) {
    for (let x = 0; x <= maxX; x += step) {
      const rect = { x, y, w: box.w, h: box.h };
      if (slotFree(layout, id, rect, areaWidth)) return rect;
    }
  }
  return null;
}

/** Push panels that overlap, or sit under This day, into an open spot. */
function separate(layout: TimeSheetLayout, areaWidth: number): TimeSheetLayout {
  const next = cloneLayout(layout);
  for (const id of ["jobs", "categories", "start"] as const) {
    if (slotFree(next, id, next[id], areaWidth)) continue;
    const found = findSlot(next, id, areaWidth);
    if (found) next[id] = { ...next[id], x: found.x, y: found.y, w: found.w, h: found.h };
  }
  return next;
}

/**
 * Layout on screen. `dayContent` is the height This day needs for its entries
 * and is not a stored size. `areaWidth` 0 skips the right-edge clamp (first paint).
 */
export function presentTimeSheetLayout(
  stored: TimeSheetLayout | null,
  areaWidth: number,
  dayContent: number,
): TimeSheetLayout {
  const next = cloneLayout(stored ?? defaultTimeSheetLayout(areaWidth));
  for (const id of TIME_SHEET_PANEL_IDS) next[id] = clampIntoArea(next[id], id, areaWidth);
  const content = Number.isFinite(dayContent) ? Math.max(0, Math.ceil(dayContent)) : 0;
  next.day = { ...next.day, h: Math.max(next.day.h, content, TIME_SHEET_MIN.day.h) };
  return separate(next, areaWidth);
}

function slide(
  layout: TimeSheetLayout,
  id: TimeSheetPanelId,
  from: TimeSheetPanel,
  to: TimeSheetPanel,
  areaWidth: number,
): TimeSheetPanel {
  if (slotFree(layout, id, to, areaWidth)) return to;
  let best = from;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 14; i++) {
    const t = (lo + hi) / 2;
    const mid = clampIntoArea(
      {
        ...from,
        x: from.x + (to.x - from.x) * t,
        y: from.y + (to.y - from.y) * t,
        w: from.w + (to.w - from.w) * t,
        h: from.h + (to.h - from.h) * t,
      },
      id,
      areaWidth,
    );
    if (slotFree(layout, id, mid, areaWidth)) {
      best = mid;
      lo = t;
    } else hi = t;
  }
  return best;
}

export function moveTimeSheetPanel(
  layout: TimeSheetLayout,
  id: TimeSheetPanelId,
  x: number,
  y: number,
  areaWidth: number,
): TimeSheetLayout {
  const panel = layout[id];
  if (panel.pinned) return layout;
  const desired = clampIntoArea({ ...panel, x, y }, id, areaWidth);
  const next = slide(layout, id, panel, desired, areaWidth);
  if (next.x === panel.x && next.y === panel.y) return layout;
  return { ...layout, [id]: { ...panel, x: next.x, y: next.y } };
}

function clampSize(
  panel: TimeSheetPanel,
  id: TimeSheetPanelId,
  w: number,
  h: number,
  areaWidth: number,
  dayContent: number,
): TimeSheetPanel {
  const min = TIME_SHEET_MIN[id];
  let nextW = Math.max(min.w, Math.round(w));
  let nextH = Math.max(min.h, Math.round(h));
  if (id === "day") {
    const content = Number.isFinite(dayContent) ? Math.max(0, Math.ceil(dayContent)) : 0;
    nextH = Math.max(nextH, content, min.h);
  }
  if (areaWidth > 0) nextW = Math.min(nextW, Math.max(min.w, areaWidth - panel.x));
  return { ...panel, w: nextW, h: nextH };
}

export function resizeTimeSheetPanel(
  layout: TimeSheetLayout,
  id: TimeSheetPanelId,
  w: number,
  h: number,
  areaWidth: number,
  dayContent: number,
): TimeSheetLayout {
  const panel = layout[id];
  if (panel.pinned) return layout;
  const desired = clampSize(panel, id, w, h, areaWidth, dayContent);
  if (desired.w === panel.w && desired.h === panel.h) return layout;
  if (slotFree(layout, id, desired, areaWidth)) return { ...layout, [id]: desired };
  let best = panel;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 14; i++) {
    const t = (lo + hi) / 2;
    const mid = clampSize(
      panel,
      id,
      panel.w + (desired.w - panel.w) * t,
      panel.h + (desired.h - panel.h) * t,
      areaWidth,
      dayContent,
    );
    if (slotFree(layout, id, mid, areaWidth)) {
      best = mid;
      lo = t;
    } else hi = t;
  }
  if (best.w === panel.w && best.h === panel.h) return layout;
  return { ...layout, [id]: best };
}

export function toggleTimeSheetPin(layout: TimeSheetLayout, id: TimeSheetPanelId): TimeSheetLayout {
  return { ...layout, [id]: { ...layout[id], pinned: !layout[id].pinned } };
}

/** Arrow keys move. Returns null when the key is not a move, or the panel is pinned. */
export function nudgeTimeSheetPanel(
  layout: TimeSheetLayout,
  id: TimeSheetPanelId,
  key: string,
  big: boolean,
  areaWidth: number,
): TimeSheetLayout | null {
  if (layout[id].pinned) return null;
  const step = big ? TIME_SHEET_NUDGE_BIG : TIME_SHEET_NUDGE;
  const panel = layout[id];
  switch (key) {
    case "ArrowLeft":
      return moveTimeSheetPanel(layout, id, panel.x - step, panel.y, areaWidth);
    case "ArrowRight":
      return moveTimeSheetPanel(layout, id, panel.x + step, panel.y, areaWidth);
    case "ArrowUp":
      return moveTimeSheetPanel(layout, id, panel.x, panel.y - step, areaWidth);
    case "ArrowDown":
      return moveTimeSheetPanel(layout, id, panel.x, panel.y + step, areaWidth);
    default:
      return null;
  }
}

/** Arrow keys resize from the top-left. This day will not shrink below `dayContent`. */
export function resizeNudgeTimeSheetPanel(
  layout: TimeSheetLayout,
  id: TimeSheetPanelId,
  key: string,
  big: boolean,
  areaWidth: number,
  dayContent: number,
): TimeSheetLayout | null {
  if (layout[id].pinned) return null;
  const step = big ? TIME_SHEET_NUDGE_BIG : TIME_SHEET_NUDGE;
  const panel = layout[id];
  switch (key) {
    case "ArrowLeft":
      return resizeTimeSheetPanel(layout, id, panel.w - step, panel.h, areaWidth, dayContent);
    case "ArrowRight":
      return resizeTimeSheetPanel(layout, id, panel.w + step, panel.h, areaWidth, dayContent);
    case "ArrowUp":
      return resizeTimeSheetPanel(layout, id, panel.w, panel.h - step, areaWidth, dayContent);
    case "ArrowDown":
      return resizeTimeSheetPanel(layout, id, panel.w, panel.h + step, areaWidth, dayContent);
    default:
      return null;
  }
}
