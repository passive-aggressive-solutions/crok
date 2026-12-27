/**
 * Screen preview pagination for the printed proposal. Mirrors the print CSS:
 * rows that fit on a sheet stay whole, a note fills the sheet it started,
 * a later section starts on a new page, headings stick to what follows, a
 * terms column box moves whole (a multi-column box cannot be sliced on a
 * line without cutting every column), an acceptance block stays one piece,
 * and a schedule-table header repeats at the top of a page that starts
 * inside the table.
 */
export type PageAtom = {
  /** px from the top of the content box */
  top: number;
  bottom: number;
  /** may break inside (plain text); breaks land on a measured line boundary */
  splittable?: boolean;
  lineHeight?: number;
  /** y of the first text line box. Defaults to `top` when omitted. */
  lineOrigin?: number;
  /** Measured top of each text line box, in the same coordinates as `top`. */
  lineTops?: number[];
  /** keep with the next atom (break-after: avoid) */
  glueNext?: boolean;
  /** start this atom on a new page (break-before: page) */
  breakBefore?: boolean;
  /**
   * Keep this atom in one piece. When it does not fit in the room left on
   * the page, it moves whole, unless it carries measured description lines
   * and the heading plus three of those lines do fit: then it fills the
   * sheet and breaks on a line. A block taller than a sheet is unchanged.
   */
  keepWhole?: boolean;
  /** height of a repeated table header if a page starts at this atom */
  repeatHeader?: number;
  /**
   * Spans a slice boundary must not enter: a section heading, or a part row
   * with its detail line. The boundary moves to the span's top.
   */
  guards?: { top: number; bottom: number }[];
};

/** One printed page. `pageStart` is the content y at the top of the sheet. */
export type PageSlice = {
  pageStart: number;
  /** First content y that belongs on this page (below a repeated table header). */
  contentStart: number;
  /**
   * Exclusive content y. The next page starts here, so anything at or below
   * this was moved forward and must not also paint on this page.
   */
  contentEnd: number;
  /** Height reserved at the top when a schedule header repeats. */
  repeatHeader: number;
};

/** Merge glued atoms so a heading never ends a page. */
function mergedAtoms(input: PageAtom[]): PageAtom[] {
  const atoms: PageAtom[] = [];
  let pending: PageAtom | null = null;
  for (const a of input) {
    if (pending) {
      const merged: PageAtom = {
        ...a,
        top: pending.top,
        // A glued heading stays one piece. Line tops are kept so a cluster
        // taller than a sheet can still break on a measured line.
        splittable: false,
        lineTops: pending.lineTops ?? a.lineTops,
        lineHeight: pending.lineHeight ?? a.lineHeight,
        lineOrigin: pending.lineOrigin ?? a.lineOrigin,
        breakBefore: pending.breakBefore || a.breakBefore,
        keepWhole: pending.keepWhole || a.keepWhole,
        repeatHeader: pending.repeatHeader ?? a.repeatHeader,
        guards: [...(pending.guards ?? []), ...(a.guards ?? [])],
      };
      pending = a.glueNext ? merged : null;
      if (!pending) atoms.push(merged);
      continue;
    }
    if (a.glueNext) pending = { ...a };
    else atoms.push(a);
  }
  if (pending) atoms.push(pending);
  return atoms;
}

/**
 * Page slices for the screen preview. The same break points `pageBreaks`
 * returns, plus the header gap a later page reserves.
 *
 * A splittable note fills the sheet it already started. Moving that note
 * whole onto the next page is what left a section title alone above a gap.
 * `breakBefore` opens a page even when the previous sheet still has room.
 */
