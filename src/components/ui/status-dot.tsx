import { cn } from "@/lib/cn";

const TONE = {
  ok: "bg-ok text-primary-fg",
  warn: "bg-warn text-primary-fg",
  danger: "bg-danger text-primary-fg",
  info: "bg-assist text-primary-fg",
  muted: "bg-muted text-primary-fg",
  off: "border border-border-strong bg-transparent text-muted",
} as const;

const MARK = {
  ok: "✓",
  warn: "!",
  danger: "×",
  info: "i",
  muted: "·",
  off: "–",
} as const;

export type StatusTone = keyof typeof TONE;

/** A status mark with a glyph, so the state is not color alone. */
export function StatusDot({
  tone,
  label,
  className,
}: {
  tone: StatusTone;
  label: string;
  className?: string;
}) {
  return (
    <span
      className={cn("status-dot", TONE[tone], className)}
      aria-label={label}
      title={label}
      data-tone={tone}
    >
      <span aria-hidden>{MARK[tone]}</span>
    </span>
  );
}
