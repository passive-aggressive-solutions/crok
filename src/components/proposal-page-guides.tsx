import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { SectionImageSheet } from "@/components/section-image-page";
import { previewLayoutScale, signatureDropPx, unscaledPreviewPx } from "@/lib/proposal-layout-core";
import { packMeasuredChunks, pageBreaks, pageSlices, type PageAtom, type PageSlice } from "@/lib/proposal-pages-core";
import { holdAcceptanceWhole, planSectionImageSheets, type PlannedSheet, type SectionImagePlacement } from "@/lib/section-images-core";

const IN = 96; // CSS px per inch. Matches the print stylesheet.
export const PRINT_PAGE = {
  widthIn: 8.5,
  heightIn: 11,
  topIn: 0.32,
  sideIn: 0.6,
  bottomIn: 0.6,
  bottomFooterIn: 0.75,
  /**
   * Room under the text for the accreditation strip: 48px badges (40 × 1.2),
   * 10px of padding above and below, and 8px of clear margin.
   */
  footerSpacerPx: 76,
} as const;

/** Printable height per Letter page; must match the sheet padding below. */
export function printableHeightPx(hasFooter: boolean) {
  const bottom = hasFooter ? PRINT_PAGE.bottomFooterIn : PRINT_PAGE.bottomIn;
  const spacer = hasFooter ? PRINT_PAGE.footerSpacerPx : 0;
  return (PRINT_PAGE.heightIn - PRINT_PAGE.topIn - bottom) * IN - spacer;
}

const BLANK: PageSlice = { pageStart: 0, contentStart: 0, contentEnd: Number.POSITIVE_INFINITY, repeatHeader: 0 };

export type SectionPrintRequest = {
  sectionId: number;
  title: string;
  printImages: boolean;
  images: { id: number; src: string; width: number; height: number }[];
};

const EMPTY_PRINTS: readonly SectionPrintRequest[] = [];

function contentBase(article: HTMLElement): number {
  const container =
    article.querySelector<HTMLElement>(":scope > .pp-frame > tbody > tr > td") ?? article;
  const padTop = Number.parseFloat(getComputedStyle(container).paddingTop) || 0;
  return container.getBoundingClientRect().top + padTop;
}

/** Bottom of a section in the same content coordinates the page slices use. */
function sectionEndY(article: HTMLElement, sectionId: number): number | null {
  const base = contentBase(article);
  let end: number | null = null;
  for (const el of article.querySelectorAll(`[data-pp-section-end="${sectionId}"]`)) {
    const bottom = el.getBoundingClientRect().bottom - base;
    end = end == null ? bottom : Math.max(end, bottom);
  }
  return end;
}

/**
 * Top of the first block after the materials (notes, summary, signature,
 * or the old attachment appendix) when that block is below the section.
 */
/** Top and bottom of the acceptance block, in the same coordinates as the slices. */
function acceptanceBox(article: HTMLElement): { top: number; bottom: number; contentBottom: number } | null {
  const base = contentBase(article);
  const container =
    article.querySelector<HTMLElement>(":scope > .pp-frame > tbody > tr > td") ?? article;
  let contentBottom = 0;
  for (const child of Array.from(container.children)) {
    if (child.classList.contains("proposal-accred-footer")) continue;
    contentBottom = Math.max(contentBottom, child.getBoundingClientRect().bottom - base);
  }
  const accept = container.querySelector<HTMLElement>(".pp-accept");
  if (!accept) return null;
  const rect = accept.getBoundingClientRect();
  const top = rect.top - base;
  const bottom = rect.bottom - base;
  if (!(bottom > top + 0.5)) return null;
  return { top, bottom, contentBottom };
}

function trailingResumeY(article: HTMLElement, endY: number): number | undefined {
  if (!Number.isFinite(endY)) return undefined;
  const base = contentBase(article);
  let resume: number | undefined;
  for (const el of article.querySelectorAll(".pp-notes, .pp-close, .pp-accept, .pp-appendix")) {
    const top = el.getBoundingClientRect().top - base;
    if (!(top > endY + 0.5)) continue;
    if (resume == null || top < resume) resume = top;
  }
  return resume;
}

/**
 * Section heading, its description, the column header, and the first part
 * row stay one piece when that piece fits on a sheet. A description taller
 * than the sheet keeps its first lines with the heading and flows the rest
 * on measured lines. The heading itself is guarded so a boundary cannot
 * enter it.
 */