function layoutPages(input: PageAtom[], pageHeight: number): PageSlice[] {
  const first: PageSlice = { pageStart: 0, contentStart: 0, contentEnd: Number.POSITIVE_INFINITY, repeatHeader: 0 };
  if (!(pageHeight > 0)) return [first];
  const atoms = mergedAtoms(input);
  const slices: PageSlice[] = [first];
  let pageStart = 0;
  const pushBreak = (at: number, repeat: number) => {
    const placed = placeBreak(pageStart, at, repeat, pageHeight);
    if (!(placed.pageStart > pageStart)) return false;
    slices.push({
      pageStart: placed.pageStart,
      contentStart: placed.contentAt,
      contentEnd: Number.POSITIVE_INFINITY,
      repeatHeader: placed.repeat,
    });
    pageStart = placed.pageStart;
    return true;
  };
  for (const a of atoms) {
    if (a.breakBefore && a.top > pageStart + 0.5) pushBreak(a.top, 0);
    if (a.keepWhole) {
      const tooTall = a.bottom - a.top > pageHeight + 0.5;
      // Already at the top of this sheet and taller than the sheet: break on
      // measured lines instead of painting past the footer.
      if (!(tooTall && a.top <= pageStart + 0.5)) {
        const overflow = a.top > pageStart + 0.5 && a.bottom - pageStart > pageHeight + 0.5;
        const tops = overflow && !tooTall
          ? a.lineTops?.filter((y) => Number.isFinite(y)).sort((x, y) => x - y)
          : undefined;
        const lineH = a.lineHeight ?? 0;
        const thirdEnd = tops && tops.length >= 4
          ? tops[3]!
          : tops && tops.length >= 3 && lineH > 0
            ? tops[2]! + lineH
            : 0;
        // Heading plus three description lines fit under the cover, so fill
        // this sheet. The tail, the column header, and the first row stay
        // together on the next sheet. Fewer than three lines still moves whole.
        if (tops && tops.length >= 3 && thirdEnd > tops[2]! && thirdEnd <= pageStart + pageHeight + 0.5) {
          a.splittable = true;
        } else {
          if (overflow) pushBreak(a.top, a.repeatHeader ?? 0);
          continue;
        }
      } else if (a.lineTops && a.lineTops.length > 1) a.splittable = true;
    }
    let guard = 0;
    while (a.bottom - pageStart > pageHeight && guard++ < 500) {
      const repeat = a.repeatHeader ?? 0;
      const limit = pageStart + pageHeight;
      const block = a.bottom - a.top;
      const fitsOnNext = a.top > pageStart && block + Math.max(0, repeat) <= pageHeight;
      const measuredLines = (a.lineTops != null && a.lineTops.length > 0) || (a.lineHeight != null && a.lineHeight > 0);
      let at: number;
      if (a.splittable && measuredLines && a.top < limit) {
        at = textBreakAt(a, limit, pageStart);
      } else if (fitsOnNext) {
        at = a.top;
      } else if (a.top > pageStart && a.top < limit) {
        at = a.top;
      } else {
        at = a.top > pageStart ? a.top : limit;
      }
      if (!pushBreak(at, repeat)) break;
    }
  }
  snapGuards(slices, guardRanges(atoms), pageHeight);
  for (let i = 0; i < slices.length - 1; i++) slices[i]!.contentEnd = slices[i + 1]!.contentStart;
  return slices;
}

/** Heading rows and part rows collected from the atoms the layout just merged. */
function guardRanges(atoms: readonly PageAtom[]): { top: number; bottom: number }[] {
  const ranges: { top: number; bottom: number }[] = [];
  for (const atom of atoms) {
    if (atom.guards) {
      for (const guard of atom.guards) {
        if (guard.bottom > guard.top + 0.5) ranges.push(guard);
      }
    }
  }
  ranges.sort((a, b) => a.top - b.top || a.bottom - b.bottom);
  return ranges;
}

/**
 * A boundary inside a guarded span (a heading, or a part row plus its detail)
 * moves to the start of that span so the span stays on the next page. A span
 * that begins on this page and still fits stays here, whole.
 */
function snapGuards(slices: PageSlice[], ranges: readonly { top: number; bottom: number }[], pageHeight: number) {
  if (!ranges.length || slices.length < 2) return;
  for (let pass = 0; pass < 4; pass += 1) {
    let moved = false;
    for (let i = 1; i < slices.length; i += 1) {
      const slice = slices[i]!;
      const prev = slices[i - 1]!;
      let y = slice.contentStart;
      for (const guard of ranges) {
        if (!(y > guard.top + 0.5 && y < guard.bottom - 0.5)) continue;
        if (guard.top > prev.contentStart + 0.5) y = guard.top;
        else if (guard.bottom <= prev.pageStart + pageHeight + 0.5 && guard.bottom > prev.contentStart + 0.5) y = guard.bottom;
        break;
      }
      if (!(y > prev.contentStart + 0.5) || Math.abs(y - slice.contentStart) < 0.5) continue;
      const header = slice.repeatHeader > 0 ? slice.repeatHeader : 0;
      let nextPage = y - header;
      let repeat = header;
      if (!(nextPage > prev.pageStart + 0.5)) {
        nextPage = y;
        repeat = 0;
      }
      slice.contentStart = y;
      slice.pageStart = nextPage;
      slice.repeatHeader = repeat;
      moved = true;
    }
    if (!moved) break;
  }
}

export function pageSlices(input: PageAtom[], pageHeight: number): PageSlice[] {
  return layoutPages(input, pageHeight);
}

/**
 * Split a run of text that is taller than `maxH` into pieces the caller can
 * measure. Prefers line breaks, then words. A single word taller than the
 * page is returned as-is so the walk still makes progress.
 */
export function splitToHeight(text: string, maxH: number, heightOf: (text: string) => number): string[] {
  if (heightOf(text) <= maxH) return [text];
  const lines = text.split("\n");
  const byLine = lines.length > 1;
  const parts = byLine ? lines : text.split(/\s+/).filter((w) => w.length > 0);
  const joiner = byLine ? "\n" : " ";
  if (parts.length <= 1) return [text];
  const out: string[] = [];
  let cur: string[] = [];
  for (const part of parts) {
    const trial = cur.concat(part);
    if (cur.length > 0 && heightOf(trial.join(joiner)) > maxH) {
      out.push(cur.join(joiner));
      cur = [part];
    } else {
      cur = trial;
    }
  }
  if (cur.length) out.push(cur.join(joiner));
  return out.length ? out : [text];
}

