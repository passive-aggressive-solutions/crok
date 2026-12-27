import { createFileRoute, Link, useRouterState } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { AppShell } from "@/components/app-shell";
import { DetailSkeleton, ListSkeleton } from "@/components/skeleton";
import { COMMAND_JOB_ID, COMMAND_JOB_NUMBER } from "@/lib/command-bar-core";
import { JobOfficePicker, MyJobChip } from "@/components/job-header";
import { OfficeClock } from "@/components/office-clock";
import { useAutoSave } from "@/components/save/use-auto-save";
import { Input, Select } from "@/components/ui/input";
import {
  getFieldJob,
  listFieldJobs,
  listJobYears,
  listMyJobs,
  setMyJob,
  type FieldJobSummary,
} from "@/lib/field-jobs";
import { JobExplorer } from "@/components/job-explorer";
import { DensityToggle, useListDensity, type ListDensity } from "@/components/list-density";
import { getJobFavorites, setJobFavorite } from "@/lib/job-favorites";
import { sortByFavorite } from "@/lib/job-favorites-core";
import { listJobPieMarks } from "@/lib/job-financials";
import { canSeeJobFinancials } from "@/lib/job-financials-core";
import { canEditJobs } from "@/lib/job-guard-core";
import { listOfficeLocations, setJobOffice } from "@/lib/office-locations";
import { useMyAccess, useScreen } from "@/lib/use-access";
import { SplitDivider, useSplitWidth } from "@/components/split-divider";
import { splitStorageKey } from "@/lib/split-pane-core";
import { cn } from "@/lib/cn";
import { TestBadge } from "@/components/test-badge";
import { JobListIcons } from "@/components/job-list-icons";
import { JobCostCodes } from "@/components/job-cost-codes";
import { JobMaterials, type JobMaterialsTab } from "@/components/job-materials";
import {
  DEFAULT_JOB_MATERIALS_TAB,
  materialsTabForJob,
  parseJobMaterialsView,
} from "@/lib/job-materials-tab";

function shopYear() {
  return Number(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric" }).format(new Date()),
  );
}

export const Route = createFileRoute("/field/")({ component: FieldPage });

function FieldPage() {
  const href = useRouterState({ select: (s) => s.location.href });
  const tab = href.includes("tab=jobs") ? "jobs" : "mine";
  const now = shopYear();
  const [year, setYear] = useState(now);
  const [filter, setFilter] = useState("");
  const yearsQ = useQuery({
    queryKey: ["job-years"],
    queryFn: () => listJobYears(),
    enabled: tab === "jobs",
  });
  const years = yearsQ.data ?? [now];

  return (
    <AppShell>
      <JobsPane
        mine={tab === "mine"}
        filter={filter}
        onFilter={setFilter}
        year={year}
        years={years}
        onYear={setYear}
      />
    </AppShell>
  );
}

