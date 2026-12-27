/**
 * Screen layout for the estimate Prices popover.
 * The width, the viewport clamp, and the row label. Unit prices are still
 * written only through section-prices-core, on the unlocked draft lines.
 */

export const PRICE_POPOVER_WIDTH = 560;
export const PRICE_POPOVER_INSET = 8;
export const PRICE_POPOVER_GAP = 4;

/** A little room so a border does not push the note past the viewport. */
const PANE_SLACK = 2;

export type PricePopoverFrame = {
  left: number;
  width: number;
  /** Set when the popover opens under the button. */
  top: number | null;
  /** Set when the popover opens above the button. Distance from the viewport bottom. */
  bottom: number | null;
  maxHeight: number;
};

export function pricePopoverFrame(input: {
  anchorTop: number;
  anchorBottom: number;
  anchorLeft: number;
  viewportWidth: number;
  viewportHeight: number;
  width?: number;
}): PricePopoverFrame {
  const margin = PRICE_POPOVER_INSET;
  const gap = PRICE_POPOVER_GAP;
  const viewportWidth = Math.max(0, num(input.viewportWidth));
  const viewportHeight = Math.max(0, num(input.viewportHeight));
  const preferred = Math.max(0, num(input.width ?? PRICE_POPOVER_WIDTH));
  const width = Math.min(preferred, Math.max(0, viewportWidth - margin * 2));
  let left = num(input.anchorLeft);
  if (left + width > viewportWidth - margin) left = viewportWidth - width - margin;
  if (left < margin) left = margin;

  const belowTop = num(input.anchorBottom) + gap;
  const spaceBelow = Math.max(0, viewportHeight - margin - Math.max(belowTop, margin));
  const spaceAbove = Math.max(0, num(input.anchorTop) - gap - margin);
  if (spaceBelow >= spaceAbove) {
    const top = Math.max(margin, belowTop);
    return {
      left,
      width,
      top,
      bottom: null,
      maxHeight: Math.max(0, viewportHeight - margin - top),
    };
  }
  const bottom = Math.max(margin, viewportHeight - num(input.anchorTop) + gap);
  return {
    left,
    width,
    top: null,
    bottom,
    maxHeight: Math.max(0, viewportHeight - bottom - margin),
  };
}

export type PricePopoverPanes = {
  /** Null when the checklist already fits. Otherwise the border-box max height. */
  sectionsMax: number | null;
  /** Null when the item list already fits. Otherwise the border-box max height. */
  itemsMax: number | null;
};

/**
 * Split the popover's free space between the section checklist and the item list.
 * Each pane scrolls on its own. A short pane stays at its content height.
 */
export function pricePopoverPanes(input: {
  maxHeight: number;
  chrome: number;
  sectionsHeight: number;
  itemsHeight: number;
}): PricePopoverPanes {
  const room = Math.max(0, Math.floor(num(input.maxHeight) - num(input.chrome)) - PANE_SLACK);
  const sections = Math.max(0, Math.ceil(num(input.sectionsHeight)));
  const items = Math.max(0, Math.ceil(num(input.itemsHeight)));
  if (sections + items <= room) return { sectionsMax: null, itemsMax: null };
  const sectionsSlot = Math.min(sections, Math.max(room / 2, room - items));
  const sectionsMax = Math.floor(Math.min(sections, Math.max(0, sectionsSlot)));
  const itemsMax = Math.floor(Math.min(items, Math.max(0, room - sectionsMax)));
  return {
    sectionsMax: sectionsMax < sections ? sectionsMax : null,
    itemsMax: itemsMax < items ? itemsMax : null,
  };
}

export type PriceRowLabelParts = {
  part: string;
  description: string;
};

function collapsedPriceText(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

/** One label. The same part code and description are not printed twice. */
export function priceRowLabelParts(partNumber: string, description: string): PriceRowLabelParts {
  const part = collapsedPriceText(partNumber);
  const text = collapsedPriceText(description);
  if (part !== "" && text !== "" && part.toLowerCase() === text.toLowerCase()) {
    return { part: "", description: text };
  }
  return { part, description: text };
}

export function priceRowLabel(partNumber: string, description: string): string {
  const parts = priceRowLabelParts(partNumber, description);
  if (parts.part && parts.description) return `${parts.part} ${parts.description}`;
  return parts.part || parts.description || "Item";
}

function num(value: number): number {
  return Number.isFinite(value) ? value : 0;
}