/**
 * Pack terms paragraphs into column boxes. `firstMax` is the room left under
 * the heading on the first sheet; `nextMax` is a later sheet. `heightOf`
 * measures the column layout (it is not the sum of the paragraph heights).
 * Pieces stay in reading order.
 */
export function packMeasuredChunks(
  paragraphs: readonly string[],
  firstMax: number,
  nextMax: number,
  heightOf: (text: string) => number,
): string[] {
  const paras = paragraphs.map((p) => p.trim()).filter(Boolean);
  if (paras.length === 0) return [];
  const first = firstMax > 0 ? firstMax : nextMax > 0 ? nextMax : 1;
  const rest = nextMax > 0 ? nextMax : first;
  const chunks: string[] = [];
  let current: string[] = [];
  const limit = () => (chunks.length === 0 ? first : rest);
  const join = (ps: readonly string[]) => ps.join("\n\n");
  const pushFitted = (text: string, maxH: number) => {
    const pieces = heightOf(text) <= maxH ? [text] : splitToHeight(text, maxH, heightOf);
    for (const piece of pieces) chunks.push(piece);
  };
  for (const p of paras) {
    if (current.length === 0) {
      current = [p];
      continue;
    }
    const maxH = limit();
    if (heightOf(join([...current, p])) > maxH) {
      pushFitted(join(current), maxH);
      current = [p];
    } else {
      current.push(p);
    }
  }
  if (current.length) pushFitted(join(current), limit());
  return chunks;
}

/**
 * Next content y for a splittable block. The returned y is the start of the
 * first text line that does not fit, so the page ends on a whole line.
 * `lineOrigin` is the measured top of the first line box, not the row edge.
 */
export function textBreakAt(atom: PageAtom, limit: number, pageStart: number): number {
  const header = Math.max(0, atom.repeatHeader ?? 0);
  const tops = atom.lineTops?.filter((y) => Number.isFinite(y)).sort((a, b) => a - b);
  if (tops && tops.length) {
    let at = atom.bottom;
    for (let i = 0; i < tops.length; i += 1) {
      const next = i + 1 < tops.length ? tops[i + 1]! : atom.bottom;
      if (next > limit + 0.25) {
        at = tops[i]!;
        break;
      }
    }
    while (at - header <= pageStart && at < atom.bottom) {
      const later = tops.find((y) => y > at + 0.25);
      at = later ?? atom.bottom;
    }
    if (at <= pageStart) at = Math.min(atom.bottom, Math.max(limit, pageStart + 1));
    return at;
  }
  const lh = atom.lineHeight && atom.lineHeight > 0 ? atom.lineHeight : 0;
  const origin = Number.isFinite(atom.lineOrigin) ? atom.lineOrigin! : atom.top;
  if (!(lh > 0)) return Math.min(atom.bottom, Math.max(limit, pageStart));
  if (origin >= limit) return atom.top > pageStart ? atom.top : limit;
  let at = origin + Math.floor((limit - origin) / lh) * lh;
  while (at - header <= pageStart && at < atom.bottom) at += lh;
  if (at > atom.bottom) at = atom.bottom;
  if (at <= pageStart) at = Math.min(atom.bottom, pageStart + lh);
  return at;
}

/**
 * Move the page to `at`. A repeated table header shifts the page start up so
 * the header does not cover the line. If that shift would leave the page
 * where it already is (a row taller than the sheet, plus its header), slice
 * at the bottom of this sheet instead. A break that does not advance is how
 * one tall line used to emit the 500-page guard as blank sheets.
 */
function placeBreak(
  pageStart: number,
  at: number,
  repeat: number,
  pageHeight: number,
): { contentAt: number; pageStart: number; repeat: number } {
  const header = Number.isFinite(repeat) && repeat > 0 ? repeat : 0;
  let contentAt = at;
  let next = contentAt - header;
  if (!(next > pageStart)) {
    // The repeated header would not move the sheet forward. Slice at the
    // bottom of this sheet; guarded rows are pulled back off that cut.
    contentAt = pageStart + pageHeight;
    next = contentAt - header;
    if (!(next > pageStart)) {
      const room = Math.max(1, pageHeight - Math.min(header, pageHeight - 1));
      next = pageStart + room;
      contentAt = next + Math.min(header, pageHeight - 1);
    }
  }
  return { contentAt, pageStart: next, repeat: header };
}

/** Returns break offsets (px from content top) where each new page begins. */
export function pageBreaks(input: PageAtom[], pageHeight: number): number[] {
  return layoutPages(input, pageHeight).slice(1).map((slice) => slice.contentStart);
}