/** My jobs / All jobs, year and text filter: all in the job list column, above the list. */
function JobListControls({
  mine,
  filter,
  onFilter,
  year,
  years,
  onYear,
  density,
  onDensity,
  onCollapse,
}: {
  mine: boolean;
  filter: string;
  onFilter: (v: string) => void;
  year: number;
  years: number[];
  onYear: (y: number) => void;
  density: ListDensity;
  onDensity: (d: ListDensity) => void;
  /** Hide the job list; null when there is no job open to work in. */
  onCollapse: (() => void) | null;
}) {
  const allJobs = useScreen(411);
  const seg = (on: boolean) =>
    cn(
      "inline-flex h-9 flex-1 items-center sm:h-7 justify-center rounded-xs px-2.5 text-xs font-medium no-underline",
      on ? "bg-raised text-fg shadow-[inset_0_0_0_1px_var(--color-border)]" : "text-muted hover:text-fg",
    );
  return (
    <div className="flex flex-col gap-2" data-testid="job-list-controls">
      <div className="flex items-center gap-2">
        <nav className="flex min-w-0 flex-1 rounded-sm border border-border bg-bg p-0.5" aria-label="Which jobs">
          <Link to="/field" className={seg(mine)} aria-current={mine ? "page" : undefined}>
            My jobs
          </Link>
          {allJobs.open || !mine ? (
            <Link to="/field" search={{ tab: "jobs" } as never} className={seg(!mine)} aria-current={!mine ? "page" : undefined}>
              All jobs
            </Link>
          ) : null}
        </nav>
        <Select
          id="job-year"
          data-help="job-year"
          aria-label="Year"
          title={mine ? "My jobs shows every year" : "Year"}
          className="h-10 w-[6.5rem] shrink-0 px-2 py-0 pr-1 text-xs tabular-nums sm:h-8"
          value={year}
          disabled={mine}
          onChange={(e) => onYear(Number(e.target.value))}
        >
          {mine ? <option value={year}>All years</option> : null}
          {(mine ? [] : years).map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </Select>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          id="job-filter"
          data-help="job-filter"
          type="search"
          className="h-10 text-xs sm:h-8"
          value={filter}
          onChange={(e) => onFilter(e.target.value)}
          placeholder="Filter: number, name, client"
          aria-label="Filter jobs"
        />
      </div>
      <div className="flex items-center justify-between">
        <p className="text-[10px] uppercase tracking-wide text-muted">{mine ? "My jobs" : `All jobs · ${year}`}</p>
        <div className="flex items-center gap-1">
          <DensityToggle value={density} onChange={onDensity} />
          <button
            type="button"
            onClick={onCollapse ?? undefined}
            disabled={!onCollapse}
            aria-label="Hide jobs list"
            title={onCollapse ? "Hide jobs list" : "Open a job to hide the list"}
            data-testid="jobs-collapse"
            className="inline-flex h-11 w-11 items-center justify-center rounded-sm border border-border bg-bg text-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-40 sm:h-[22px] sm:w-[22px]"
          >
            <PanelIcon open />
          </button>
        </div>
      </div>
    </div>
  );
}

function JobsPane({
  mine,
  filter,
  onFilter,
  year,
  years,
  onYear,
}: {
  mine: boolean;
  filter: string;
  onFilter: (v: string) => void;
  year: number;
  years: number[];
  onYear: (y: number) => void;
}) {
  const qc = useQueryClient();
  const [openId, setOpenId] = useState<number | null>(null);
  useEffect(() => {
    try {
      const id = Number(sessionStorage.getItem(COMMAND_JOB_ID));
      const number = sessionStorage.getItem(COMMAND_JOB_NUMBER);
      sessionStorage.removeItem(COMMAND_JOB_ID);
      sessionStorage.removeItem(COMMAND_JOB_NUMBER);
      if (number) onFilter(number);
      if (Number.isFinite(id) && id > 0) setOpenId(id);
    } catch {
      /* private mode */
    }
  }, [onFilter]);
  const [density, setDensity] = useListDensity("crok-job-density");
  const href = useRouterState({ select: (s) => s.location.href });
  const linkedView = parseJobMaterialsView(new URLSearchParams(href.split("?")[1] ?? "").get("view"));
  const [materialsTab, setMaterialsTab] = useState<{ jobId: number | null; tab: JobMaterialsTab }>({
    jobId: null,
    tab: linkedView ?? DEFAULT_JOB_MATERIALS_TAB,
  });
  const q = useQuery({
    queryKey: mine ? ["my-jobs"] : ["field-jobs", year],
    queryFn: () => (mine ? listMyJobs() : listFieldJobs({ data: { year } })),
  });
  const me = useMyAccess();
  const favQ = useQuery({ queryKey: ["job-favorites"], queryFn: () => getJobFavorites() });
  const favM = useMutation({
    mutationFn: (input: { jobId: number; on: boolean }) => setJobFavorite({ data: input }),
    onSuccess: (ids) => qc.setQueryData(["job-favorites"], ids),
  });
  const needle = filter.trim().toLowerCase();
  const jobs = sortByFavorite((q.data ?? []).filter((job) => {
    if (!needle) return true;
    return [job.number, job.name, job.client, job.industry, job.sourceRef, job.officeName, job.officeCode]
      .join(" ")
      .toLowerCase()
      .includes(needle);
  }), favQ.data ?? []);
  const pieIds = jobs
    .filter((job) =>
      canSeeJobFinancials({
        role: me.role,
        isManager: me.isManager === true,
        isOwner: me.isOwner,
        assignedPm: Boolean(job.pmEmployeeId && me.employeeId > 0 && job.pmEmployeeId === me.employeeId),
      }),
    )
    .map((job) => job.id);
  const pieQ = useQuery({
    queryKey: ["job-pie", pieIds.join(",")],
    queryFn: () => listJobPieMarks({ data: { jobIds: pieIds.slice(0, 80) } }),
    enabled: pieIds.length > 0,
  });
  const pieOf = new Map((pieQ.data ?? []).map((row) => [row.id, row.projectComplete]));
  const selectedId = jobs.some((j) => j.id === openId) ? openId : (jobs[0]?.id ?? null);
  const selected = jobs.find((j) => j.id === selectedId) ?? null;
  // JobMaterials remounts per job and opens on the estimate tab. Drop the previous tab with it.
  const openMaterialsTab = materialsTabForJob(
    materialsTab,
    selectedId,
    materialsTab.jobId == null ? (linkedView ?? DEFAULT_JOB_MATERIALS_TAB) : DEFAULT_JOB_MATERIALS_TAB,
  );
  if (openMaterialsTab !== materialsTab) setMaterialsTab(openMaterialsTab);
  useEffect(() => {
    if (openMaterialsTab.jobId == null || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (openMaterialsTab.tab === DEFAULT_JOB_MATERIALS_TAB) url.searchParams.delete("view");
    else url.searchParams.set("view", openMaterialsTab.tab);
    const next = `${url.pathname}${url.search}${url.hash}`;
    const cur = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next !== cur) window.history.replaceState(window.history.state, "", next);
  }, [openMaterialsTab.jobId, openMaterialsTab.tab]);
  const detail = useQuery({
    queryKey: ["field-job", selectedId],
    queryFn: () => getFieldJob({ data: { id: selectedId! } }),
    enabled: selectedId != null,
  });
  const pin = useMutation({
    mutationFn: (on: boolean) => setMyJob({ data: { jobId: selectedId!, on } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["my-jobs"] });
      void qc.invalidateQueries({ queryKey: ["field-jobs"] });
      void qc.invalidateQueries({ queryKey: ["field-job"] });
    },
  });

  const splitRef = useRef<HTMLDivElement>(null);
  const split = useSplitWidth(splitStorageKey("crok.jobs.split", me.employeeId), splitRef);
  const [hidden, setHidden] = useStoredFlag(splitStorageKey("crok.jobs.listHidden", me.employeeId));
  // Never hide the list with nothing open to work in.
  const collapsed = hidden && selected != null;

  return (
    <>
      <div
        ref={splitRef}
        style={{ "--jobs-left": `${split.width}px` } as CSSProperties}
        className={cn(
          "grid gap-4 lg:gap-0 lg:h-[calc(100dvh-var(--app-header,9rem)-2.5rem)] lg:min-h-0",
          collapsed ? "grid-cols-[auto_minmax(0,1fr)] gap-2" : "lg:grid-cols-[var(--jobs-left)_auto_minmax(0,1fr)]",
        )}>
        {collapsed ? (
          <button
            type="button"
            onClick={() => setHidden(false)}
            aria-label="Show jobs list"
            title="Show jobs list"
            aria-expanded={false}
            data-testid="jobs-expand"
            className="flex w-10 flex-col items-center gap-2 self-stretch rounded-xl border border-border bg-surface py-3 text-muted hover:bg-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 lg:mr-3 lg:w-8"
          >
            <PanelIcon open={false} />
            <span className="text-[10px] uppercase tracking-wide [writing-mode:vertical-rl]">Jobs</span>
          </button>
        ) : null}
        <div className={cn("flex min-h-0 min-w-0 flex-col gap-2", collapsed && "hidden")}>
          <JobListControls
            mine={mine}
            filter={filter}
            onFilter={onFilter}
            year={year}
            years={years}
            onYear={onYear}
            density={density}
            onDensity={setDensity}
            onCollapse={selected ? () => setHidden(true) : null}
          />
          <ul className="max-h-[42vh] min-h-0 flex-1 divide-y divide-border overflow-y-auto overscroll-contain rounded-xl border border-border lg:max-h-none" data-help="job-list">
            {q.isPending ? (
              <li className="px-3 py-3">
                <ListSkeleton rows={5} label="Opening the book" />
              </li>
            ) : null}
            {!q.isPending && jobs.length === 0 ? (
              <li className="px-3 py-4 text-sm text-muted">
                {needle ? "No match." : mine ? "Nothing on your list." : `No jobs in ${year}.`}
              </li>
            ) : null}
            {jobs.map((job) => (
              <li key={job.id}>
                <JobRow
                  job={job}
                  selected={selected?.id === job.id}
                  detail={density === "full"}
                  onOpen={() => setOpenId(job.id)}
                  favorite={(favQ.data ?? []).includes(job.id)}
                  showPie={pieIds.includes(job.id)}
                  projectComplete={pieOf.has(job.id) ? pieOf.get(job.id) ?? null : undefined}
                  onFavorite={(on) => favM.mutate({ jobId: job.id, on })}
                />
              </li>
            ))}
          </ul>
        </div>
        {collapsed ? null : (
        <SplitDivider
          width={split.width}
          containerWidth={split.containerWidth}
          containerRef={splitRef}
          onChange={split.setWidth}
          label="Resize job list"
          className="mx-1"
        />
        )}
        {selected ? (
          <section className="flex min-h-0 min-w-0 flex-col overflow-y-auto overscroll-contain lg:h-full lg:overflow-hidden">
            <div className="shrink-0">
            <div className="flex flex-wrap items-start gap-2">
              <div className="min-w-0">
                <h2 className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-medium">
                  <span className="tabular-nums">{selected.number}</span>
                  <span aria-hidden="true">·</span>
                  <span className="min-w-0">{selected.name}</span>
                  <TestBadge on={selected.isTest} className="self-center" />
                  <MyJobChip
                    on={selected.mine}
                    pending={pin.isPending}
                    onToggle={() => pin.mutate(!selected.mine)}
                  />
                  {selected.officeName ? (
                    <span>
                      Office · {selected.officeCode ? `${selected.officeCode} · ` : ""}
                      {selected.officeName}
                      {selected.officeTimeZone ? (
                        <>
                          {" · "}
                          <OfficeClock timeZone={selected.officeTimeZone} remoteOnly />
                        </>
                      ) : null}
                    </span>
                  ) : (
                    <span>Office · not set</span>
                  )}
                  {selected.sourceRef ? (
                    selected.sourceEstimateRemoved ? (
                      <span className="inline-flex min-h-6 items-center gap-2 text-sm font-medium" data-testid="job-source-removed">
                        <span>from estimate {selected.sourceRef}, revision {selected.sourceRev}</span>
                        <span className="text-xs font-normal text-muted">source estimate removed</span>
                      </span>
                    ) : (
                      <Link
                        to="/print/$ref"
                        params={{ ref: selected.sourceRef }}
                        search={selected.sourceRev > 0 ? { rev: selected.sourceRev } : {}}
                        className="inline-flex min-h-6 items-center text-sm font-medium no-underline hover:underline"
                      >
                        from estimate {selected.sourceRef}, revision {selected.sourceRev}
                      </Link>
                    )
                  ) : null}
                </h2>
              </div>
            </div>
            <JobOfficeEditor key={`office-${selected.id}`} job={selected} />
            <JobCostCodes key={selected.id} fieldJobId={selected.id} />
            </div>
            <JobMaterials
              key={`m${selected.id}`}
              fieldJobId={selected.id}
              initialTab={openMaterialsTab.tab}
              onTabChange={(tab) =>
                setMaterialsTab((cur) =>
                  cur.jobId === selected.id && cur.tab === tab ? cur : { jobId: selected.id, tab },
                )
              }
              files={
                detail.isPending ? (
                  <DetailSkeleton label="Opening the job" />
                ) : detail.data ? (
                  <JobExplorer job={detail.data} />
                ) : null
              }
            />
          </section>
        ) : null}
      </div>
    </>
  );
}


