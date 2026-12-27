import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { jobCardStorageKey, readJobCardOpen, writeJobCardOpen, type JobCard } from "@/lib/job-cards-core";

/** Estimate Details, Job info, Schedule, Markup, and Cost share this control. */
export const jobCardToggleClass = "inline-flex h-8 shrink-0 items-center gap-1.5 text-sm font-medium";

/** Collapsed rows inside Estimate Details share this height. */
export const estimateDetailRowClass = "flex h-10 min-w-0 items-center gap-2 px-3";

export function JobCardToggle({
  open,
  onClick,
  testId,
  controls,
  children,
}: {
  open: boolean;
  onClick: () => void;
  testId: string;
  controls?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={jobCardToggleClass}
      aria-expanded={open}
      aria-controls={controls}
      data-testid={testId}
      onClick={onClick}
    >
      <ChevronDown className={cn("size-4 text-muted", open ? "rotate-180" : "")} />
      {children}
    </button>
  );
}

/** Starts closed, then uses this person's remembered choice. Schedule uses the same default. */
export function useJobCardOpen(card: JobCard) {
  const { user } = useCurrentUserState();
  const cardKey = jobCardStorageKey(user?.id ?? "", card);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const stored = readJobCardOpen(localStorage.getItem(cardKey));
    if (stored != null) setOpen(stored);
  }, [cardKey]);
  function toggle() {
    setOpen((value) => {
      const next = !value;
      writeJobCardOpen(cardKey, next);
      return next;
    });
  }
  return { open, toggle };
}
