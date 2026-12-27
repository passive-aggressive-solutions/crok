import { useEffect, useRef, type KeyboardEvent, type FocusEvent } from "react";
import { cn } from "@/lib/cn";

/** Grows with the text. Width grows only after the line still overflows. */
export function FitField({
  value,
  onChange,
  ariaLabel,
  placeholder,
  className,
  readOnly = false,
  /** Stay on the class height. The add-line description uses this so it does not grow. */
  lockHeight = false,
  /**
   * Shortest rendered height, in pixels. A single line stays on this floor.
   * Wrapped text grows past it. scrollHeight omits the border, so the floor
   * is what keeps a one-line field on the 44px add-line row.
   */
  floorPx,
  testId,
  onFocus,
  onBlur,
  onKeyDown,
}: {
  value: string;
  onChange?: (value: string) => void;
  ariaLabel: string;
  placeholder?: string;
  className?: string;
  readOnly?: boolean;
  lockHeight?: boolean;
  floorPx?: number;
  testId?: string;
  onFocus?: (event: FocusEvent<HTMLTextAreaElement>) => void;
  onBlur?: (event: FocusEvent<HTMLTextAreaElement>) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (lockHeight) {
      el.style.height = "";
      el.style.width = "";
      return;
    }
    el.style.height = "0px";
    el.style.width = "";
    if (floorPx != null) {
      const box = getComputedStyle(el);
      const border = (Number.parseFloat(box.borderTopWidth) || 0) + (Number.parseFloat(box.borderBottomWidth) || 0);
      const needed = el.scrollHeight + border;
      el.style.height = `${Math.max(needed, floorPx)}px`;
      return;
    }
    el.style.height = `${el.scrollHeight}px`;
    if (el.scrollWidth > el.clientWidth + 2) el.style.width = `${Math.min(el.scrollWidth + 12, 36 * 16)}px`;
  }, [value, lockHeight, floorPx]);
  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      readOnly={readOnly}
      placeholder={placeholder}
      aria-label={ariaLabel}
      data-testid={testId}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
      className={cn(
        "box-border min-h-8 w-full resize-none overflow-hidden rounded-sm border border-border bg-surface px-2 py-1.5 text-sm leading-5 text-fg",
        className,
      )}
      onChange={(event) => onChange?.(event.target.value)}
    />
  );
}
