import { useMutation } from "@tanstack/react-query";
import { JobCardToggle, estimateDetailRowClass } from "@/components/job-card-toggle";
import { useEffect, useState, type ReactNode } from "react";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { jobCardStorageKey, readJobCardOpen, writeJobCardOpen } from "@/lib/job-cards-core";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { bidIsHeld, wonCopyIsLocked } from "@/lib/accepted-estimate-lock";
import { cn } from "@/lib/cn";
import { addSchedule, deleteSchedule } from "@/lib/jobs";
import {
  scheduleChart,
  scheduleGroups,
  scheduleRollupSummary,
  scheduleRowDates,
  scheduleSummaryLine,
  scheduleTracksPercent,
  type DatedScheduleRow,
  type ScheduleSectionRef,
} from "@/lib/section-schedule-core";
import type { Job } from "@/lib/types";

function planRows(job: Job): DatedScheduleRow[] {
  return job.schedule.map((row) => ({
    id: row.id,
    name: row.name,
    startOn: row.startOn,
    finishOn: row.finishOn,
    estimateSectionId: row.estimateSectionId ?? null,
  }));
}

function sectionRefs(job: Job): ScheduleSectionRef[] {
  return (job.sections ?? []).map((section) => ({
    id: section.id,
    name: section.name,
    sortOrder: section.sortOrder,
  }));
}

export function ScheduleGantt({ rows, sections }: { rows: readonly DatedScheduleRow[]; sections: readonly ScheduleSectionRef[] }) {
  const chart = scheduleChart(rows, sections);
  if (!chart) return null;
  const labelW = 148;
  const width = 720;
  const plot = width - labelW - 8;
  const rowH = 22;
  const height = chart.bars.length * rowH + 28;
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="mt-3 w-full min-w-[36rem]"
      role="img"
      data-testid="schedule-gantt"
      aria-label={`Schedule bars from ${chart.start} to ${chart.finish}`}
    >
      <text x={labelW} y={height - 6} fill="var(--color-muted)" fontSize="11">
        {chart.start}
      </text>
      <text x={width} y={height - 6} fill="var(--color-muted)" fontSize="11" textAnchor="end">
        {chart.finish}
      </text>
      {chart.bars.map((bar, index) => {
        const y = index * rowH + 4;
        const x = labelW + (bar.left / 100) * plot;
        const w = Math.max((bar.width / 100) * plot, 3);
        return (
          <g key={bar.id}>
            <text x={0} y={y + 12} fill="var(--color-muted)" fontSize="11">
              {bar.name.length > 18 ? `${bar.name.slice(0, 17)}…` : bar.name}
            </text>
            <rect x={labelW} y={y} width={plot} height={14} rx={2} fill="var(--color-border)" />
            <rect x={x} y={y} width={Math.min(w, labelW + plot - x)} height={14} rx={2} fill="var(--color-trace)" />
          </g>
        );
      })}
    </svg>
  );
}