/** Owning office. One chip, saved as soon as it changes. The list is every office on the shop. */
function JobOfficeEditor({ job }: { job: FieldJobSummary }) {
  const qc = useQueryClient();
  const me = useMyAccess();
  const canEdit = canEditJobs({
    role: me.role,
    isOwner: me.isOwner,
    isDeveloper: me.isDeveloper,
    access: me.access,
  });
  const officesQ = useQuery({ queryKey: ["office-locations"], queryFn: () => listOfficeLocations() });
  const offices = officesQ.data?.offices ?? [];
  const [value, setValue] = useState<number | null>(job.officeId);
  const save = useAutoSave({
    value,
    saved: job.officeId,
    mode: "instant",
    enabled: canEdit,
    onSave: async (next) => {
      await setJobOffice({ data: { jobId: job.id, officeId: next } });
      await qc.invalidateQueries({ queryKey: ["field-jobs"] });
      await qc.invalidateQueries({ queryKey: ["my-jobs"] });
      await qc.invalidateQueries({ queryKey: ["field-job"] });
    },
  });
  return (
    <div className="mt-2" data-testid="job-office-editor">
      <JobOfficePicker
        value={value}
        offices={offices}
        canEdit={canEdit}
        canManage={Boolean(officesQ.data?.canEdit)}
        fallback={job.officeId != null ? { name: job.officeName, code: job.officeCode } : null}
        status={save.status}
        onRetry={save.retry}
        onChange={setValue}
      />
    </div>
  );
}

