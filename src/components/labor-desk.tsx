import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { useDirtyForm } from "@/components/save/use-dirty-form";
import { ListSkeleton } from "@/components/skeleton";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { useColorBlind } from "@/components/use-color-blind";
import { inkFor } from "@/lib/theme-cvd";
import { PHONE_TAPS } from "@/lib/tap";
import {
  deleteLaborAssignment,
  getLaborDesk,
  getLaborUtil,
  getLaborVariance,
  saveLaborAssignment,
  saveLaborCapacity,
} from "@/lib/labor";
import {
  addDays,
  allocationOnDay,
  boardColumns,
  columnOver,
  crewKey,
  crewLabel,
  formatDay,
  formatHours,
  formatPct,
  HEAT_CELL_MIN_PX,
  HEAT_ROLE_MIN_PX,
  heatGridMinWidth,
  heatTone,
  isoWeekday,
  LABOR_RANGE_KEY,
  LABOR_RANGES,
  LABOR_WEEK_OPTIONS,
  laborGrain,
  laborViewKey,
  laborViewLabel,
  layoutBars,
  localToday,
  mondayOf,
  monthStart,
  parseLaborView,
  peopleForBoard,
  sameLaborView,
  shiftLaborAnchor,
  viewWindow,
  weekdayName,
  barColor,
  boardDefaultView,
  utilDefaultView,
  type BoardColumn,
  type BoardGrain,
  type HeatTone,
  type LaborPerson,
  type LaborSpan,
  type LaborView,
} from "@/lib/labor-core";

type Tab = "board" | "use" | "actual";
type WeekGrain = "day" | "week";

/** Sibling tabs stay warm so a click does not wait on a fresh copy of the range. */
const LABOR_FRESH_MS = 30_000;

type Draft = {
  id: number | null;
  employeeId: string;
  fieldJobId: string;
  costCodeId: string;
  start: string;
  end: string;
  allocationPct: string;
  note: string;
};

const TONE: Record<HeatTone, string> = {
  empty: "bg-surface text-muted",
  low: "bg-warn/30 text-fg",
  ok: "bg-ok/25 text-fg",
  full: "bg-ok/50 text-fg",
  over: "bg-danger/45 text-fg",
};

function errText(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return "That did not save.";
}

function draftFromSpan(span: LaborSpan): Draft {
  return {
    id: span.id,
    employeeId: String(span.employeeId),
    fieldJobId: String(span.fieldJobId),
    costCodeId: span.costCodeId == null ? "" : String(span.costCodeId),
    start: span.start,
    end: span.end,
    allocationPct: String(span.allocationPct),
    note: span.note,
  };
}

function blankDraft(employeeId: string, day: string): Draft {
  return {
    id: null,
    employeeId,
    fieldJobId: "",
    costCodeId: "",
    start: day,
    end: day,
    allocationPct: "100",
    note: "",
  };
}

function parsePct(raw: string): number | null {
  if (!/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw);
  if (n < 1 || n > 100) return null;
  return n;
}

function columnLabel(start: string, grain: "week" | "month"): string {
  if (grain === "month") return formatDay(start, { month: "short", year: "2-digit" });
  return formatDay(start, { month: "short", day: "numeric" });
}

function RangeControl({ view, onChange }: { view: LaborView; onChange: (next: LaborView) => void }) {
  const chip = (on: boolean) => cn("h-10 whitespace-nowrap rounded-sm border px-2 text-sm", on ? "border-border-strong bg-raised text-fg" : "border-border text-muted hover:text-fg");
  return (
    <div role="radiogroup" aria-label="View range" className={cn("flex max-w-full flex-wrap gap-1", PHONE_TAPS)}>
      {LABOR_WEEK_OPTIONS.map((n) => {
        const on = view.unit === "week" && view.weeks === n;
        return (
          <button key={`w${n}`} type="button" role="radio" aria-checked={on} aria-label={`${n} weeks`} data-testid={`labor-range-${n}w`} className={chip(on)} onClick={() => onChange({ unit: "week", weeks: n })}>
            {n} wk
          </button>
        );
      })}
      {LABOR_RANGES.map((n) => {
        const on = view.unit === "month" && view.months === n;
        return (
          <button key={`m${n}`} type="button" role="radio" aria-checked={on} aria-label={`${n} months`} data-testid={`labor-range-${n}m`} className={chip(on)} onClick={() => onChange({ unit: "month", months: n })}>
            {n} mo
          </button>
        );
      })}
    </div>
  );
}