function pushSectionHeading(
  out: PageAtom[],
  tbodies: Element[],
  index: number,
  box: (el: Element) => { top: number; bottom: number },
  base: number,
  pageH: number,
  partsRoom: number,
): number {
  const tb = tbodies[index]!;
  const headRow = tb.querySelector(":scope > tr.pp-grp-row");
  if (!headRow) return index + 1;
  const origin = box(headRow).top;
  const limit = origin + (pageH > 0 ? pageH : Number.POSITIVE_INFINITY);
  let bottom = box(headRow).bottom;
  const guards: { top: number; bottom: number }[] = [{ top: origin, bottom }];
  const lineTops: number[] = [];
  let lineHeight: number | undefined;
  let next = index + 1;
  let splitLead: { top: number; bottom: number; lines: number[] } | null = null;

  const takeLead = (lead: Element): { top: number; bottom: number; lines: number[] } | null => {
    const leadBox = box(lead);
    const cell = lead.querySelector("td") ?? lead;
    const lines = textLineTops(cell, base);
    if (lines.length > 1 && lineHeight == null) lineHeight = lines[1]! - lines[0]!;
    if (leadBox.bottom <= limit + 0.5) {
      bottom = Math.max(bottom, leadBox.bottom);
      for (const y of lines) if (y >= origin && y < leadBox.bottom) lineTops.push(y);
      return null;
    }
    let cut = 0;
    let kept = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const end = i + 1 < lines.length ? lines[i + 1]! : leadBox.bottom;
      if (end > limit + 0.5) break;
      cut = end;
      kept += 1;
      if (kept >= 3) break;
    }
    if (cut > bottom + 1) {
      bottom = cut;
      for (const y of lines) if (y >= origin && y < cut - 0.5) lineTops.push(y);
      const rest = lines.filter((y) => y >= cut - 0.5);
      if (leadBox.bottom > cut + 1 && rest.length) return { top: cut, bottom: leadBox.bottom, lines: rest };
      return null;
    }
    return { top: leadBox.top, bottom: leadBox.bottom, lines: lines.length ? lines : [leadBox.top] };
  };

  for (const row of Array.from(tb.querySelectorAll(":scope > tr"))) {
    if (row === headRow || splitLead) continue;
    if (row.classList.contains("pp-section-blurb")) {
      splitLead = takeLead(row);
      continue;
    }
    const rowBox = box(row);
    if (rowBox.bottom <= limit + 0.5) {
      bottom = Math.max(bottom, rowBox.bottom);
      if (row.classList.contains("pp-grp-total")) guards.push(rowBox);
    }
  }

  if (!splitLead) {
    while (next < tbodies.length) {
      const follow = tbodies[next]!;
      if (follow.querySelector(":scope > tr.pp-grp-row")) break;
      if (follow.classList.contains("pp-section-note") || follow.querySelector("tr.pp-section-lead, tr.pp-section-blurb")) {
        const lead = follow.querySelector("tr") ?? follow;
        splitLead = takeLead(lead);
        next += 1;
        if (splitLead) break;
        continue;
      }
      if (follow.classList.contains("pp-colhead")) {
        const colBox = box(follow);
        if (colBox.bottom > limit + 0.5) break;
        bottom = Math.max(bottom, colBox.bottom);
        next += 1;
        const item = tbodies[next];
        if (item?.classList.contains("pp-item")) {
          const itemBox = box(item);
          if (itemBox.bottom <= limit + 0.5 && itemBox.bottom - itemBox.top <= Math.max(partsRoom, 1)) {
            bottom = Math.max(bottom, itemBox.bottom);
            guards.push(itemBox);
            next += 1;
          }
        }
        break;
      }
      break;
    }
  }

  const atom: PageAtom = {
    top: origin,
    bottom,
    keepWhole: bottom - origin <= (pageH > 0 ? pageH + 0.5 : Number.POSITIVE_INFINITY),
    breakBefore: tb.classList.contains("pp-section-page") || undefined,
    guards,
    repeatHeader: 0,
  };
  if (lineTops.length > 1) {
    atom.lineTops = lineTops;
    atom.lineOrigin = lineTops[0];
    atom.lineHeight = lineHeight;
  }
  out.push(atom);
  if (splitLead) {
    const lines = splitLead.lines;
    out.push({
      top: splitLead.top,
      bottom: splitLead.bottom,
      splittable: lines.length > 1,
      lineTops: lines.length > 1 ? lines : undefined,
      lineOrigin: lines[0],
      lineHeight: lines.length > 1 ? lines[1]! - lines[0]! : undefined,
      repeatHeader: 0,
    });
    const total = tb.querySelector(":scope > tr.pp-grp-total");
    if (total) {
      const totalBox = box(total);
      out.push({ ...totalBox, keepWhole: true, repeatHeader: 0, guards: [totalBox] });
    }
  }
  return Math.max(next, index + 1);
}

