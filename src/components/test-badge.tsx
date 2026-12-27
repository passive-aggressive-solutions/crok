import { cn } from "@/lib/cn";

/** Small, muted marker for rows flagged as test data (is_test). Renders nothing otherwise. */
export function TestBadge({ on, className }: { on: boolean | undefined; className?: string }) {
  if (!on) return null;
  return (
    <span
      title="Test data"
      data-testid="test-badge"
      className={cn(
        "inline-flex shrink-0 items-center rounded-sm border border-border px-1 text-[9px] font-medium uppercase leading-4 tracking-wider text-subtle",
        className,
      )}
    >
      Test
    </span>
  );
}
