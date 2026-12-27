import type { ReactNode } from "react";
import { noticeMode, visibleNoticeIndexes } from "@/lib/shell-notices";

export type NoticeFlipItem = {
  id: string;
  text: string;
  tone: { border: string; background: string };
  /** Severity word, so the banner is not color alone. */
  label?: string;
  className?: string;
  actions?: ReactNode;
};

/**
 * One notice stays still. Several flip about every 5 seconds.
 * Hover and focus pause the flip. Reduced motion stacks the lines with no animation.
 */
export function NoticeFlip({
  items,
  index,
  reducedMotion,
  onPause,
}: {
  items: NoticeFlipItem[];
  index: number;
  reducedMotion: boolean;
  onPause: (paused: boolean) => void;
}) {
  const mode = noticeMode(items.length, reducedMotion);
  if (mode === "empty") return null;
  const shown = visibleNoticeIndexes(items.length, index, reducedMotion).map((i) => items[i]!);
  return (
    <div
      className="max-h-28 overflow-y-auto border-b border-border"
      data-testid="banner-bar"
      data-help="banner-bar"
      data-notice-mode={mode}
      data-hover-pause=""
      onMouseEnter={() => onPause(true)}
      onMouseLeave={() => onPause(false)}
      onFocus={() => onPause(true)}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        onPause(false);
      }}
    >
      {shown.map((item) => (
        <div
          key={item.id}
          data-testid="notice-text"
          data-notice-id={item.id}
          className={`flex min-h-9 flex-wrap items-center gap-2 px-3 py-1.5 text-sm text-fg ${mode === "flip" ? "notice-flip-in" : ""} ${item.className ?? ""}`}
          style={{ background: item.tone.background, boxShadow: `inset 3px 0 0 ${item.tone.border}` }}
        >
          {item.label ? (
            <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wide">{item.label}</span>
          ) : null}
          <p className="min-w-0 flex-1 break-words">{item.text}</p>
          {item.actions}
        </div>
      ))}
    </div>
  );
}
