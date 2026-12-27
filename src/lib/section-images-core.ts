/**
 * Section image pages on a printed proposal.
 * Each image is its own sheet, after that section's materials and before
 * the next section. When notes or the summary share the materials page,
 * that page splits so the images sit between the parts and that block.
 * A section with the switch off, or with no images, adds nothing.
 */

export type SectionImageFit = {
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
};

export type SectionImagePlacement = {
  sectionId: number;
  title: string;
  /** Content y of the bottom of that section, in the same coordinates as the slices. */
  endY: number;
  /**
   * Top of the notes, summary, or signature when that block shares the
   * materials page. Absent when the page ends with the section.
   */
  resumeY?: number;
  printImages: boolean;
  images: readonly { id: number; src: string; width: number; height: number }[];
};

export type PlannedContent<T> = { kind: "content"; slice: T };
export type PlannedImage = {
  kind: "image";
  sectionId: number;
  title: string;
  /** 1-based position in this section's image list. */
  index: number;
  count: number;
  caption: string;
  src: string;
  width: number;
  height: number;
};
export type PlannedSheet<T> = PlannedContent<T> | PlannedImage;

/** Caption on an image page. Index and count are 1-based. */
export function sectionImageCaption(title: string, index: number, count: number): string {
  const name = title.trim() || "Section";
  return `Section: ${name} - Image ${index} of ${count}`;
}

/** A tiny picture may grow to fill the page, and no further than this. */
export const SECTION_IMAGE_MAX_UPSCALE = 2;

/**
 * Largest size that fits in the box, aspect ratio kept, then centered.
 * Scale never goes above `maxScale`, so a tiny file is not stretched to the page.
 * A zero size is treated as a single pixel so the box still has a place to draw.
 */
export function fitImageBox(
  image: { width: number; height: number },
  box: { width: number; height: number },
  maxScale = SECTION_IMAGE_MAX_UPSCALE,
): SectionImageFit {
  const iw = Math.max(1, image.width);
  const ih = Math.max(1, image.height);
  const bw = Math.max(1, box.width);
  const bh = Math.max(1, box.height);
  const scale = Math.min(bw / iw, bh / ih, maxScale > 0 ? maxScale : 1);
  const width = iw * scale;
  const height = ih * scale;
  return {
    width,
    height,
    offsetX: (bw - width) / 2,
    offsetY: (bh - height) / 2,
  };
}

type EndSlice = { contentStart: number; contentEnd?: number };

/** The content page that holds the last pixel of the section. */
export function sliceIndexForSectionEnd(slices: readonly EndSlice[], endY: number): number {
  if (!slices.length) return -1;
  const y = endY - 0.5;
  let index = 0;
  for (let i = 0; i < slices.length; i += 1) {
    const start = slices[i]!.contentStart;
    const end = slices[i]!.contentEnd ?? Number.POSITIVE_INFINITY;
    if (start <= y && y < end) return i;
    if (start <= y) index = i;
  }
  return index;
}

/** A cut that leaves both a materials head and a following block. */
function materialsCut<T extends EndSlice>(slice: T, section: SectionImagePlacement): number | null {
  const cut = section.resumeY;
  if (cut == null || !Number.isFinite(cut)) return null;
  if (!(cut > section.endY + 0.5)) return null;
  const end = slice.contentEnd ?? Number.POSITIVE_INFINITY;
  if (!(cut > slice.contentStart + 0.5)) return null;
  // A sliver before the next break is the page edge, not a summary block.
  if (!(cut < end - 24)) return null;
  return cut;
}