/** A part row taller than the sheet keeps its first detail line, then breaks on lines. */
function pushTallItem(
  out: PageAtom[],
  tb: Element,
  box: (el: Element) => { top: number; bottom: number },
  base: number,
  headH: number,
): boolean {
  const rows = Array.from(tb.querySelectorAll(":scope > tr"));
  const line = rows.find((row) => row.classList.contains("pp-line"));
  const note = rows.find((row) => row.classList.contains("pp-line-note"));
  if (!line || !note) return false;
  const lineBox = box(line);
  const noteBox = box(note);
  const lines = textLineTops(note.querySelector("td") ?? note, base);
  const firstEnd = lines.length > 1 ? lines[1]! : noteBox.bottom;
  const headBottom = Math.min(noteBox.bottom, Math.max(firstEnd, lineBox.bottom));
  const head = { top: lineBox.top, bottom: headBottom };
  out.push({ ...head, keepWhole: true, repeatHeader: headH, guards: [head] });
  const total = rows.find((row) => row.classList.contains("pp-grp-total"));
  const totalBox = total ? box(total) : null;
  if (noteBox.bottom > headBottom + 1) {
    const rest = lines.filter((y) => y >= headBottom - 0.5);
    const last = rest.length ? rest[rest.length - 1]! : headBottom;
    if (totalBox && last > headBottom + 1) {
      out.push({
        top: headBottom,
        bottom: last,
        splittable: rest.length > 1,
        lineTops: rest.filter((y) => y < last - 0.5),
        lineOrigin: rest[0],
        lineHeight: rest.length > 1 ? rest[1]! - rest[0]! : undefined,
        repeatHeader: headH,
      });
      out.push({ top: last, bottom: totalBox.bottom, keepWhole: true, repeatHeader: headH, guards: [{ top: last, bottom: totalBox.bottom }] });
    } else {
      out.push({
        top: headBottom,
        bottom: totalBox ? totalBox.bottom : noteBox.bottom,
        splittable: rest.length > 1,
        lineTops: rest.length > 1 ? rest : undefined,
        lineOrigin: rest[0] ?? headBottom,
        lineHeight: rest.length > 1 ? rest[1]! - rest[0]! : undefined,
        repeatHeader: headH,
        guards: totalBox ? [totalBox] : undefined,
      });
    }
  } else if (totalBox) {
    out.push({ ...totalBox, keepWhole: true, repeatHeader: headH, guards: [totalBox] });
  }
  return true;
}