export function ScheduleRollup({
  job,
  onSaved,
  office,
  embedded = false,
  panel = false,
}: {
  job: Job;
  onSaved: () => void;
  office?: ReactNode;
  embedded?: boolean;
  /** Estimate tab: the rows stay open. The tab is the heading. */
  panel?: boolean;
}) {
  const locked = bidIsHeld(job.status, job.bidState);
  const won = wonCopyIsLocked(job.status);
  const { user } = useCurrentUserState();
  const cardKey = jobCardStorageKey(user?.id ?? "", "schedule");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const stored = readJobCardOpen(localStorage.getItem(cardKey));
    if (stored != null) setOpen(stored);
  }, [cardKey]);
  const [name, setName] = useState("");
  const [start, setStart] = useState("");
  const [finish, setFinish] = useState("");
  const [pct, setPct] = useState("0");
  const rows = planRows(job);
  const sections = sectionRefs(job);
  const summary = scheduleRollupSummary(rows);
  const groups = scheduleGroups(rows, sections);
  const trackPercent = scheduleTracksPercent(job.status);
  const add = useMutation({
    mutationFn: () =>
      addSchedule({
        data: {
          ref: job.number,
          name,
          startOn: start || null,
          finishOn: finish || null,
          pct: Number(pct) || 0,
        },
      }),
    onSuccess: () => {
      setName("");
      setStart("");
      setFinish("");
      setPct("0");
      onSaved();
    },
  });
  const del = useMutation({
    mutationFn: (id: number) => deleteSchedule({ data: { ref: job.number, id } }),
    onSuccess: onSaved,
  });

  const shown = panel || open;
  return (
    <section
      data-help="desk-schedule"
      data-testid="schedule-rollup"
      className={panel ? "rounded-xl border border-border bg-surface pb-3" : embedded ? "rounded-md border border-border" : "rounded-xl border border-border bg-surface p-3"}
    >
      {panel ? (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 pt-3">
          <p className="shrink-0 text-sm tabular-nums text-muted" data-testid="schedule-rollup-summary">
            {scheduleSummaryLine(summary)}
          </p>
        </div>
      ) : (
      <div className={embedded ? estimateDetailRowClass : "flex flex-wrap items-center gap-2"}>
        <JobCardToggle
          open={open}
          testId="schedule-rollup-toggle"
          onClick={() => setOpen((value) => {
            const next = !value;
            writeJobCardOpen(cardKey, next);
            return next;
          })}
        >
          Schedule
        </JobCardToggle>
        <p className="shrink-0 text-sm tabular-nums text-muted" data-testid="schedule-rollup-summary">
          {scheduleSummaryLine(summary)}
        </p>
      </div>
      )}
      {office}
      {shown ? (
        <>
          <div className={panel ? "mt-3 overflow-x-auto rounded-xl border border-border" : "mt-3 max-h-80 overflow-auto rounded-xl border border-border"}>
            {groups.length === 0 ? (
              <p className="px-4 py-6 text-sm text-muted">No schedule rows.</p>
            ) : (
              groups.map((group) => (
                <div key={group.sectionId ?? "general"} data-testid="schedule-group" data-group={group.name}>
                  <h3 className="border-b border-border bg-raised px-4 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
                    {group.name}
                  </h3>
                  <ul className="divide-y divide-border">
                    {group.rows.map((row) => {
                      const full = job.schedule.find((item) => item.id === row.id);
                      return (
                        <li key={row.id} className="flex items-center gap-3 px-4 py-3">
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm">{row.name}</span>
                            <span className="block text-xs tabular-nums text-muted">
                              {scheduleRowDates(row.startOn, row.finishOn, trackPercent ? (full?.pct ?? 0) : null)}
                            </span>
                          </span>
                          {locked || (won && row.estimateSectionId != null) ? null : (
                            <button
                              type="button"
                              className="text-muted hover:text-danger"
                              aria-label="Delete schedule row"
                              onClick={() => del.mutate(row.id)}
                            >
                              Delete
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))
            )}
            <ScheduleGantt rows={rows} sections={sections} />
          </div>
          {locked ? null : (
            <div className={cn("mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2", trackPercent ? "lg:grid-cols-6" : "lg:grid-cols-5")}>
              <Input
                className="sm:col-span-2"
                placeholder="Task"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <Input className="sm:col-span-1" type="date" aria-label="Start date" value={start} onChange={(e) => setStart(e.target.value)} />
              <Input className="sm:col-span-1" type="date" aria-label="Finish date" value={finish} onChange={(e) => setFinish(e.target.value)} />
              {trackPercent ? (
                <Input
                  className="sm:col-span-1"
                  placeholder="%"
                  aria-label="Percent complete"
                  value={pct}
                  onChange={(e) => setPct(e.target.value)}
                />
              ) : null}
              <Button type="button" size="sm" disabled={add.isPending || !name.trim()} onClick={() => add.mutate()}>
                Add
              </Button>
            </div>
          )}
        </>
      ) : null}
      {add.isError ? (
        <p className="mt-2 text-sm text-danger" role="alert">
          {add.error instanceof Error ? add.error.message : "Could not add the task"}
        </p>
      ) : null}
    </section>
  );
}

export function SectionSchedule({
  job,
  sectionId,
  sectionName,
  locked,
  onSaved,
  onError,
}: {
  job: Job;
  sectionId: number;
  sectionName: string;
  locked: boolean;
  onSaved: (job: Job) => void;
  onError: (err: unknown) => void;
}) {
  const [name, setName] = useState("");
  const [start, setStart] = useState("");
  const [finish, setFinish] = useState("");
  const [pct, setPct] = useState("0");
  const [adding, setAdding] = useState(false);
  const rows = job.schedule.filter((row) => row.estimateSectionId === sectionId);
  const trackPercent = scheduleTracksPercent(job.status);
  const add = useMutation({
    mutationFn: () =>
      addSchedule({
        data: {
          ref: job.number,
          name,
          startOn: start || null,
          finishOn: finish || null,
          pct: Number(pct) || 0,
          estimateSectionId: sectionId,
        },
      }),
    onSuccess: (next) => {
      setName("");
      setStart("");
      setFinish("");
      setPct("0");
      onSaved(next);
    },
    onError,
  });
  const del = useMutation({
    mutationFn: (id: number) => deleteSchedule({ data: { ref: job.number, id } }),
    onSuccess: (next) => onSaved(next),
    onError,
  });

  return (
    <div className="border-t border-border" data-testid="section-schedule" data-section={sectionName}>
      {rows.length === 0 ? (
        <button
          type="button"
          className="w-full px-3 py-2 text-left text-xs text-muted"
          aria-expanded={adding}
          data-testid="section-task-toggle"
          onClick={() => setAdding((open) => !open)}
        >
          No tasks in {sectionName} yet.
        </button>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((row) => (
            <li key={row.id} className="flex items-center gap-3 px-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block text-sm">{row.name}</span>
                <span className="block text-xs tabular-nums text-muted">{scheduleRowDates(row.startOn, row.finishOn, trackPercent ? row.pct : null)}</span>
              </span>
              {locked ? null : (
                <button
                  type="button"
                  className="text-xs text-muted hover:text-danger"
                  aria-label={`Delete ${sectionName} task ${row.name}`}
                  onClick={() => del.mutate(row.id)}
                >
                  Delete
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {locked ? null : rows.length === 0 && !adding ? null : rows.length > 0 && !adding ? (
        <button type="button" className="px-3 py-1 text-left text-xs text-muted" aria-expanded={adding} onClick={() => setAdding(true)}>
          Add a task
        </button>
      ) : (
        <div className={cn("grid grid-cols-1 gap-2 p-3", trackPercent ? "sm:grid-cols-6" : "sm:grid-cols-5")}>
          <Input
            className="sm:col-span-2"
            placeholder="Task"
            aria-label={`${sectionName} task`}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Input className="sm:col-span-1" type="date" aria-label={`${sectionName} start date`} value={start} onChange={(e) => setStart(e.target.value)} />
          <Input className="sm:col-span-1" type="date" aria-label={`${sectionName} finish date`} value={finish} onChange={(e) => setFinish(e.target.value)} />
          {trackPercent ? (
            <Input
              className="sm:col-span-1"
              placeholder="%"
              aria-label={`${sectionName} percent complete`}
              value={pct}
              onChange={(e) => setPct(e.target.value)}
            />
          ) : null}
          <Button
            type="button"
            size="sm"
            data-testid="section-schedule-add"
            disabled={add.isPending || !name.trim()}
            onClick={() => add.mutate()}
          >
            Add
          </Button>
        </div>
      )}
    </div>
  );
}