/** One job: fixed-width number column, one-line name, secondary lines always the same height. */
function JobRow({
  job,
  selected,
  detail,
  onOpen,
  favorite,
  showPie,
  projectComplete,
  onFavorite,
}: {
  job: FieldJobSummary;
  selected: boolean;
  detail: boolean;
  onOpen: () => void;
  favorite: boolean;
  showPie: boolean;
  projectComplete: number | null | undefined;
  onFavorite: (on: boolean) => void;
}) {
  const meta = [job.client, job.industry, job.officeName, job.sourceRev ? `rev ${job.sourceRev}` : ""].filter(Boolean).join(" · ");
  const files = job.files.join(", ");
  const tip = [`${job.number} · ${job.name || "Untitled"}`, meta, files].filter(Boolean).join("\n");
  return (
    <div className={cn("flex min-w-0 items-start", selected ? "bg-raised" : "hover:bg-raised/60")}>
      <button
        type="button"
        onClick={onOpen}
        title={tip}
        aria-current={selected ? "true" : undefined}
        className={cn(
          "grid min-w-0 flex-1 grid-cols-[4.75rem_minmax(0,1fr)] items-baseline gap-x-2 px-2.5 text-left max-sm:min-h-11 max-sm:items-center",
          detail ? "py-1.5" : "py-1",
        )}
      >
        <span className="truncate text-[11px] font-medium leading-5 tracking-tight tabular-nums text-muted">{job.number}</span>
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate text-sm font-semibold leading-5" title={job.name || "Untitled"}>{job.name || "Untitled"}</span>
          <TestBadge on={job.isTest} />
        </span>
        {detail ? (
          <>
            <span className="col-start-2 truncate text-[11px] leading-4 text-muted">{meta || "\u00a0"}</span>
            <span className="col-start-2 truncate text-[11px] leading-4 text-muted">{files || "\u00a0"}</span>
          </>
        ) : null}
      </button>
      <JobListIcons
        job={job}
        favorite={favorite}
        showPie={showPie}
        projectComplete={projectComplete}
        onFavorite={onFavorite}
      />
    </div>
  );
}

/** Per-user on/off flag in localStorage (read after mount so SSR and first paint agree). */
function useStoredFlag(key: string) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    try {
      setOn(localStorage.getItem(key) === "1");
    } catch {
      /* ignore */
    }
  }, [key]);
  const set = (next: boolean) => {
    setOn(next);
    try {
      if (next) localStorage.setItem(key, "1");
      else localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  };
  return [on, set] as const;
}

/** Sidebar icon: open = panel showing (click to hide), closed = arrow to reopen. */
function PanelIcon({ open }: { open: boolean }) {
  const Icon = open ? PanelLeftClose : PanelLeftOpen;
  return <Icon aria-hidden className="size-3.5" />;
}