function atomsFor(article: HTMLElement, pageH: number): PageAtom[] {
  const container =
    article.querySelector<HTMLElement>(":scope > .pp-frame > tbody > tr > td") ?? article;
  // The sheet clone drops the article padding and the sheet pad paints it.
  // Measure from the content edge so a break lands on a row, not a line inside it.
  const padTop = Number.parseFloat(getComputedStyle(container).paddingTop) || 0;
  const base = container.getBoundingClientRect().top + padTop;
  const box = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { top: r.top - base, bottom: r.bottom - base };
  };
  const out: PageAtom[] = [];
  for (const child of Array.from(container.children)) {
    if (child.tagName === "STYLE" || child.classList.contains("proposal-accred-footer")) continue;
    if (child.classList.contains("pp-schedule")) {
      const h = child.querySelector(":scope > .pp-h");
      if (h) out.push({ ...box(h), glueNext: true });
      const colhead = child.querySelector("tr.pp-colhead");
      // A few pixels under a repeated parts header so the first line is not covered.
      // Section notes do not carry this height. The header is only for part rows.
      const headH = colhead ? colhead.getBoundingClientRect().height + 4 : 0;
      const partsRoom = headH > 0 ? pageH - headH : pageH;
      const tbodies = Array.from(child.querySelectorAll("tbody"));
      for (let t = 0; t < tbodies.length; t += 1) {
        const tb = tbodies[t]!;
        if (tb.querySelector(":scope > tr.pp-grp-row")) {
          t = pushSectionHeading(out, tbodies, t, box, base, pageH, partsRoom) - 1;
          continue;
        }
        const rows = Array.from(tb.rows);
        const room = tb.classList.contains("pp-item") ? partsRoom : pageH;
        if (tb.classList.contains("pp-item")) {
          const whole = box(tb);
          if (whole.bottom > whole.top && whole.bottom - whole.top <= partsRoom) {
            out.push({ ...whole, repeatHeader: headH, keepWhole: true, guards: [whole] });
            continue;
          }
          if (pushTallItem(out, tb, box, base, headH)) continue;
        }
        for (let i = 0; i < rows.length; i += 1) {
          const tr = rows[i]!;
          const next = rows[i + 1];
          const row = box(tr);
          const nextBox = next ? box(next) : null;
          const withNext = nextBox ? nextBox.bottom - row.top : 0;
          const note = tr.classList.contains("pp-line-note") || tr.classList.contains("pp-section-blurb");
          const noteCell = note ? tr.querySelector("td") : null;
          const lines = noteCell ? textLineTops(noteCell, base) : [];
          let span = withNext;
          if (tr.classList.contains("pp-grp-row") && next?.classList.contains("pp-line")) {
            const follow = rows[i + 2];
            if (follow?.classList.contains("pp-line-note")) span = box(follow).bottom - row.top;
          }
          const lead = next?.classList.contains("pp-section-blurb") ? next : leadRowAfter(tb);
          const leadKeep = lead ? leadKeepBottom(lead, base, box(lead).bottom) : 0;
          const leadSpan = lead ? leadKeep - row.top : span;
          const glueLead = Boolean(lead) && leadSpan > 0 && leadSpan <= room;
          const followSpan = tr.classList.contains("pp-grp-row") ? followingItemSpan(tb, row.top, box) : 0;
          const glueHead = tr.classList.contains("pp-grp-row") && (glueLead || (!lead && ((span > 0 && span <= room) || (followSpan > 0 && followSpan <= room))));
          const glueLine = tr.classList.contains("pp-line") && Boolean(next?.classList.contains("pp-line-note"));
          const nextGroup = tb.nextElementSibling;
          const glueCols = tr.classList.contains("pp-colhead")
            && nextGroup != null
            && nextGroup.classList.contains("pp-item")
            && box(nextGroup).bottom - row.top <= pageH;
          const glueTotal = Boolean(next?.classList.contains("pp-grp-total")) && withNext > 0 && withNext <= partsRoom;
          const repeat = partRowRepeat(tr, headH);
          const atom: PageAtom = { ...row, repeatHeader: repeat, glueNext: glueHead || glueLine || glueCols || glueTotal || undefined };
          if (tb.classList.contains("pp-section-page") && tr.classList.contains("pp-grp-row")) atom.breakBefore = true;
          if (tr.classList.contains("pp-section-blurb")) {
            const paras = Array.from(tr.querySelectorAll(":scope .pp-note > p, :scope .pp-note > ol"));
            if (paras.length) {
              for (const para of paras) pushFlowBlock(out, para, base, box, pageH);
              continue;
            }
          }
          if (tr.classList.contains("pp-line-note") && lines.length > 1 && row.bottom - row.top > partsRoom) {
            const cut = lines[Math.min(3, lines.length - 1)]!;
            out.push({ top: row.top, bottom: cut, repeatHeader: 0 });
            out.push({
              top: cut,
              bottom: row.bottom,
              splittable: true,
              lineTops: lines.filter((y) => y >= cut - 0.5),
              lineOrigin: lines.find((y) => y >= cut - 0.5),
              lineHeight: lines.length > 4 ? lines[4]! - lines[3]! : undefined,
              repeatHeader: 0,
            });
            continue;
          }
          if (tr.classList.contains("pp-section-blurb") && lines.length > 3) {
            const cut = lines[3]!;
            out.push({ top: row.top, bottom: cut, repeatHeader: 0 });
            const rest: PageAtom = {
              top: cut,
              bottom: row.bottom,
              splittable: true,
              lineTops: lines.filter((y) => y >= cut - 0.5),
              lineOrigin: lines.find((y) => y >= cut - 0.5),
              lineHeight: lines.length > 4 ? lines[4]! - lines[3]! : undefined,
              repeatHeader: 0,
            };
            if (next?.classList.contains("pp-grp-total") && !glueTotal) {
              const last = lines[lines.length - 1]!;
              if (last > cut) {
                rest.bottom = last;
                rest.lineTops = lines.filter((y) => y >= cut - 0.5 && y < last - 0.5);
                out.push(rest);
                out.push({ top: last, bottom: row.bottom, glueNext: true, repeatHeader: 0 });
                continue;
              }
            }
            if (glueTotal) rest.glueNext = true;
            out.push(rest);
            continue;
          }
          if (lines.length > 1) {
            atom.splittable = true;
            atom.lineTops = lines;
            atom.lineOrigin = lines[0];
            atom.lineHeight = lines[1]! - lines[0]!;
          }
          if (next?.classList.contains("pp-grp-total") && !glueTotal && lines.length > 1) {
            const last = lines[lines.length - 1]!;
            atom.bottom = last;
            atom.lineTops = lines.filter((y) => y < last - 0.5);
            atom.splittable = (atom.lineTops?.length ?? 0) > 1;
            out.push(atom);
            out.push({ top: last, bottom: row.bottom, glueNext: true, repeatHeader: 0 });
            continue;
          }
          out.push(atom);
        }
      }
      continue;
    }
    if (child.classList.contains("pp-accept")) {
      // One block. It stays after the summary when the whole block fits on
      // that sheet, and otherwise moves whole. It is never sliced.
      out.push({ ...box(child), keepWhole: true });
      continue;
    }
    if (child.classList.contains("pp-terms")) {
      pushTermsAtoms(out, child, pageH, box);
      continue;
    }
    out.push(box(child));
  }
  return out;
}

/**
 * A note paragraph stays whole when it fits on a sheet. A taller paragraph
 * keeps its first lines with the section title and lets the rest flow.
 */
