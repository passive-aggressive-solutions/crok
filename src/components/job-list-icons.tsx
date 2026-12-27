import { useQuery } from "@tanstack/react-query";
import { Info, Star, StickyNote } from "lucide-react";
import { useState, type MouseEvent, type ReactNode } from "react";
import { JobFinancialsPanel } from "@/components/job-financials";
import { Popover } from "@/components/ui/dialog";
import { getJobFinancials } from "@/lib/job-financials";
import { NOT_TRACKED, formatCivilDate } from "@/lib/job-financials-core";
import { formatPct } from "@/lib/money";
import type { FieldJobSummary } from "@/lib/field-jobs";

function piePath(ratio: number): string {
  const p = Math.max(0, Math.min(1, ratio));
  if (p <= 0) return "";
  if (p >= 0.999) return "M8 2 A6 6 0 1 1 7.999 2 Z";
  const angle = p * Math.PI * 2 - Math.PI / 2;
  const x = 8 + 6 * Math.cos(angle);
  const y = 8 + 6 * Math.sin(angle);
  return `M 8 8 L 8 2 A 6 6 0 ${p > 0.5 ? 1 : 0} 1 ${x} ${y} Z`;
}

function IconButton({
  label,
  pressed,
  testId,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  testId: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      data-testid={testId}
      onClick={onClick}
      className="inline-flex h-10 w-8 shrink-0 items-center justify-center rounded-sm text-fg hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-2 sm:h-7"
    >
      {children}
    </button>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  const text = value.trim() ? value.trim() : NOT_TRACKED;
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 text-xs">
      <dt className="text-right text-muted">{label}</dt>
      <dd className="min-w-0 text-fg">{text}</dd>
    </div>
  );
}

/** Star, pie, info, and note on one job row. The pie is omitted unless this person may see financials. */
export function JobListIcons({
  job,
  favorite,
  showPie,
  projectComplete,
  onFavorite,
}: {
  job: FieldJobSummary;
  favorite: boolean;
  showPie: boolean;
  projectComplete: number | null | undefined;
  onFavorite: (on: boolean) => void;
}) {
  const [open, setOpen] = useState<null | { kind: "pie" | "info" | "note"; x: number; y: number }>(null);
  const finQ = useQuery({
    queryKey: ["job-financials", job.id],
    queryFn: () => getJobFinancials({ data: { fieldJobId: job.id } }),
    enabled: open?.kind === "pie",
  });
  const at = (event: MouseEvent<HTMLButtonElement>, kind: "pie" | "info" | "note") => {
    const rect = event.currentTarget.getBoundingClientRect();
    setOpen((cur) => (cur?.kind === kind ? null : { kind, x: rect.left, y: rect.bottom + 4 }));
  };
  const hasNotes = job.notes.trim().length > 0;
  const pieLabel =
    projectComplete == null
      ? "Project complete, not tracked yet"
      : `Project complete, ${formatPct(projectComplete)}`;
  const noteLabel = hasNotes ? "Notes, 1 saved" : "Notes, none yet";
  return (
    <div className="flex shrink-0 items-center" data-testid="job-row-icons" role="group" aria-label={`Actions for ${job.number}`}>
      <IconButton
        label={favorite ? "Remove favorite" : "Add favorite"}
        pressed={favorite}
        testId="job-fav"
        onClick={() => onFavorite(!favorite)}
      >
        <Star aria-hidden className="size-3.5" fill={favorite ? "currentColor" : "none"} />
      </IconButton>
      {showPie ? (
        <IconButton label={pieLabel} testId="job-pie" onClick={(event) => at(event, "pie")}>
          <svg viewBox="0 0 16 16" width="16" height="16" className="size-3.5" aria-hidden>
            <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
            {projectComplete != null && projectComplete > 0 ? <path d={piePath(projectComplete)} fill="currentColor" /> : null}
          </svg>
        </IconButton>
      ) : null}
      <IconButton label="Job details" testId="job-info" onClick={(event) => at(event, "info")}>
        <Info aria-hidden className="size-3.5" />
      </IconButton>
      <IconButton label={noteLabel} testId="job-note" onClick={(event) => at(event, "note")}>
        <span className="relative inline-flex">
          <StickyNote aria-hidden className="size-3.5" fill={hasNotes ? "currentColor" : "none"} />
          {hasNotes ? (
            <span className="absolute -right-1.5 -top-1.5 inline-flex h-3 min-w-3 items-center justify-center rounded-sm border border-fg bg-bg px-px text-[8px] font-bold leading-none">
              1
            </span>
          ) : null}
        </span>
      </IconButton>
      {open?.kind === "pie" ? (
        <Popover x={open.x} y={open.y} label={`Financials for ${job.number}`} onClose={() => setOpen(null)}>
          <div data-testid="job-pie-popover" className="max-w-[22rem]">
            <p className="text-xs font-semibold">{job.number}</p>
            {finQ.isPending ? <p className="mt-2 text-sm text-muted">Loading financials…</p> : null}
            {finQ.isError ? (
              <p role="alert" className="mt-2 text-sm text-fg">{finQ.error instanceof Error ? finQ.error.message : "Could not load financials."}</p>
            ) : null}
            {finQ.data ? <div className="mt-2"><JobFinancialsPanel panel={finQ.data} summary /></div> : null}
          </div>
        </Popover>
      ) : null}
      {open?.kind === "info" ? (
        <Popover x={open.x} y={open.y} label={`Details for ${job.number}`} onClose={() => setOpen(null)}>
          <dl className="space-y-1" data-testid="job-info-popover">
            <Fact label="Number" value={job.number} />
            <Fact label="Name" value={job.name} />
            <Fact label="Customer" value={job.client} />
            <Fact label="Project Manager" value={job.pmName} />
            <Fact label="Plant" value={job.officeName} />
            <Fact label="Status" value={job.status} />
            <Fact label="Start" value={job.jobStart ? formatCivilDate(job.jobStart) : ""} />
            <Fact label="Finish" value={job.jobFinish ? formatCivilDate(job.jobFinish) : ""} />
          </dl>
        </Popover>
      ) : null}
      {open?.kind === "note" ? (
        <Popover x={open.x} y={open.y} label={`Notes for ${job.number}`} onClose={() => setOpen(null)}>
          <div data-testid="job-note-popover">
            <p className="text-xs font-semibold">Notes</p>
            <p className="mt-1 whitespace-pre-wrap text-sm">{hasNotes ? job.notes : "No notes yet."}</p>
          </div>
        </Popover>
      ) : null}
    </div>
  );
}