export function LaborDesk() {
  const today = localToday();
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("board");
  const [weekAnchor, setWeekAnchor] = useState(() => mondayOf(localToday()));
  const [monthAnchor, setMonthAnchor] = useState(() => monthStart(localToday()));
  const [grain, setGrain] = useState<WeekGrain>("day");
  const [savedView, setSavedView] = useState<LaborView | null>(null);
  useEffect(() => {
    try {
      setSavedView(parseLaborView(localStorage.getItem(LABOR_RANGE_KEY)));
    } catch {
      /* this device has no saved range */
    }
  }, []);
  const [crew, setCrew] = useState("");
  const [jobId, setJobId] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [baseline, setBaseline] = useState<Draft | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [drill, setDrill] = useState<{ crew: string; weekStart: string } | null>(null);
  const [varStart, setVarStart] = useState(() => addDays(localToday(), -28));
  const [varEnd, setVarEnd] = useState(() => addDays(localToday(), -1));
  const [capHours, setCapHours] = useState("8");
  const [capDays, setCapDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [capBase, setCapBase] = useState("8|1,2,3,4,5");

  const boardView = savedView ?? boardDefaultView();
  const utilView = savedView ?? utilDefaultView();
  const boardGrain: BoardGrain = boardView.unit === "week" ? grain : laborGrain(boardView.months);
  const { start, end } = viewWindow(boardView.unit === "week" ? weekAnchor : monthAnchor, boardView);

  function pickView(next: LaborView) {
    if (savedView && sameLaborView(savedView, next)) return;
    setSavedView(next);
    setDrill(null);
    try {
      localStorage.setItem(LABOR_RANGE_KEY, laborViewKey(next));
    } catch {
      /* remembering the range is best-effort */
    }
  }

  function pan(delta: number) {
    if (!askLeave()) return;
    if (boardView.unit === "week") setWeekAnchor(addDays(weekAnchor, delta * 7));
    else setMonthAnchor(shiftLaborAnchor(monthAnchor, delta));
  }

  function snapToday() {
    if (!askLeave()) return;
    setWeekAnchor(mondayOf(localToday()));
    setMonthAnchor(monthStart(localToday()));
  }
  const { dirty } = useDirtyForm({ value: draft, baseline, warn: draft != null });

  const deskQ = useQuery({
    queryKey: ["labor", "desk", start, end],
    queryFn: () => getLaborDesk({ data: { start, end } }),
    staleTime: LABOR_FRESH_MS,
  });
  const utilQ = useQuery({
    queryKey: ["labor", "util", today, laborViewKey(utilView)],
    queryFn: () =>
      getLaborUtil({
        data: utilView.unit === "week" ? { today, weeks: utilView.weeks } : { today, months: utilView.months },
      }),
    staleTime: LABOR_FRESH_MS,
  });
  const varQ = useQuery({
    queryKey: ["labor", "var", varStart, varEnd],
    queryFn: () => getLaborVariance({ data: { start: varStart, end: varEnd } }),
    enabled: varStart <= varEnd,
    staleTime: LABOR_FRESH_MS,
  });

  const capKey = utilQ.data ? `${utilQ.data.capacity.dayHours}|${[...utilQ.data.capacity.weekdays].sort((a, b) => a - b).join(",")}` : "";
  useEffect(() => {
    if (!capKey || capKey === capBase) return;
    const current = `${capHours}|${[...capDays].sort((a, b) => a - b).join(",")}`;
    if (current !== capBase) return;
    const [hours, days] = capKey.split("|");
    setCapHours(hours);
    setCapDays(days.split(",").filter(Boolean).map(Number));
    setCapBase(capKey);
  }, [capKey, capBase, capHours, capDays]);

  const capDirty = `${capHours}|${[...capDays].sort((a, b) => a - b).join(",")}` !== capBase;

  function askLeave(): boolean {
    if (!dirty && !capDirty) return true;
    return window.confirm("You have unsaved changes. Leave without saving?");
  }

  function openDraft(next: Draft) {
    if (draft && dirty && !window.confirm("You have unsaved changes. Leave without saving?")) return;
    setPanelError(null);
    setDraft(next);
    setBaseline(next);
  }

  function closePanel() {
    if (!askLeave()) return;
    setDraft(null);
    setBaseline(null);
    setPanelError(null);
  }

  function pickTab(next: Tab) {
    if (next === tab) return;
    if (!askLeave()) return;
    setDraft(null);
    setBaseline(null);
    setPanelError(null);
    setTab(next);
  }

  const saveM = useMutation({
    mutationFn: async () => {
      if (!draft) throw new Error("Nothing to save.");
      const pct = parsePct(draft.allocationPct);
      if (!draft.employeeId || !draft.fieldJobId || pct == null || draft.end < draft.start) {
        throw new Error("Pick a person, a job, dates, and a percent from 1 to 100.");
      }
      return saveLaborAssignment({
        data: {
          id: draft.id ?? undefined,
          employeeId: Number(draft.employeeId),
          fieldJobId: Number(draft.fieldJobId),
          costCodeId: draft.costCodeId ? Number(draft.costCodeId) : null,
          start: draft.start,
          end: draft.end,
          allocationPct: pct,
          note: draft.note,
        },
      });
    },
    onSuccess: async () => {
      setDraft(null);
      setBaseline(null);
      setPanelError(null);
      await qc.invalidateQueries({ queryKey: ["labor"] });
    },
    onError: (err) => setPanelError(errText(err)),
  });

  const deleteM = useMutation({
    mutationFn: async (id: number) => deleteLaborAssignment({ data: { id } }),
    onSuccess: async () => {
      setDraft(null);
      setBaseline(null);
      await qc.invalidateQueries({ queryKey: ["labor"] });
    },
    onError: (err) => setPanelError(errText(err)),
  });

  const capM = useMutation({
    mutationFn: async () => {
      const hours = Number(capHours);
      if (!Number.isFinite(hours) || hours <= 0 || hours > 24) throw new Error("Hours must be between 0 and 24.");
      if (!capDays.length) throw new Error("Pick at least one work day.");
      return saveLaborCapacity({ data: { dayHours: hours, weekdays: capDays } });
    },
    onSuccess: async (res) => {
      const next = `${res.capacity.dayHours}|${[...res.capacity.weekdays].sort((a, b) => a - b).join(",")}`;
      setCapHours(String(res.capacity.dayHours));
      setCapDays([...res.capacity.weekdays]);
      setCapBase(next);
      await qc.invalidateQueries({ queryKey: ["labor"] });
    },
  });

  const desk = deskQ.data;
  const spansByPerson = useMemo(() => {
    const map = new Map<number, LaborSpan[]>();
    if (!desk) return map;
    for (const span of desk.assignments) {
      const list = map.get(span.employeeId);
      if (list) list.push(span);
      else map.set(span.employeeId, [span]);
    }
    return map;
  }, [desk]);
  const columns = useMemo(() => (desk ? boardColumns(start, end, boardGrain) : []), [desk, start, end, boardGrain]);
  const people = useMemo(() => {
    if (!desk) return [];
    return peopleForBoard(desk.people, crew || null, desk.viewerEmployeeId);
  }, [desk, crew]);
  const bars = useMemo(() => {
    if (!desk) return [];
    return layoutBars(desk.assignments, columns, jobId ? Number(jobId) : null);
  }, [desk, columns, jobId]);

  const crews = useMemo(() => {
    if (!desk) return [];
    const map = new Map<string, string>();
    for (const person of desk.people) map.set(crewKey(person), crewLabel(person));
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [desk]);

  const codes = desk && draft?.fieldJobId
    ? desk.codes.filter((code) => code.fieldJobId === Number(draft.fieldJobId))
    : [];
  const editingSpan = desk && draft?.id ? desk.assignments.find((row) => row.id === draft.id) ?? null : null;
  const codeInList = codes.some((code) => String(code.id) === draft?.costCodeId);
  const archivedHold = Boolean(
    editingSpan &&
      editingSpan.costCodeActive === false &&
      editingSpan.costCodeId != null &&
      String(editingSpan.costCodeId) === draft?.costCodeId,
  );

  const overlapHint = useMemo(() => {
    if (!desk || !draft?.employeeId || !draft.start || !draft.end || draft.end < draft.start) return "";
    const pct = parsePct(draft.allocationPct) ?? 0;
    const id = Number(draft.employeeId);
    for (let d = draft.start; d <= draft.end; d = addDays(d, 1)) {
      const others = desk.assignments.filter((span) => span.id !== draft.id);
      const total = allocationOnDay(others, id, d) + pct;
      if (total > 100) return `Overlaps another assignment. ${formatDay(d, { month: "short", day: "numeric" })} would be ${total}%.`;
    }
    return "";
  }, [desk, draft]);

  function tabPending(id: Tab): boolean {
    if (id === "board") return deskQ.isPending;
    if (id === "use") return utilQ.isPending;
    return varStart <= varEnd && varQ.isPending;
  }

  const draftValid = Boolean(
    draft &&
      draft.employeeId &&
      draft.fieldJobId &&
      draft.start &&
      draft.end &&
      draft.end >= draft.start &&
      parsePct(draft.allocationPct) != null &&
      draft.note.length <= 500,
  );

  return (
    <div data-testid="labor-desk" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-end justify-between gap-2 border-b border-border pb-2">
        <div>
          <h1 className="font-display text-lg font-semibold tracking-tight">Labor & Resources</h1>
          <p className="text-xs text-muted">People on jobs. Equipment comes later.</p>
        </div>
        <div data-help="labor-tabs" className="flex gap-1" role="tablist" aria-label="Labor">
          {(
            [
              ["board", "Board", "labor-tab-board"],
              ["use", "Utilization", "labor-tab-use"],
              ["actual", "Planned vs actual", "labor-tab-actual"],
            ] as const
          ).map(([id, label, testid]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`labor-tab-${id}`}
              aria-selected={tab === id}
              aria-busy={tab === id && tabPending(id)}
              aria-controls="labor-panel"
              data-testid={testid}
              className={cn(
                "h-10 rounded-sm px-3 text-sm",
                tab === id ? "bg-raised text-fg" : "text-muted hover:text-fg",
              )}
              onClick={() => pickTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div
        id="labor-panel"
        role="tabpanel"
        aria-labelledby={`labor-tab-${tab}`}
        aria-busy={tabPending(tab)}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
      {deskQ.isPending && tab === "board" ? <ListSkeleton label="Loading the board" /> : null}
      {deskQ.isError && tab === "board" ? <p className="py-4 text-sm text-danger">{errText(deskQ.error)}</p> : null}
      {desk && !desk.ready && tab === "board" ? <p className="py-6 text-sm text-muted">Labor turns on with the next release.</p> : null}

      {tab === "board" && desk?.ready ? (
        <div className="flex min-h-0 flex-1 flex-col pt-2">
          <div data-help="labor-window" className="mb-2 flex shrink-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={() => pan(-1)}>
              Prev
            </Button>
            <Button type="button" size="sm" variant="secondary" onClick={snapToday}>
              Today
            </Button>
            <Button type="button" size="sm" variant="secondary" onClick={() => pan(1)}>
              Next
            </Button>
            {boardView.unit === "week" ? (
              <div className="flex rounded-sm border border-border">
                {(["day", "week"] as const).map((g) => (
                  <button
                    key={g}
                    type="button"
                    className={cn("h-10 px-3 text-sm capitalize", grain === g ? "bg-raised text-fg" : "text-muted")}
                    onClick={() => setGrain(g)}
                  >
                    {g}
                  </button>
                ))}
              </div>
            ) : null}
            <Select className="h-10 w-40" aria-label="Trade or role" value={crew} onChange={(e) => setCrew(e.target.value)}>
              <option value="">All trades</option>
              {crews.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </Select>
            <Select className="h-10 w-52" aria-label="Job" value={jobId} onChange={(e) => setJobId(e.target.value)}>
              <option value="">All jobs</option>
              {desk.jobs.map((job) => (
                <option key={job.id} value={job.id}>
                  {job.number} {job.name}
                </option>
              ))}
            </Select>
            {desk.canEdit ? (
              <Button
                type="button"
                size="sm"
                data-help="labor-add"
                onClick={() => openDraft(blankDraft("", today))}
              >
                Add
              </Button>
            ) : (
              <span className="text-xs text-muted">View only</span>
            )}
            <span className="ml-auto text-xs text-muted">
              {formatDay(start, { month: "short", day: "numeric" })} – {formatDay(end, { month: "short", day: "numeric" })}
            </span>
            </div>
            <RangeControl view={boardView} onChange={pickView} />
          </div>

          {!desk.people.length ? <p className="text-sm text-muted">No one is on this shop yet.</p> : null}

          <div className="relative flex min-h-0 flex-1">
            <div data-testid="labor-board" className="min-w-0 flex-1 overflow-auto">
              <div style={{ minWidth: `${10 + columns.length * (boardGrain === "day" ? 2.35 : boardGrain === "week" ? 4.5 : 3.25)}rem` }}>
                <div className="sticky top-0 z-20 flex border-b border-border bg-bg">
                  <div className="sticky left-0 z-30 w-40 shrink-0 bg-bg" />
                  <div
                    className="grid min-w-0 flex-1"
                    style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }}
                  >
                    {columns.map((col) => (
                      <div
                        key={col.start}
                        className={cn(
                          "px-0.5 py-1 text-center text-[10px] leading-tight text-muted",
                          isoWeekday(col.start) >= 6 && boardGrain === "day" && "bg-raised/70",
                          col.start <= today && col.end >= today && "text-fg",
                        )}
                      >
                        {boardGrain === "day" ? (
                          <>
                            <div>{formatDay(col.start, { weekday: "narrow" })}</div>
                            <div>{formatDay(col.start, { day: "numeric" })}</div>
                          </>
                        ) : (
                          <div>{columnLabel(col.start, boardGrain)}</div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
                {people.map((person) => (
                  <PersonRow
                    key={person.employeeId}
                    person={person}
                    columns={columns}
                    bars={bars.filter((bar) => bar.employeeId === person.employeeId)}
                    spans={spansByPerson.get(person.employeeId) ?? []}
                    grain={boardGrain}
                    canEdit={desk.canEdit}
                    onEmpty={(day) => openDraft(blankDraft(String(person.employeeId), day))}
                    onBar={(id) => {
                      const span = desk.assignments.find((row) => row.id === id);
                      if (span) openDraft(draftFromSpan(span));
                    }}
                  />
                ))}
              </div>
            </div>
            {draft ? (
              <aside className="absolute inset-0 z-30 flex min-h-0 flex-col bg-bg md:static md:w-[22rem] md:shrink-0 md:border-l md:border-border md:pl-3">
                <div className="flex items-center justify-between gap-2 py-1">
                  <h2 className="text-sm font-semibold">
                    {desk.canEdit ? (draft.id ? "Edit assignment" : "Add assignment") : "Assignment"}
                  </h2>
                  <Button type="button" size="sm" variant="ghost" onClick={closePanel}>
                    Close
                  </Button>
                </div>
                {desk.canEdit ? (
                <>
                <div className="min-h-0 flex-1 space-y-3 overflow-auto pr-1">
                  <div>
                    <Label htmlFor="labor-person">Person</Label>
                    <Select
                      id="labor-person"
                      value={draft.employeeId}
                      onChange={(e) => setDraft({ ...draft, employeeId: e.target.value })}
                    >
                      <option value="">Choose</option>
                      {desk.people.map((person) => (
                        <option key={person.employeeId} value={person.employeeId}>
                          {person.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div>
                    <Label htmlFor="labor-job">Job</Label>
                    <Select
                      id="labor-job"
                      value={draft.fieldJobId}
                      onChange={(e) => setDraft({ ...draft, fieldJobId: e.target.value, costCodeId: "" })}
                    >
                      <option value="">Choose</option>
                      {desk.jobs.map((job) => (
                        <option key={job.id} value={job.id}>
                          {job.number} {job.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div>
                    <Label htmlFor="labor-code">Cost code</Label>
                    {archivedHold && editingSpan ? (
                      <p data-testid="labor-archived-code" className="mb-1 text-sm">
                        {editingSpan.costCode} · archived
                      </p>
                    ) : null}
                    <Select
                      id="labor-code"
                      value={codeInList ? draft.costCodeId : ""}
                      onChange={(e) => {
                        const value = e.target.value;
                        if (value === "" && archivedHold) return;
                        setDraft({ ...draft, costCodeId: value === "__none__" ? "" : value });
                      }}
                    >
                      <option value="">{archivedHold ? "Leave archived code" : "None"}</option>
                      {archivedHold ? <option value="__none__">None</option> : null}
                      {codes.map((code) => (
                        <option key={code.id} value={code.id}>
                          {code.code} {code.description}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <Label htmlFor="labor-start">Start</Label>
                      <Input id="labor-start" type="date" value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} />
                    </div>
                    <div>
                      <Label htmlFor="labor-end">End</Label>
                      <Input id="labor-end" type="date" value={draft.end} onChange={(e) => setDraft({ ...draft, end: e.target.value })} />
                    </div>
                  </div>
                  <div>
                    <Label htmlFor="labor-pct">Allocation %</Label>
                    <Input
                      id="labor-pct"
                      inputMode="numeric"
                      value={draft.allocationPct}
                      onChange={(e) => setDraft({ ...draft, allocationPct: e.target.value })}
                    />
                  </div>
                  <div>
                    <Label htmlFor="labor-note">Note</Label>
                    <Textarea id="labor-note" value={draft.note} maxLength={500} onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
                  </div>
                  {overlapHint ? <p className="text-xs text-warn">{overlapHint}</p> : null}
                  {panelError ? <p className="text-sm text-danger">{panelError}</p> : null}
                  {draft.id ? (
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      disabled={deleteM.isPending}
                      onClick={() => {
                        if (!draft.id) return;
                        if (!window.confirm("Delete this assignment?")) return;
                        deleteM.mutate(draft.id);
                      }}
                    >
                      Delete
                    </Button>
                  ) : null}
                </div>
                <StickySaveBar
                  edge="bottom"
                  dirty={dirty}
                  pending={saveM.isPending}
                  valid={draftValid}
                  saveLabel={draft.id ? "Save" : "Add"}
                  onSave={() => saveM.mutate()}
                  onDiscard={() => {
                    if (baseline) setDraft(baseline);
                    setPanelError(null);
                  }}
                />
                </>
                ) : (
                  <ReadOnlyAssignment draft={draft} people={desk.people} jobs={desk.jobs} assignments={desk.assignments} />
                )}
              </aside>
            ) : null}
          </div>
        </div>
      ) : null}

      {tab === "use" ? (
        <Utilization
          view={utilView}
          onView={pickView}
          pending={utilQ.isPending}
          error={utilQ.isError ? errText(utilQ.error) : null}
          ready={utilQ.data?.ready ?? false}
          model={utilQ.data?.model ?? null}
          canEdit={utilQ.data?.canEditCapacity ?? false}
          capHours={capHours}
          capDays={capDays}
          capDirty={capDirty}
          capPending={capM.isPending}
          capError={capM.isError ? errText(capM.error) : null}
          drill={drill}
          onDrill={setDrill}
          onHours={setCapHours}
          onToggleDay={(day) =>
            setCapDays((days) => (days.includes(day) ? days.filter((d) => d !== day) : [...days, day].sort((a, b) => a - b)))
          }
          onSaveCap={() => capM.mutate()}
          onDiscardCap={() => {
            const [hours, days] = capBase.split("|");
            setCapHours(hours);
            setCapDays(days.split(",").filter(Boolean).map(Number));
          }}
        />
      ) : null}

      {tab === "actual" ? (
        <Variance
          start={varStart}
          end={varEnd}
          onStart={setVarStart}
          onEnd={setVarEnd}
          pending={varStart <= varEnd && varQ.isPending}
          error={varQ.isError ? errText(varQ.error) : varStart > varEnd ? "End date is before the start date." : null}
          ready={varQ.data?.ready ?? false}
          people={varQ.data?.people ?? []}
          jobs={varQ.data?.jobs ?? []}
        />
      ) : null}
      </div>
    </div>
  );
}

function ReadOnlyAssignment({
  draft,
  people,
  jobs,
  assignments,
}: {
  draft: Draft;
  people: { employeeId: number; name: string }[];
  jobs: { id: number; number: string; name: string }[];
  assignments: LaborSpan[];
}) {
  const person = people.find((row) => row.employeeId === Number(draft.employeeId));
  const job = jobs.find((row) => row.id === Number(draft.fieldJobId));
  const span = assignments.find((row) => row.id === draft.id);
  const code = span?.costCode ?? "";
  const codeText = code ? (span?.costCodeActive === false ? `${code} · archived` : code) : "None";
  const rows: [string, string][] = [
    ["Person", person?.name ?? ""],
    ["Job", job ? `${job.number} ${job.name}` : ""],
    ["Cost code", codeText],
    ["Start", draft.start ? formatDay(draft.start, { month: "short", day: "numeric", year: "numeric" }) : ""],
    ["End", draft.end ? formatDay(draft.end, { month: "short", day: "numeric", year: "numeric" }) : ""],
    ["Allocation", draft.allocationPct ? `${draft.allocationPct}%` : ""],
    ["Note", draft.note.trim() || "No note"],
  ];
  return (
    <div data-testid="labor-readonly" className="min-h-0 flex-1 space-y-3 overflow-auto pr-1">
      {rows.map(([label, value]) => (
        <div key={label}>
          <div className="text-xs text-muted">{label}</div>
          <div className="text-sm">{value || "—"}</div>
        </div>
      ))}
    </div>
  );
}

function PersonRow({
  person,
  columns,
  bars,
  spans,
  grain,
  canEdit,
  onEmpty,
  onBar,
}: {
  person: LaborPerson;
  columns: BoardColumn[];
  bars: ReturnType<typeof layoutBars>;
  spans: LaborSpan[];
  grain: BoardGrain;
  canEdit: boolean;
  onEmpty: (day: string) => void;
  onBar: (id: number) => void;
}) {
  const colorBlind = useColorBlind();
  const lanes = Math.max(1, bars.reduce((max, bar) => Math.max(max, bar.lane + 1), 1));
  return (
    <div className="flex border-b border-border/70">
      <div className="sticky left-0 z-10 flex w-40 shrink-0 flex-col justify-center bg-bg px-2 py-1">
        <div className="truncate text-sm">{person.name}</div>
        <div className="truncate text-[11px] text-muted">{person.title || person.roleLabel}</div>
      </div>
      <div className="relative min-w-0 flex-1" style={{ minHeight: `${lanes * 1.7 + 0.35}rem` }}>
        <div className="absolute inset-0 grid" style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }}>
          {columns.map((col) => {
            const over = columnOver(spans, person.employeeId, col);
            const weekend = grain === "day" && isoWeekday(col.start) >= 6;
            return (
              <button
                key={col.start}
                type="button"
                aria-label={`${person.name} ${col.start}`}
                data-testid={over ? "labor-over" : undefined}
                disabled={!canEdit}
                className={cn("h-full border-l border-border/40", over && "bg-danger/25", !over && weekend && "bg-raised/60")}
                onClick={() => onEmpty(col.start)}
              />
            );
          })}
        </div>
        {bars.map((bar) => {
          const fill = barColor(bar, colorBlind);
          return (
          <button
            key={bar.id}
            type="button"
            title={`${bar.jobNumber} ${bar.jobName} · ${bar.allocationPct}%${bar.pto ? " · PTO" : ""}`}
            data-testid={bar.pto ? "labor-pto" : undefined}
            data-pto={bar.pto ? "1" : undefined}
            className="absolute z-10 truncate rounded-sm px-1 text-left text-[11px] font-medium"
            style={{
              left: `${(bar.startCol / columns.length) * 100}%`,
              width: `calc(${(bar.span / columns.length) * 100}% - 2px)`,
              top: `${bar.lane * 1.7 + 0.15}rem`,
              height: "1.5rem",
              backgroundColor: fill,
              color: colorBlind ? inkFor(fill) : "#ffffff",
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (bar.pto) return;
              onBar(bar.id);
            }}
          >
            {bar.jobNumber} {bar.jobName}
          </button>
          );
        })}
      </div>
    </div>
  );
}

function Utilization({
  view,
  onView,
  pending,
  error,
  ready,
  model,
  canEdit,
  capHours,
  capDays,
  capDirty,
  capPending,
  capError,
  drill,
  onDrill,
  onHours,
  onToggleDay,
  onSaveCap,
  onDiscardCap,
}: {
  view: LaborView;
  onView: (next: LaborView) => void;
  pending: boolean;
  error: string | null;
  ready: boolean;
  model: {
    view: LaborView;
    grain: "week" | "month";
    thisPct: number | null;
    nextPct: number | null;
    weeks: { start: string; end: string }[];
    cells: { crew: string; label: string; weekStart: string; pct: number }[];
    people: { employeeId: number; name: string; crew: string; label: string; weeks: { weekStart: string; pct: number; jobs: string[] }[] }[];
    bench: { employeeId: number; name: string; label: string; rangePct: number }[];
  } | null;
  canEdit: boolean;
  capHours: string;
  capDays: number[];
  capDirty: boolean;
  capPending: boolean;
  capError: string | null;
  drill: { crew: string; weekStart: string } | null;
  onDrill: (next: { crew: string; weekStart: string } | null) => void;
  onHours: (value: string) => void;
  onToggleDay: (day: number) => void;
  onSaveCap: () => void;
  onDiscardCap: () => void;
}) {
  const rangeRow = (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <RangeControl view={view} onChange={onView} />
    </div>
  );
  if (pending) {
    return (
      <div className="pt-2">
        {rangeRow}
        <ListSkeleton label="Loading utilization" />
      </div>
    );
  }
  if (error) {
    return (
      <div className="pt-2">
        {rangeRow}
        <p className="py-4 text-sm text-danger">{error}</p>
      </div>
    );
  }
  if (!ready || !model) {
    return (
      <div className="pt-2">
        {rangeRow}
        <p className="py-6 text-sm text-muted">Labor turns on with the next release.</p>
      </div>
    );
  }

  const rows = [...new Map(model.cells.map((cell) => [cell.crew, cell.label])).entries()];
  const drilled = drill
    ? model.people.filter((person) => person.crew === drill.crew).map((person) => ({
        ...person,
        week: person.weeks.find((week) => week.weekStart === drill.weekStart),
      }))
    : [];

  return (
    <div data-testid="labor-util" className="flex min-h-0 flex-1 flex-col gap-2 pt-2">
      {rangeRow}
      <div className="flex shrink-0 flex-wrap items-end gap-6">
        <div>
          <div className="text-xs uppercase tracking-wide text-muted">This week</div>
          <div data-testid="labor-this-week" className="font-display text-3xl font-semibold">
            {formatPct(model.thisPct)}
          </div>
        </div>
        <div>
          <div className="text-xs uppercase tracking-wide text-muted">Next week</div>
          <div data-testid="labor-next-week" className="font-display text-3xl font-semibold">
            {formatPct(model.nextPct)}
          </div>
        </div>
        <p className="max-w-sm text-xs text-muted">
          Assigned person-days divided by the people on the shop. Weekends count only when the shop says so. Over 100% stays over.
        </p>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-h-0 overflow-auto">
          <table
            data-testid="labor-heat"
            className="w-max min-w-full border-collapse text-xs"
            style={{ minWidth: heatGridMinWidth(model.weeks.length) }}
          >
            <thead className="sticky top-0 z-20 bg-bg">
              <tr>
                <th
                  className="sticky left-0 z-30 bg-bg px-2 py-1 text-left font-medium text-muted"
                  style={{ minWidth: HEAT_ROLE_MIN_PX }}
                >
                  Trade
                </th>
                {model.weeks.map((week) => (
                  <th
                    key={week.start}
                    className="px-0.5 py-1 text-center font-medium text-muted"
                    style={{ minWidth: HEAT_CELL_MIN_PX }}
                  >
                    {columnLabel(week.start, model.grain)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(([crew, label]) => (
                <tr key={crew}>
                  <th
                    className="sticky left-0 z-10 bg-bg px-2 py-1 text-left font-medium"
                    style={{ minWidth: HEAT_ROLE_MIN_PX }}
                  >
                    {label}
                  </th>
                  {model.weeks.map((week) => {
                    const cell = model.cells.find((row) => row.crew === crew && row.weekStart === week.start);
                    const pct = cell?.pct ?? 0;
                    const tone = heatTone(pct);
                    return (
                      <td key={week.start} className="p-0.5" style={{ minWidth: HEAT_CELL_MIN_PX }}>
                        <button
                          type="button"
                          data-testid={tone === "over" ? "labor-over-cell" : undefined}
                          className={cn("h-9 w-full rounded-sm text-[11px]", TONE[tone])}
                          style={{ minWidth: HEAT_CELL_MIN_PX }}
                          onClick={() => onDrill({ crew, weekStart: week.start })}
                        >
                          {formatPct(pct)}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {drill ? (
            <div className="mt-2 rounded-sm border border-border p-2">
              <div className="mb-1 flex items-center justify-between">
                <h2 className="text-sm font-semibold">
                  {rows.find(([key]) => key === drill.crew)?.[1]} · {columnLabel(drill.weekStart, model.grain)}
                </h2>
                <Button type="button" size="sm" variant="ghost" onClick={() => onDrill(null)}>
                  Close
                </Button>
              </div>
              <ul className="space-y-1 text-sm">
                {drilled.map((person) => (
                  <li key={person.employeeId}>
                    <span className="font-medium">{person.name}</span>
                    <span className="text-muted"> · {formatPct(person.week?.pct ?? 0)}</span>
                    {person.week?.jobs.length ? <span className="text-muted"> · {person.week.jobs.join(", ")}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        <div className="flex min-h-0 flex-col gap-3 overflow-auto">
          <section data-testid="labor-bench" className="rounded-sm border border-border p-2">
            <h2 className="text-sm font-semibold">Bench</h2>
            <p className="mb-1 text-[11px] text-muted">Unassigned or under 50% for these {laborViewLabel(model.view)}.</p>
            {model.bench.length ? (
              <ul className="space-y-1 text-sm">
                {model.bench.map((person) => (
                  <li key={person.employeeId} className="flex justify-between gap-2">
                    <span className="truncate">{person.name}</span>
                    <span className="shrink-0 text-muted">{formatPct(person.rangePct)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">Everyone is at least half assigned.</p>
            )}
          </section>
          <section className="rounded-sm border border-border p-2">
            <h2 className="text-sm font-semibold">Available capacity</h2>
            <p className="mb-2 text-[11px] text-muted">
              {capDays.map((day) => weekdayName(day)).join(", ") || "No days"} · {capHours || "0"} hours
            </p>
            {canEdit ? (
              <>
                <Label htmlFor="labor-hours">Hours a day</Label>
                <Input id="labor-hours" inputMode="decimal" value={capHours} onChange={(e) => onHours(e.target.value)} />
                <div className="mt-2 flex flex-wrap gap-1">
                  {[1, 2, 3, 4, 5, 6, 7].map((day) => (
                    <button
                      key={day}
                      type="button"
                      aria-pressed={capDays.includes(day)}
                      className={cn(
                        "h-10 rounded-sm border px-2 text-sm",
                        capDays.includes(day) ? "border-border-strong bg-raised" : "border-border text-muted",
                      )}
                      onClick={() => onToggleDay(day)}
                    >
                      {weekdayName(day)}
                    </button>
                  ))}
                </div>
                {capError ? <p className="mt-1 text-sm text-danger">{capError}</p> : null}
                <StickySaveBar
                  edge="bottom"
                  dirty={capDirty}
                  pending={capPending}
                  valid={capDays.length > 0 && Number(capHours) > 0 && Number(capHours) <= 24}
                  onSave={onSaveCap}
                  onDiscard={onDiscardCap}
                />
              </>
            ) : (
              <p className="text-xs text-muted">Owners and admins change this.</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function Variance({
  start,
  end,
  onStart,
  onEnd,
  pending,
  error,
  ready,
  people,
  jobs,
}: {
  start: string;
  end: string;
  onStart: (value: string) => void;
  onEnd: (value: string) => void;
  pending: boolean;
  error: string | null;
  ready: boolean;
  people: { key: string; label: string; planned: number; actual: number; variance: number; bookedNotClocked: boolean; clockedNotBooked: boolean }[];
  jobs: { key: string; label: string; planned: number; actual: number; variance: number; bookedNotClocked: boolean; clockedNotBooked: boolean }[];
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 pt-2">
      <div className="flex shrink-0 flex-wrap items-end gap-2">
        <div>
          <Label htmlFor="labor-var-start">From</Label>
          <Input id="labor-var-start" type="date" value={start} onChange={(e) => onStart(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="labor-var-end">To</Label>
          <Input id="labor-var-end" type="date" value={end} onChange={(e) => onEnd(e.target.value)} />
        </div>
        <p className="pb-2 text-xs text-muted">Past dates. Planned hours skip days the shop does not work. Clocked hours include every day.</p>
      </div>
      {pending ? <ListSkeleton label="Loading planned versus actual" /> : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      {ready && !pending && !error ? (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-auto lg:grid-cols-2">
          <VarTable title="People" rows={people} />
          <VarTable title="Jobs" rows={jobs} />
        </div>
      ) : null}
    </div>
  );
}

function VarTable({
  title,
  rows,
}: {
  title: string;
  rows: { key: string; label: string; planned: number; actual: number; variance: number; bookedNotClocked: boolean; clockedNotBooked: boolean }[];
}) {
  return (
    <section className="min-h-0 overflow-auto rounded-sm border border-border">
      <h2 className="sticky top-0 bg-bg px-2 py-1 text-sm font-semibold">{title}</h2>
      {!rows.length ? <p className="px-2 py-2 text-sm text-muted">Nothing in this range.</p> : null}
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted">
          <tr>
            <th className="px-2 py-1 font-medium">Name</th>
            <th className="px-2 py-1 font-medium">Planned</th>
            <th className="px-2 py-1 font-medium">Actual</th>
            <th className="px-2 py-1 font-medium">Variance</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-t border-border/70">
              <td className="px-2 py-1">
                <div className="truncate">{row.label}</div>
                <div className="flex flex-wrap gap-1">
                  {row.bookedNotClocked ? <span className="rounded-sm bg-warn/30 px-1 text-[11px]">Booked, not clocked</span> : null}
                  {row.clockedNotBooked ? <span className="rounded-sm bg-danger/20 px-1 text-[11px]">Clocked, not booked</span> : null}
                </div>
              </td>
              <td className="px-2 py-1 tabular-nums">{formatHours(row.planned)}</td>
              <td className="px-2 py-1 tabular-nums">{formatHours(row.actual)}</td>
              <td className={cn("px-2 py-1 tabular-nums", row.variance < 0 ? "text-danger" : "text-ok")}>{formatHours(row.variance)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