function pushFlowBlock(
  out: PageAtom[],
  el: Element,
  base: number,
  box: (el: Element) => { top: number; bottom: number },
  pageH: number,
) {
  const block = box(el);
  const tops = textLineTops(el, base);
  const tall = pageH > 0 && block.bottom - block.top > pageH;
  if (tall && tops.length > 3) {
    const cut = tops[3]!;
    out.push({ top: block.top, bottom: cut, repeatHeader: 0 });
    out.push({
      top: cut,
      bottom: block.bottom,
      splittable: true,
      lineTops: tops.filter((y) => y >= cut - 0.5),
      lineOrigin: tops.find((y) => y >= cut - 0.5),
      lineHeight: tops.length > 4 ? tops[4]! - tops[3]! : undefined,
      repeatHeader: 0,
    });
    return;
  }
  if (tall && tops.length > 1) {
    out.push({
      ...block,
      splittable: true,
      lineTops: tops,
      lineOrigin: tops[0],
      lineHeight: tops[1]! - tops[0]!,
      repeatHeader: 0,
    });
    return;
  }
  out.push({ ...block, repeatHeader: 0 });
}

/** Column header repeats only above a part row, not over a section note. */
function partRowRepeat(tr: Element, headH: number): number {
  if (!(headH > 0)) return 0;
  if (tr.classList.contains("pp-line")) return headH;
  if (tr.classList.contains("pp-grp-total")) return headH;
  return 0;
}

function leadRowAfter(tb: Element): HTMLTableRowElement | null {
  const following = tb.nextElementSibling;
  if (!following || following.tagName !== "TBODY") return null;
  const row = following.querySelector("tr.pp-section-lead");
  return row instanceof HTMLTableRowElement ? row : null;
}

/** Height from a heading through the next line item, when that item is its own group. */
function followingItemSpan(
  tb: Element,
  top: number,
  box: (el: Element) => { top: number; bottom: number },
): number {
  const following = tb.nextElementSibling;
  if (!following || following.tagName !== "TBODY" || following.classList.contains("pp-section-note")) return 0;
  if (following.classList.contains("pp-colhead")) {
    const item = following.nextElementSibling;
    const bottom = item && item.classList.contains("pp-item") ? box(item).bottom : box(following).bottom;
    return bottom - top;
  }
  if (following.classList.contains("pp-item")) return box(following).bottom - top;
  const rows = Array.from((following as HTMLTableSectionElement).rows);
  const first = rows[0];
  if (!first) return 0;
  let bottom = box(first).bottom;
  const second = rows[1];
  if (first.classList.contains("pp-line") && second?.classList.contains("pp-line-note")) bottom = box(second).bottom;
  return bottom - top;
}

/** Bottom of the first lines of a section note, so the header stays with them. */
function leadKeepBottom(row: Element, base: number, bottom: number): number {
  const cell = row.querySelector("td");
  const lines = cell ? textLineTops(cell, base) : [];
  if (lines.length > 3) return lines[3]!;
  return bottom;
}

/** Measured top of each text line box, in the article's content coordinates. */
function textLineTops(cell: Element, base: number): number[] {
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  const found: number[] = [];
  let node = walker.nextNode();
  while (node) {
    if (node.textContent?.trim()) {
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (!(rect.height > 0) || !(rect.width > 0)) continue;
        found.push(rect.top - base);
      }
    }
    node = walker.nextNode();
  }
  found.sort((a, b) => a - b);
  // Rects of one line can differ by a couple of pixels. Treating that gap as
  // a new line is how a heading or a detail line was sliced through the glyphs.
  const lines: number[] = [];
  for (const y of found) {
    if (!lines.length || y - lines[lines.length - 1]! > 4) lines.push(y);
  }
  return lines;
}

/** Terms stay one box when they fit. A taller section splits on packed column boxes, never through a column. */
function pushTermsAtoms(
  out: PageAtom[],
  child: Element,
  pageH: number,
  box: (el: Element) => { top: number; bottom: number },
) {
  const whole = box(child);
  if (pageH > 0 && whole.bottom - whole.top <= pageH) {
    out.push(whole);
    return;
  }
  const parts = Array.from(child.children).filter((el) => el.tagName !== "STYLE") as HTMLElement[];
  const pres = parts.filter((el) => el.tagName === "PRE");
  const heads = parts.filter((el) => el.tagName !== "PRE");
  const firstPre = pres[0];
  const anchor = heads[0] ?? firstPre;
  const groupFits = Boolean(
    anchor && firstPre && box(firstPre).bottom - Math.min(box(anchor).top, whole.top) <= pageH,
  );
  heads.forEach((head, i) => {
    const b = box(head);
    out.push({
      top: i === 0 ? whole.top : b.top,
      bottom: b.bottom,
      glueNext: groupFits && pres.length > 0,
    });
  });
  for (const pre of pres) out.push(box(pre));
}

/**
 * A terms section taller than a sheet is packed into column boxes that each
 * fit on one sheet, in reading order. A single multi-column box cannot flow
 * across sheets without clipping every column or repeating the block.
 */
