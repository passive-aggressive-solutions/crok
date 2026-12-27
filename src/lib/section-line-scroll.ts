/**
 * The open estimate section scrolls its line table. The section header,
 * the section tabs, and the rest of the estimate stay on the page.
 * Print drops the cap so every row is on the page.
 *
 * The floor and the reserve are rem in the stylesheet. At a 16px root,
 * the pixel helper matches that cap.
 */
export const SECTION_LINE_SCROLL_FLOOR_REM = 16;
export const SECTION_LINE_SCROLL_RESERVE_REM = 14;
const ROOT_PX = 16;
const LINE_PX = 40;

export function sectionLineScrollMaxPx(viewportPx: number, appHeaderPx: number): number {
  const floor = SECTION_LINE_SCROLL_FLOOR_REM * ROOT_PX;
  const reserve = SECTION_LINE_SCROLL_RESERVE_REM * ROOT_PX;
  const view = Number.isFinite(viewportPx) ? viewportPx : 0;
  const header = Number.isFinite(appHeaderPx) && appHeaderPx > 0 ? appHeaderPx : 0;
  return Math.max(floor, view - header - reserve);
}

/** Contain the wheel only when the line table actually overflows. A short section still scrolls the page. */
export function sectionLineOverscroll(overflows: boolean): "contain" | "auto" {
  return overflows ? "contain" : "auto";
}

export type SectionLineScrollStep = { top: number; left: number } | "start" | "end";

/**
 * Keys for the line scroller when it itself has focus.
 * A field, the assembly caret, or any other control inside keeps its own keys.
 */
export function sectionLineScrollStep(
  key: string,
  shift: boolean,
  box: { clientHeight: number; clientWidth: number },
): SectionLineScrollStep | null {
  const height = Number.isFinite(box.clientHeight) ? box.clientHeight : 0;
  const width = Number.isFinite(box.clientWidth) ? box.clientWidth : 0;
  const page = Math.max(height - 48, LINE_PX);
  const side = Math.max(Math.round(width * 0.5), LINE_PX);
  if (key === "ArrowDown") return { top: LINE_PX, left: 0 };
  if (key === "ArrowUp") return { top: -LINE_PX, left: 0 };
  if (key === "ArrowRight") return { top: 0, left: side };
  if (key === "ArrowLeft") return { top: 0, left: -side };
  if (key === "PageDown") return { top: page, left: 0 };
  if (key === "PageUp") return { top: -page, left: 0 };
  if (key === " " && shift) return { top: -page, left: 0 };
  if (key === " ") return { top: page, left: 0 };
  if (key === "Home") return "start";
  if (key === "End") return "end";
  return null;
}