function sliceNumber(slice: EndSlice, key: string): number | undefined {
  if (!(key in slice)) return undefined;
  const value = (slice as Record<string, unknown>)[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function cutSlice<T extends EndSlice>(slice: T, contentStart: number, contentEnd: number, lead: boolean): T {
  const pageStart = lead ? sliceNumber(slice, "pageStart") ?? contentStart : contentStart;
  const repeatHeader = lead ? sliceNumber(slice, "repeatHeader") ?? 0 : 0;
  return { ...slice, pageStart, contentStart, contentEnd, repeatHeader };
}

function pushSectionImages<T>(out: PlannedSheet<T>[], section: SectionImagePlacement) {
  section.images.forEach((image, i) => {
    out.push({
      kind: "image",
      sectionId: section.sectionId,
      title: section.title,
      index: i + 1,
      count: section.images.length,
      caption: sectionImageCaption(section.title, i + 1, section.images.length),
      src: image.src,
      width: image.width,
      height: image.height,
    });
  });
}

/**
 * Content pages, then one image page per image after the section that owns them.
 * With the switch off, or with an empty image list, the result is the content
 * pages alone, in the same order, holding the same slice values.
 * A resume mark inside the materials page splits that page so the images
 * come before the notes or summary, not after them.
 */
export function planSectionImageSheets<T extends EndSlice>(
  slices: readonly T[],
  sections: readonly SectionImagePlacement[],
): PlannedSheet<T>[] {
  const printable = sections
    .filter((section) => section.printImages && section.images.length > 0)
    .slice()
    .sort((a, b) => a.endY - b.endY || a.sectionId - b.sectionId);
  if (!printable.length) return slices.map((slice) => ({ kind: "content", slice }));
  const after = new Map<number, SectionImagePlacement[]>();
  for (const section of printable) {
    const index = sliceIndexForSectionEnd(slices, section.endY);
    const list = after.get(index) ?? [];
    list.push(section);
    after.set(index, list);
  }
  const out: PlannedSheet<T>[] = [];
  const pushImages = (index: number) => {
    for (const section of after.get(index) ?? []) pushSectionImages(out, section);
  };
  if (!slices.length) {
    pushImages(-1);
    return out;
  }
  slices.forEach((slice, i) => {
    const groups = after.get(i) ?? [];
    const last = groups[groups.length - 1];
    const cut = last ? materialsCut(slice, last) : null;
    if (cut == null) {
      out.push({ kind: "content", slice });
      pushImages(i);
      return;
    }
    out.push({ kind: "content", slice: cutSlice(slice, slice.contentStart, cut, true) });
    pushImages(i);
    out.push({
      kind: "content",
      slice: cutSlice(slice, cut, slice.contentEnd ?? Number.POSITIVE_INFINITY, false),
    });
  });
  return out;
}

type BlockSpan = { contentStart: number; contentEnd?: number; pageStart?: number; repeatHeader?: number };

function spanEnd(slice: BlockSpan): number {
  const end = slice.contentEnd;
  return typeof end === "number" && Number.isFinite(end) ? end : Number.POSITIVE_INFINITY;
}

function retarget<T extends BlockSpan>(slice: T, start: number, end: number, keepLead: boolean): T {
  return {
    ...slice,
    contentStart: start,
    contentEnd: end,
    pageStart: keepLead ? slice.pageStart ?? start : start,
    repeatHeader: keepLead ? slice.repeatHeader ?? 0 : 0,
  };
}

/**
 * The acceptance block is one piece and is emitted on one sheet.
 * When image sheets take the parts off the summary page, the block stays
 * after the summary if the whole block fits there. Otherwise it moves,
 * whole, to the next sheet. No other sheet's range overlaps the block, so
 * a clip cannot paint a second copy.
 */
export function holdAcceptanceWhole<T extends BlockSpan>(
  plan: readonly PlannedSheet<T>[],
  block: { top: number; bottom: number; contentBottom?: number },
  pageH: number,
): PlannedSheet<T>[] {
  if (!(pageH > 0) || !(block.bottom > block.top + 0.5)) {
    return plan.map((sheet) => (sheet.kind === "content" ? { kind: "content", slice: { ...sheet.slice } } : sheet));
  }
  const contentBottom = block.contentBottom != null && Number.isFinite(block.contentBottom)
    ? block.contentBottom
    : block.bottom;
  let summary: T | null = null;
  for (const sheet of plan) {
    if (sheet.kind !== "content") continue;
    if (sheet.slice.contentStart < block.top - 0.5) summary = sheet.slice;
  }
  const fitsOnSummary = summary != null && block.bottom - summary.contentStart <= pageH + 0.5;
  let imageBetween = false;
  if (fitsOnSummary && summary) {
    let seen = false;
    for (const sheet of plan) {
      if (sheet.kind === "content" && Math.abs(sheet.slice.contentStart - summary.contentStart) < 0.5) {
        seen = true;
        continue;
      }
      if (!seen) continue;
      if (sheet.kind === "image") {
        imageBetween = true;
        break;
      }
      if (sheet.kind === "content" && sheet.slice.contentStart >= block.top - 0.5) break;
    }
  }
  const fold = fitsOnSummary && summary != null && !imageBetween;
  const ownerStart = fold && summary ? summary.contentStart : block.top;
  let ownerEnd = block.bottom;
  if (fold && summary) {
    const summaryEnd = spanEnd(summary);
    if (summaryEnd > block.bottom && summaryEnd - summary.contentStart <= pageH + 0.5) {
      ownerEnd = Math.min(summaryEnd, Math.max(block.bottom, contentBottom));
    }
  } else {
    for (const sheet of plan) {
      if (sheet.kind !== "content") continue;
      if (Math.abs(sheet.slice.contentStart - block.top) > 0.5) continue;
      const end = spanEnd(sheet.slice);
      if (end - block.top <= pageH + 0.5) ownerEnd = Math.max(ownerEnd, Math.min(end, contentBottom));
    }
  }

  const out: PlannedSheet<T>[] = [];
  let placed = false;
  const push = (slice: T) => {
    if (!(spanEnd(slice) > slice.contentStart + 0.5)) return;
    if (slice.contentStart >= contentBottom - 0.5) return;
    out.push({ kind: "content", slice });
  };
  for (const sheet of plan) {
    if (sheet.kind !== "content") {
      out.push(sheet);
      continue;
    }
    const slice = sheet.slice;
    const start = slice.contentStart;
    const end = spanEnd(slice);
    const isSummary = summary != null && Math.abs(start - summary.contentStart) < 0.5;
    if (isSummary && fold && !placed) {
      push(retarget(slice, ownerStart, ownerEnd, true));
      placed = true;
      if (end > ownerEnd + 0.5) push(retarget(slice, ownerEnd, end, false));
      continue;
    }
    if (!placed && start >= block.top - 0.5 && start < block.bottom) {
      push(retarget(slice, ownerStart, ownerEnd, false));
      placed = true;
      if (end > ownerEnd + 0.5) push(retarget(slice, ownerEnd, end, false));
      continue;
    }
    if (placed && start < ownerEnd - 0.5 && end > block.top + 0.5) {
      if (start < ownerStart - 0.5) push(retarget(slice, start, Math.min(end, ownerStart), true));
      if (end > ownerEnd + 0.5) push(retarget(slice, Math.max(start, ownerEnd), end, false));
      continue;
    }
    if (!placed && start < block.top - 0.5 && end > block.top + 0.5) {
      push(retarget(slice, start, block.top, true));
      push(retarget(slice, ownerStart, ownerEnd, false));
      placed = true;
      if (end > ownerEnd + 0.5) push(retarget(slice, ownerEnd, end, false));
      continue;
    }
    push({ ...slice });
  }
  if (!placed) {
    push({
      contentStart: ownerStart,
      contentEnd: ownerEnd,
      pageStart: ownerStart,
      repeatHeader: 0,
    } as T);
  }
  return out;
}

/** True when `next` is the same ids in a new order. */
export function sameImageIdSet(current: readonly number[], next: readonly number[]): boolean {
  if (current.length !== next.length || new Set(current).size !== current.length) return false;
  const seen = new Set(current);
  return next.every((id) => seen.has(id));
}

/** Move one id earlier (-1) or later (1). Null when it is already at that end. */
export function movedImageOrder(ids: readonly number[], id: number, direction: -1 | 1): number[] | null {
  const from = ids.indexOf(id);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= ids.length) return null;
  const next = ids.slice();
  const [row] = next.splice(from, 1);
  next.splice(to, 0, row!);
  return next;
}