function packTerms(article: HTMLElement, pageH: number) {
  const section = article.querySelector<HTMLElement>(".pp-terms");
  if (!section || !(pageH > 0)) return;
  const pres = Array.from(section.querySelectorAll(":scope > pre"));
  if (pres.length !== 1) return;
  const pre = pres[0] as HTMLElement;
  if (pre.dataset.ppChunk === "1") return;
  if (section.getBoundingClientRect().height <= pageH) return;
  const preBox = pre.getBoundingClientRect();
  const before = preBox.top - section.getBoundingClientRect().top;
  const firstMax = pageH - before - 4;
  const nextMax = pageH - 8;
  const paragraphs = (pre.textContent ?? "").split(/\n{2,}/);
  const probe = pre.cloneNode(false) as HTMLElement;
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  probe.style.width = `${preBox.width}px`;
  probe.style.margin = "0";
  section.appendChild(probe);
  const heightOf = (text: string) => {
    probe.textContent = text;
    return probe.getBoundingClientRect().height;
  };
  const chunks = packMeasuredChunks(paragraphs, firstMax, nextMax, heightOf);
  probe.remove();
  if (chunks.length <= 1) {
    pre.dataset.ppChunk = "1";
    return;
  }
  const frag = document.createDocumentFragment();
  for (const text of chunks) {
    const el = document.createElement("pre");
    el.dataset.ppChunk = "1";
    el.textContent = text;
    frag.appendChild(el);
  }
  pre.replaceWith(frag);
}

/**
 * Screen preview of the proposal: one Letter sheet per printed page, with a
 * gap between sheets. Each sheet shows only the slice assigned to it. The
 * same sheets are what the browser prints.
 */
export function ProposalPageGuides({
  ready,
  children,
  sectionPrints = EMPTY_PRINTS,
}: {
  ready: boolean;
  children: ReactNode;
  /** Sections whose images print after that section. Empty leaves the sheets unchanged. */
  sectionPrints?: readonly SectionPrintRequest[];
}) {
  const measureRef = useRef<HTMLDivElement>(null);
  const workRef = useRef<HTMLElement | null>(null);
  const [gen, setGen] = useState(0);
  const [plans, setPlans] = useState<PlannedSheet<PageSlice>[]>([{ kind: "content", slice: BLANK }]);
  const [acceptBox, setAcceptBox] = useState<{ top: number; bottom: number } | null>(null);
  const [pageH, setPageH] = useState(() => printableHeightPx(false));
  const [hasFooter, setHasFooter] = useState(false);

  useEffect(() => {
    if (!ready) return;
    const source = measureRef.current?.querySelector<HTMLElement>(".proposal-page");
    if (!source) return;
    let cancelled = false;
    const clip = document.createElement("div");
    clip.className = "pp-work-clip";
    const holder = document.createElement("div");
    holder.className = "pp-work";
    holder.setAttribute("aria-hidden", "true");
    const work = source.cloneNode(true) as HTMLElement;
    holder.appendChild(work);
    clip.appendChild(holder);
    document.body.appendChild(clip);
    let token = 0;
    const apply = () => {
      const my = ++token;
      const finish = () => {
        if (cancelled || my !== token) return;
        const footer = work.classList.contains("pp-has-footer");
        const h = printableHeightPx(footer);
        packTerms(work, h);
        const next = pageSlices(atomsFor(work, h), h);
        const slices = next.length ? next : [BLANK];
        const placements: SectionImagePlacement[] = [];
        for (const section of sectionPrints) {
          if (!section.printImages || section.images.length === 0) continue;
          const endY = sectionEndY(work, section.sectionId) ?? Number.POSITIVE_INFINITY;
          placements.push({
            sectionId: section.sectionId,
            title: section.title,
            endY,
            resumeY: trailingResumeY(work, endY),
            printImages: true,
            images: section.images,
          });
        }
        const accept = acceptanceBox(work);
        workRef.current = work;
        setHasFooter(footer);
        setPageH(h);
        setAcceptBox(accept);
        setPlans(holdAcceptanceWhole(planSectionImageSheets(slices, placements), accept ?? { top: 0, bottom: 0 }, h));
        setGen((n) => n + 1);
      };
      const imgs = Array.from(work.querySelectorAll("img"));
      if (imgs.every((img) => img.complete)) finish();
      else {
        void Promise.all(
          imgs.map(
            (img) =>
              img.complete
                ? Promise.resolve()
                : new Promise<void>((done) => {
                    img.addEventListener("load", () => done(), { once: true });
                    img.addEventListener("error", () => done(), { once: true });
                  }),
          ),
        ).then(finish);
      }
    };
    apply();
    const ro = new ResizeObserver(() => apply());
    ro.observe(work);
    return () => {
      cancelled = true;
      ro.disconnect();
      clip.remove();
      workRef.current = null;
    };
  }, [ready, sectionPrints]);

  return (
    <div className="pp-preview">
      <div className="pp-measure" ref={measureRef}>
        {children}
      </div>
      <div className="pp-image-preload" aria-hidden="true">
        {sectionPrints.flatMap((section) =>
          section.printImages
            ? section.images.map((image) => (
                <img key={`${section.sectionId}-${image.id}`} src={image.src} alt="" data-section-image-preload="" />
              ))
            : [],
        )}
      </div>
      <div className="pp-sheets" aria-label="Proposal pages">
        {gen > 0
          ? plans.map((plan, i) =>
              plan.kind === "image" ? (
                <SectionImageSheet
                  key={`${gen}-image-${plan.sectionId}-${plan.index}`}
                  workRef={workRef}
                  gen={gen}
                  caption={plan.caption}
                  src={plan.src}
                  width={plan.width}
                  height={plan.height}
                  index={i}
                  total={plans.length}
                  hasFooter={hasFooter}
                  pageH={pageH}
                />
              ) : (
                <ProposalSheet
                  key={`${gen}-${i}-${plan.slice.contentStart}`}
                  workRef={workRef}
                  slice={plan.slice}
                  pageH={pageH}
                  hasFooter={hasFooter}
                  index={i}
                  total={plans.length}
                  ready={ready}
                  gen={gen}
                  acceptBox={acceptBox}
                />
              ),
            )
          : null}
      </div>
    </div>
  );
}

function ProposalSheet({
  workRef,
  slice,
  pageH,
  hasFooter,
  index,
  total,
  ready,
  gen,
  acceptBox,
}: {
  workRef: RefObject<HTMLElement | null>;
  slice: PageSlice;
  pageH: number;
  hasFooter: boolean;
  index: number;
  total: number;
  ready: boolean;
  gen: number;
  /** When set, this sheet paints the block only if its slice contains the whole block. */
  acceptBox: { top: number; bottom: number } | null;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const footRef = useRef<HTMLDivElement>(null);
  const runRef = useRef<HTMLParagraphElement>(null);
  const bottom = hasFooter ? PRINT_PAGE.bottomFooterIn : PRINT_PAGE.bottomIn;
  const head = slice.repeatHeader > 0 ? slice.repeatHeader : 0;
  // Clip to [contentStart, contentEnd). Starting at pageStart left the previous
  // line under the repeated header, and print still extracted that hidden text.
  // The repeated header and the clip share the window, so the clip cannot run
  // into the footer band.
  const origin = slice.contentStart;
  const room = Math.max(0, pageH - head);
  const clip = Number.isFinite(slice.contentEnd) ? Math.min(room, Math.max(0, slice.contentEnd - origin)) : undefined;

  useEffect(() => {
    if (!ready) return;
    const source = workRef.current;
    const host = hostRef.current;
    if (!source || !host) return;
    const clone = source.cloneNode(true) as HTMLElement;
    clone.style.padding = "0";
    clone.style.margin = "0";
    clone.style.minHeight = "0";
    clone.style.maxWidth = "none";
    clone.style.width = "100%";
    clone.style.boxShadow = "none";
    clone.style.transform = "none";
    host.replaceChildren(clone);
    // Measure from the same content edge atomsFor uses, then shift so this
    // slice's first pixel sits on the host. A fixed translate of contentStart
    // left the heading or the detail line a few pixels across the cut.
    const originEl = clone.querySelector<HTMLElement>(":scope > .pp-frame > tbody > tr > td") ?? clone;
    const padTop = Number.parseFloat(getComputedStyle(originEl).paddingTop) || 0;
    const delta = originEl.getBoundingClientRect().top + padTop - host.getBoundingClientRect().top;
    clone.style.transform = `translateY(${-(slice.contentStart + delta)}px)`;
    if (Number.isFinite(slice.contentEnd)) {
      const end = slice.contentEnd;
      const base = originEl.getBoundingClientRect().top + padTop;
      const placed = Array.from(clone.querySelectorAll<HTMLElement>("tr, .pp-letterhead, .pp-titleblock, .pp-scope, .pp-notes, .pp-close, .pp-h"), (el) => {
        const rect = el.getBoundingClientRect();
        return { el, top: rect.top - base, bottom: rect.bottom - base };
      });
      for (const row of placed) {
        // Later rows leave the flow. Earlier rows stay put so the slice does not jump.
        if (row.top >= end - 0.5) row.el.style.display = "none";
        else if (row.bottom <= slice.contentStart + 0.5) row.el.style.visibility = "hidden";
      }
    }
    // The accreditation strip is the sheet footer, once. Leaving it in the
    // cloned flow paints a second row wherever the copy ends.
    clone.querySelectorAll(".proposal-accred-footer").forEach((node) => node.remove());
    const accept = clone.querySelector(".pp-accept");
    if (accept && acceptBox) {
      const end = Number.isFinite(slice.contentEnd) ? slice.contentEnd : Number.POSITIVE_INFINITY;
      const owns = slice.contentStart <= acceptBox.top + 1 && end >= acceptBox.bottom - 1;
      if (!owns) accept.remove();
    }
    host.replaceChildren(clone);
    const overlay = overlayRef.current;
    if (overlay) {
      overlay.replaceChildren();
      if (slice.repeatHeader > 0) {
        const table = clone.querySelector(".pp-schedule table");
        const colhead = table?.querySelector("tr.pp-colhead");
        const thead = table?.querySelector("thead");
        if (table && (colhead || thead)) {
          const wrap = document.createElement("table");
          wrap.className = "pp-table";
          const cols = table.querySelector("colgroup");
          if (cols) wrap.appendChild(cols.cloneNode(true));
          if (colhead) {
            const body = document.createElement("tbody");
            const copy = colhead.cloneNode(true) as HTMLElement;
            copy.style.visibility = "visible";
            body.appendChild(copy);
            wrap.appendChild(body);
          } else if (thead) {
            wrap.appendChild(thead.cloneNode(true));
          }
          overlay.appendChild(wrap);
        }
      }
    }
    const foot = footRef.current;
    if (foot) {
      const accred = source.querySelector(".proposal-accred-footer");
      foot.replaceChildren(accred ? (accred.cloneNode(true) as HTMLElement) : document.createTextNode(""));
    }
    if (runRef.current) runRef.current.textContent = source.dataset.runfoot ?? "";
    seatSignature(host, pageH);
  }, [ready, gen, pageH, slice.pageStart, slice.contentStart, slice.contentEnd, slice.repeatHeader, workRef, acceptBox]);

  return (
    <article className="pp-sheet" data-testid="proposal-sheet" aria-label={`Page ${index + 1} of ${total}`}>
      <div
        className="pp-sheet-pad"
        style={{ padding: `${PRINT_PAGE.topIn}in ${PRINT_PAGE.sideIn}in ${bottom}in` }}
      >
        <div className="pp-sheet-window" style={{ height: pageH }}>
          <div
            ref={hostRef}
            className="pp-sheet-host"
            style={{ marginTop: head, ...(clip != null ? { height: clip } : {}) }}
          />
          <div
            ref={overlayRef}
            className="pp pp-sheet-repeat"
            style={{ height: slice.repeatHeader > 0 ? slice.repeatHeader : 0 }}
          />
        </div>
        {hasFooter ? <div ref={footRef} className="pp-sheet-foot" /> : null}
      </div>
      <p ref={runRef} className="pp-sheet-run" />
      <p className="pp-sheet-page">Page {index + 1} of {total}</p>
    </article>
  );
}

/**
 * When this sheet ends on the acceptance block and the page still has room,
 * drop that whole block to the bottom. Acceptance stays above the terms.
 * The open gap is above the block, and the block ends just clear of the
 * accreditation marks. The measure copy is unchanged, so the page breaks
 * stay where they were.
 */
function seatSignature(host: HTMLElement, pageH: number) {
  const sign = host.querySelector<HTMLElement>(".pp-accept") ?? host.querySelector<HTMLElement>(".pp-sign");
  const frame = host.parentElement;
  if (!sign || !frame || !(pageH > 0)) return;
  const frameBox = frame.getBoundingClientRect();
  // A narrow screen scales the sheet. Rects are visual; the margin has to
  // stay in layout pixels so the printed page matches the desktop seat.
  const scale = previewLayoutScale(frameBox.width, frame.offsetWidth);
  const frameTop = frameBox.top;
  const signBox = sign.getBoundingClientRect();
  const clipped = host.style.height !== "";
  const page = host.querySelector<HTMLElement>(".proposal-page");
  const rawSlice = clipped
    ? host.getBoundingClientRect().bottom - frameTop
    : (page?.getBoundingClientRect().bottom ?? signBox.bottom) - frameTop;
  const push = signatureDropPx({
    pageH,
    signTop: unscaledPreviewPx(signBox.top - frameTop, scale),
    signBottom: unscaledPreviewPx(signBox.bottom - frameTop, scale),
    sliceBottom: unscaledPreviewPx(rawSlice, scale),
  });
  if (push <= 0) return;
  const current = Number.parseFloat(getComputedStyle(sign).marginTop) || 0;
  sign.style.marginTop = `${current + push}px`;
  if (clipped) {
    const bottom = unscaledPreviewPx(
      sign.getBoundingClientRect().bottom - host.getBoundingClientRect().top,
      scale,
    );
    host.style.height = `${Math.min(pageH, Math.ceil(bottom))}px`;
  }
}

/** Kept so a caller can still ask where the breaks fall. */
export function previewBreaks(article: HTMLElement): number[] {
  const pageH = printableHeightPx(article.classList.contains("pp-has-footer"));
  return pageBreaks(atomsFor(article, pageH), pageH);
}
