import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TimeWeekReview } from "@/components/time-week-review";
import { useClientNow } from "@/components/use-client-now";
import { localCalendarDay } from "@/lib/clock-time";
import { ApprovalChip } from "@/components/approval-chip";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { ListSkeleton } from "@/components/skeleton";
import { RecodeList, TbdMark, useJobCostCodes } from "@/components/cost-code-picker";
import { cn } from "@/lib/cn";
import { keepCostCode, TBD_CHOICE_LABEL, timeCodeChoices } from "@/lib/cost-codes-core";
import { lastForJob, rememberForJob } from "@/lib/time-memory";
import { routingSaveFields } from "@/lib/manufacturing/routing-core";
import { TimeRoutingPick } from "@/components/time-routing-pick";
import { listMyJobs } from "@/lib/field-jobs";
import { weekStartOf } from "@/lib/time-shop";
import { reviewWeekDays, statedDayHours, WEEK_STILL_OPEN, weekHasEnded, weekPayTotals } from "@/lib/time-week";
import {
  addDays,
  deleteTimeSegment,
  formatMin,
  getTimeDesk,
  getTimePrefs,
  nowMinutes,
  parseMin,
  saveTimeSegment,
  submitTimeWeek,
  recodeTimeSegment,
  todayIso,
  type TimeSegment,
} from "@/lib/time";

/**
 * Time entry for phones and tablets (S-600 below the lg breakpoint). Same server
 * functions and query keys as the desktop drag-and-drop sheet; nothing here needs
 * a drag. One column, 48px+ targets, 16px fields (no iOS zoom), native pickers.
 */

const MON_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const SUN_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const field =
  "box-border block h-12 w-full min-w-0 rounded-md border border-border bg-bg px-3 text-base text-fg placeholder:text-subtle focus:border-border-strong";
const label = "mb-1 block text-sm font-medium text-muted";
const bigBtn =
  "inline-flex h-14 w-full items-center justify-center rounded-md px-4 text-lg font-semibold active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-40";
const btn =
  "inline-flex h-12 min-w-12 items-center justify-center rounded-md border border-border bg-raised px-4 text-base font-medium text-fg disabled:opacity-40";

type Kind = "job" | "proposal" | "task";
type Form = {
  id?: number;
  date: string;
  targetKey: string;
  codeId: string;
  costCodeId: string;
  mode: "span" | "hours";
  start: string;
  end: string;
  hours: string;
  pay: "straight" | "ot";
  note: string;
};

const blank = (date: string, keep?: Partial<Form>): Form => ({
  date,
  targetKey: keep?.targetKey ?? "",
  codeId: keep?.codeId ?? "",
  costCodeId: keep?.costCodeId ?? "",
  mode: keep?.mode ?? "span",
  start: "",
  end: "",
  hours: "",
  pay: "straight",
  note: "",
});

const spanHours = (row: { hours: number; inMin: number | null; outMin: number | null }) =>
  row.hours || (row.inMin != null && row.outMin != null ? (row.outMin - row.inMin) / 60 : 0);

const hm = (hours: number) => {
  const mins = Math.round(hours * 60);
  return `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, "0")}`;
};

function errText(err: unknown, fallback: string) {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function TimeMobile() {
  const qc = useQueryClient();
  const deviceNow = useClientNow(30_000);
  const today = todayIso();
  const [week, setWeek] = useState(() => weekStartOf(today, "Monday"));
  const [date, setDate] = useState(today);
  const [form, setForm] = useState<Form>(() => blank(today));
  const [baseline, setBaseline] = useState<Form>(() => blank(today));
  const [clockTarget, setClockTarget] = useState("");
  const [clockCode, setClockCode] = useState("");
  const [clockCost, setClockCost] = useState("");
  const [clockNote, setClockNote] = useState("");
  const [clockRouting, setClockRouting] = useState("");
  const [clockRoutingTouched, setClockRoutingTouched] = useState(false);
  const [formRouting, setFormRouting] = useState("");
  const [formRoutingTouched, setFormRoutingTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  const deskQ = useQuery({ queryKey: ["time", week], queryFn: () => getTimeDesk({ data: { week } }) });
  const prefs = useQuery({ queryKey: ["time-prefs"], queryFn: () => getTimePrefs() });
  const weekAnchor = prefs.data?.weekStart === "Sunday" ? "Sunday" : "Monday";
  const todayWeek = weekStartOf(today, weekAnchor);
  const jobIdOf = (key: string) => (key.startsWith("field:") ? Number(key.slice(6)) : null);
  const clockCodes = useJobCostCodes(jobIdOf(clockTarget));
  const formCodes = useJobCostCodes(jobIdOf(form.targetKey));
  const clockNeeds = clockCodes.available && clockCodes.active.length > 0;
  const formNeeds = formCodes.available && formCodes.active.length > 0;
  const clockChoices = timeCodeChoices(clockCodes.active);
  const formCostList = [...timeCodeChoices(formCodes.active), ...formCodes.codes.filter((c) => String(c.id) === form.costCodeId && !timeCodeChoices(formCodes.active).includes(c))];
  /**
   * A new job brings back the category and cost code last used on it.
   * The same job firing again (the phone does this when the option list refreshes) keeps what is already picked.
   */
  function jobPick(key: string, currentKey: string, currentCode: string): { codeId: string; costCodeId: string } | null {
    if (key === currentKey) return null;
    const last = lastForJob(key);
    return {
      codeId: last.codeId ? String(last.codeId) : currentCode,
      costCodeId: last.costCodeId ? String(last.costCodeId) : "",
    };
  }
  const nowQ = useQuery({ queryKey: ["time", todayWeek], queryFn: () => getTimeDesk({ data: { week: todayWeek } }) });
  const favQ = useQuery({ queryKey: ["time-fav"], queryFn: () => listMyJobs() });
  const DAY_SHORT = weekAnchor === "Sunday" ? SUN_SHORT : MON_SHORT;
  useEffect(() => {
    if (!prefs.data) return;
    const start = weekStartOf(today, prefs.data.weekStart === "Sunday" ? "Sunday" : "Monday");
    setWeek((current) => (current === weekStartOf(current, prefs.data?.weekStart === "Sunday" ? "Sunday" : "Monday") ? current : start));
  }, [prefs.data, today]);
  const military = prefs.data?.clockStyle === "military";
  const weekCap = Number(prefs.data?.weekHours);
  const cap = Number.isFinite(weekCap) && weekCap > 0 ? weekCap : 40;
  const dayLen = statedDayHours({ weekStart: week, dayHours: Number(prefs.data?.dayHours) });
  const clock = (n: number | null) => {
    if (n == null) return "—";
    const h = Math.floor(n / 60);
    const m = String(n % 60).padStart(2, "0");
    return military ? `${String(h).padStart(2, "0")}:${m}` : `${h % 12 || 12}:${m} ${h >= 12 ? "PM" : "AM"}`;
  };

  const desk = deskQ.data;
  const readOnly = Boolean(desk?.readOnly);
  const weekSubmitted = Boolean(desk?.submittedAt);
  const todaySubmitted = Boolean(nowQ.data?.submittedAt);
  const targets = desk?.targets ?? nowQ.data?.targets ?? [];
  const codes = (desk?.codes ?? nowQ.data?.codes ?? []).filter((c) => c.active);
  const favKeys = new Set((favQ.data ?? []).map((row) => `field:${row.id}`));
  const kindOf = (key: string): Kind | null => targets.find((t) => t.key === key)?.kind ?? null;
  const segments = desk?.segments ?? [];
  const open = (nowQ.data?.segments ?? []).find((s) => s.workDate === today && s.inMin != null && s.outMin == null);

  const refresh = () => void qc.invalidateQueries({ queryKey: ["time"] });
  const save = useMutation({ mutationFn: saveTimeSegment });
  const remove = useMutation({
    mutationFn: deleteTimeSegment,
    onSuccess: () => {
      setConfirmId(null);
      setDone("Entry deleted.");
      refresh();
    },
    onError: (err) => setError(errText(err, "Could not delete that entry.")),
  });
  const submitWeek = useMutation({
    mutationFn: () => {
      if (!deviceNow) throw new Error(WEEK_STILL_OPEN);
      return submitTimeWeek({ data: { week, deviceDay: localCalendarDay(deviceNow) } });
    },
    onSuccess: () => {
      setReviewOpen(false);
      setDone("Week submitted.");
      refresh();
    },
    onError: (err) => setError(errText(err, "Could not submit the week.")),
  });

  function targetOptions() {
    const jobs = targets.filter((t) => t.kind === "job");
    const fav = jobs.filter((t) => favKeys.has(t.key));
    const rest = jobs.filter((t) => !favKeys.has(t.key));
    const groups: [string, typeof targets][] = [
      ["Favorite jobs", fav],
      [fav.length ? "Other jobs" : "Jobs", rest],
      ["Proposals", targets.filter((t) => t.kind === "proposal")],
      ["Tasks (no job)", targets.filter((t) => t.kind === "task")],
    ];
    return groups
      .filter(([, list]) => list.length)
      .map(([name, list]) => (
        <optgroup key={name} label={name}>
          {list.map((t) => (
            <option key={t.key} value={t.key}>
              {t.number} · {t.name}
            </option>
          ))}
        </optgroup>
      ));
  }

  function codeOptions() {
    return codes.map((c) => (
      <option key={c.id} value={String(c.id)}>
        {c.code} · {c.name}
      </option>
    ));
  }

  function rowTitle(row: TimeSegment) {
    if (row.projectLabel) return row.projectLabel;
    const t = targets.find((x) => x.key === row.targetKey);
    return t ? `${t.number} · ${t.name}` : "No job";
  }

  async function run(fn: () => Promise<unknown>, ok: string) {
    setError(null);
    setDone(null);
    try {
      await fn();
      setDone(ok);
      refresh();
      return true;
    } catch (err) {
      setError(errText(err, "Could not save time."));
      return false;
    }
  }

  function clockIn() {
    const kind = kindOf(clockTarget);
    if (!kind) return setError("Pick a job or task to clock in on.");
    if (kind !== "task" && !clockCode) return setError("Pick a category.");
    if (clockCodes.error) return setError(clockCodes.error);
    const clockPick = clockNeeds ? clockChoices.find((c) => String(c.id) === clockCost) : undefined;
    const clockCostOk = Boolean(clockPick);
    if (clockNeeds && !clockCostOk) return setError("Pick a cost code.");
    if (kind !== "task") rememberForJob(clockTarget, { codeId: Number(clockCode), costCodeId: clockCostOk ? Number(clockCost) : null });
    void run(
      () =>
        save.mutateAsync({
          data: {
            userId: nowQ.data?.viewerUserId,
            workDate: today,
            inMin: nowMinutes(),
            outMin: null,
            hours: 0,
            pay: "straight",
            charge: kind,
            targetKey: clockTarget,
            codeId: kind === "task" ? undefined : Number(clockCode),
            costCodeId: clockCostOk ? Number(clockCost) : null,
            allowTbd: Boolean(clockPick?.isDefault),
            note: clockNote.trim(),
            ...routingSaveFields(clockRouting, clockRoutingTouched),
          },
        }),
      "Clocked in.",
    ).then((ok) => ok && setClockNote(""));
  }

  function clockOut() {
    if (!open || open.inMin == null || !open.targetKey) return;
    const out = nowMinutes();
    if (out <= open.inMin) return setError("Clock out needs at least a minute on the clock.");
    void run(
      () =>
        save.mutateAsync({
          data: {
            id: open.id,
            userId: nowQ.data?.viewerUserId,
            workDate: open.workDate,
            inMin: open.inMin,
            outMin: out,
            hours: 0,
            pay: open.pay,
            charge: open.charge,
            targetKey: open.targetKey!,
            codeId: open.charge === "task" ? undefined : open.codeId || undefined,
            costCodeId: open.costCodeId,
            note: open.note,
          },
        }),
      `Clocked out at ${clock(out)}.`,
    );
  }

  function submitForm(e: FormEvent) {
    e.preventDefault();
    const kind = kindOf(form.targetKey);
    if (!form.date) return setError("Pick a date.");
    if (!kind) return setError("Pick a job or task.");
    if (kind !== "task" && !form.codeId) return setError("Pick a category.");
    if (formCodes.error) return setError(formCodes.error);
    const formCost = formNeeds || form.costCodeId ? formCostList.find((c) => String(c.id) === form.costCodeId) : undefined;
    if (formNeeds && !formCost && !form.id) return setError("Pick a cost code.");
    if (kind !== "task") rememberForJob(form.targetKey, { codeId: Number(form.codeId), costCodeId: formCost ? formCost.id : null });
    let inMin: number | null = null;
    let outMin: number | null = null;
    let hours = 0;
    if (form.mode === "span") {
      inMin = parseMin(form.start);
      outMin = form.end ? parseMin(form.end) : null;
      if (inMin == null) return setError("Enter a start time.");
      if (form.end && outMin == null) return setError("Enter an end time.");
      if (outMin != null && outMin <= inMin) return setError("End is before start. Split it at midnight.");
    } else {
      hours = Number(form.hours);
      if (!(hours > 0) || hours > 16) return setError("Enter hours between 0.25 and 16.");
    }
    const editing = Boolean(form.id);
    void run(
      () =>
        save.mutateAsync({
          data: {
            id: form.id,
            userId: desk?.viewerUserId,
            workDate: form.date,
            inMin,
            outMin,
            hours,
            pay: form.pay,
            charge: kind,
            targetKey: form.targetKey,
            codeId: kind === "task" ? undefined : Number(form.codeId),
            costCodeId: formCost ? formCost.id : null,
            allowTbd: Boolean(formCost?.isDefault),
            note: form.note.trim(),
            ...routingSaveFields(formRouting, formRoutingTouched),
          },
        }),
      editing ? "Entry updated." : "Time saved.",
    ).then((ok) => {
      if (!ok) return;
      setWeek(weekStartOf(form.date, weekAnchor));
      setDate(form.date);
      const cleared = blank(form.date, { targetKey: form.targetKey, codeId: form.codeId, costCodeId: form.costCodeId, mode: form.mode });
      setForm(cleared);
      setBaseline(cleared);
    });
  }

  function edit(row: TimeSegment) {
    setError(null);
    setDone(null);
    const next: Form = {
      id: row.id,
      date: row.workDate,
      targetKey: row.targetKey ?? "",
      codeId: row.codeId ? String(row.codeId) : "",
      costCodeId: row.costCodeId ? String(row.costCodeId) : "",
      mode: row.inMin != null ? "span" : "hours",
      start: formatMin(row.inMin),
      end: formatMin(row.outMin),
      hours: row.inMin == null ? String(row.hours) : "",
      pay: row.pay,
      note: row.note,
    };
    setForm(next);
    setBaseline(next);
    setFormRouting(row.workOrderId && row.routingStepId ? `${row.workOrderId}:${row.routingStepId}` : "");
    setFormRoutingTouched(false);
    window.setTimeout(() => formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 0);
  }

  const dayTotals = DAY_SHORT.map((_, i) => {
    const rows = segments.filter((s) => s.workDate === addDays(week, i));
    return {
      st: rows.filter((r) => r.pay !== "ot").reduce((n, r) => n + spanHours(r), 0),
      ot: rows.filter((r) => r.pay === "ot").reduce((n, r) => n + spanHours(r), 0),
    };
  });
  const weekendOt = prefs.data ? prefs.data.weekendOt : false;
  const weekPay = weekPayTotals(
    segments.map((s) => ({ workDate: s.workDate, hours: spanHours(s), pay: s.pay })),
    { weekStart: week, weekHours: cap, dayHours: dayLen ?? undefined, weekendOt },
  );
  const weekSt = weekPay.straight;
  const weekOt = weekPay.ot;
  const reviewDates = DAY_SHORT.map((_, i) => addDays(week, i));
  const reviewPays = reviewWeekDays(
    segments.map((s) => ({ workDate: s.workDate, hours: spanHours(s), pay: s.pay })),
    { weekStart: week, weekHours: cap, dayHours: dayLen ?? undefined, weekendOt },
    reviewDates,
  );
  const deviceDay = deviceNow ? localCalendarDay(deviceNow) : "";
  const weekEnded = deviceDay ? weekHasEnded(week, deviceDay) : false;
  const weekLabel = new Date(`${week}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const dayLabel = (iso: string) =>
    iso === today ? "Today" : new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
  const dayRows = segments.filter((s) => s.workDate === date).sort((a, b) => (a.inMin ?? 9999) - (b.inMin ?? 9999));
  const editable = !readOnly && !weekSubmitted;
  const formKind = kindOf(form.targetKey);
  const loading = deskQ.isLoading;

  function entry(row: TimeSegment) {
    return (
      <li key={row.id} className="rounded-md border border-border bg-surface p-3" data-testid="time-entry">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className="break-words text-base font-semibold leading-snug">{rowTitle(row)}</p>
            <p className="mt-0.5 text-sm text-muted">
              {row.inMin != null ? `${clock(row.inMin)} – ${row.outMin != null ? clock(row.outMin) : "on the clock"}` : "Hours only"}
              {row.charge !== "task" && row.codeName ? ` · ${row.code} ${row.codeName}` : ""}
              {row.costCodeIsDefault ? <TbdMark className="ml-1" /> : row.costCode ? ` · ${row.costCode}` : ""}
            </p>
            {row.note ? <p className="mt-1 break-words text-sm text-fg/90">{row.note}</p> : null}
          </div>
          <div className="shrink-0 text-right">
            <p className="font-mono text-lg font-semibold">{hm(spanHours(row))}</p>
            <p className="text-sm text-muted">{row.pay === "ot" ? "OT" : "ST"}</p>
          </div>
        </div>
        {editable ? (
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button type="button" className={btn} onClick={() => edit(row)}>
              Edit
            </button>
            <button
              type="button"
              className={cn(btn, confirmId === row.id && "border-danger/40 bg-danger/15 text-danger")}
              disabled={remove.isPending}
              onClick={() => {
                if (confirmId !== row.id) return setConfirmId(row.id);
                remove.mutate({ data: { id: row.id } });
              }}
            >
              {confirmId === row.id ? "Tap to delete" : "Delete"}
            </button>
          </div>
        ) : null}
      </li>
    );
  }

  return (
    <div className="mx-auto max-w-xl space-y-5 pb-10" data-testid="time-mobile">
      {error ? (
        <p role="alert" className="rounded-md border border-danger/30 bg-danger/15 px-3 py-3 text-base text-danger">
          {error}
        </p>
      ) : done ? (
        <p role="status" className="rounded-md border border-border bg-raised px-3 py-3 text-base">
          {done}
        </p>
      ) : null}

      {/* Clock in / out (today) */}
      <section className="rounded-lg border border-border bg-surface p-4" aria-labelledby="tm-clock" data-help="time-clock">
        <h2 id="tm-clock" className="text-lg font-semibold">
          {open ? "On the clock" : "Clock in"}
        </h2>
        {nowQ.data?.readOnly ? (
          <p className="mt-2 text-base text-muted">Your time is view only.</p>
        ) : todaySubmitted ? (
          <p className="mt-2 text-base text-muted">This week is submitted. Time is read only.</p>
        ) : open ? (
          <div className="mt-2 space-y-3">
            <p className="text-base">
              Since <span className="font-mono font-semibold">{clock(open.inMin)}</span> on{" "}
              <span className="font-semibold">{rowTitle(open)}</span>
              {open.codeName ? <span className="text-muted"> · {open.codeName}</span> : null}
            </p>
            <button type="button" className={cn(bigBtn, "bg-primary text-primary-fg")} disabled={save.isPending} onClick={clockOut}>
              Clock out
            </button>
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            <div>
              <label className={label} htmlFor="tm-clock-job">Job or task</label>
              <select id="tm-clock-job" className={field} value={clockTarget} onChange={(e) => {
                const key = e.target.value;
                const next = jobPick(key, clockTarget, clockCode);
                if (!next) return;
                setClockTarget(key);
                setClockCode(next.codeId);
                setClockCost(next.costCodeId);
                setClockRouting("");
                setClockRoutingTouched(false);
              }}>
                <option value="">Pick a job…</option>
                {targetOptions()}
              </select>
            </div>
            {kindOf(clockTarget) === "task" ? null : (
              <div>
                <label className={label} htmlFor="tm-clock-code">Category</label>
                <select id="tm-clock-code" className={field} value={clockCode} onChange={(e) => setClockCode(e.target.value)}>
                  <option value="">Pick a category…</option>
                  {codeOptions()}
                </select>
              </div>
            )}
            {clockCodes.error ? (
              <p className="text-base text-warn" role="alert">{clockCodes.error}</p>
            ) : clockNeeds || clockCodes.loading || clockCost ? (
              <div>
                <label className={label} htmlFor="tm-clock-cost">Cost code</label>
                <select id="tm-clock-cost" className={field} value={clockCost} onChange={(e) => {
                  const picked = e.target.value;
                  setClockCost((current) => keepCostCode({
                    jobChanged: false,
                    current,
                    remembered: "",
                    picked,
                    loadedIds: clockChoices.map((c) => String(c.id)),
                    loading: clockCodes.loading,
                  }));
                }}>
                  <option value="">Pick a cost code…</option>
                  {clockCost && !clockChoices.some((c) => String(c.id) === clockCost) ? (
                    <option value={clockCost}>{clockCodes.loading ? "Loading cost codes…" : "Selected cost code"}</option>
                  ) : null}
                  {clockChoices.map((c) => <option key={c.id} value={String(c.id)}>{c.isDefault ? TBD_CHOICE_LABEL : `${c.code} · ${c.description}`}</option>)}
                </select>
              </div>
            ) : null}
            <TimeRoutingPick
              fieldJobId={jobIdOf(clockTarget)}
              value={clockRouting}
              onChange={(value) => {
                setClockRouting(value);
                setClockRoutingTouched(true);
              }}
            />
            <div>
              <label className={label} htmlFor="tm-clock-note">Note (optional)</label>
              <input id="tm-clock-note" className={field} value={clockNote} maxLength={200} onChange={(e) => setClockNote(e.target.value)} />
            </div>
            <button type="button" className={cn(bigBtn, "bg-primary text-primary-fg")} disabled={save.isPending || loading} onClick={clockIn}>
              Clock in now
            </button>
          </div>
        )}
      </section>

      {/* Week and day picker */}
      <section aria-labelledby="tm-week">
        <div className="flex items-center gap-2">
          <button type="button" className={btn} aria-label="Previous week" onClick={() => { const w = addDays(week, -7); setWeek(w); setDate(w); }}>
            ‹
          </button>
          <div className="min-w-0 flex-1 text-center">
            <h2 id="tm-week" className="text-lg font-semibold">Week of {weekLabel}</h2>
            <p className="font-mono text-sm text-muted">ST {hm(weekSt)} of {cap} · OT {hm(weekOt)}</p>
          </div>
          <button type="button" className={btn} aria-label="Next week" onClick={() => { const w = addDays(week, 7); setWeek(w); setDate(w); }}>
            ›
          </button>
        </div>
        {week !== todayWeek ? (
          <button type="button" className={cn(btn, "mt-2 w-full")} onClick={() => { setWeek(todayWeek); setDate(today); }}>
            Back to this week
          </button>
        ) : null}
        <div className="mt-3 grid grid-cols-7 gap-1" role="tablist" aria-label="Day" data-help="time-days">
          {DAY_SHORT.map((d, i) => {
            const iso = addDays(week, i);
            const on = iso === date;
            const total = dayTotals[i].st + dayTotals[i].ot;
            return (
              <button
                key={d}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => setDate(iso)}
                className={cn(
                  "flex min-h-16 flex-col items-center justify-center rounded-md border px-0.5 py-1",
                  on ? "border-fg bg-raised text-fg" : "border-border text-muted",
                  iso === today && !on && "border-border-strong",
                )}
              >
                <span className="text-xs font-medium">{d}</span>
                <span className="text-base font-semibold text-fg">{Number(iso.slice(8))}</span>
                <span className="font-mono text-xs">{total ? hm(total) : "–"}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* The chosen day's entries */}
      <section aria-labelledby="tm-day">
        <div className="mb-2 flex items-baseline justify-between gap-2">
          <h2 id="tm-day" className="text-lg font-semibold">{dayLabel(date)}</h2>
          <span className="font-mono text-sm text-muted">
            {hm(dayRows.reduce((n, r) => n + spanHours(r), 0))}
          </span>
        </div>
        {loading ? (
          <ListSkeleton rows={3} label="Loading" />
        ) : dayRows.length === 0 ? (
          <p className="rounded-md border border-dashed border-border px-3 py-4 text-base text-muted">No time on this day yet.</p>
        ) : (
          <ul className="space-y-2" data-help="time-entries">
            {dayRows.map(entry)}
          </ul>
        )}
        {editable && !form.id ? (
          <button
            type="button"
            className={cn(btn, "mt-3 w-full")}
            data-help="time-add"
            onClick={() => {
              setForm((f) => ({ ...blank(date, f), id: undefined }));
              window.setTimeout(() => formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 0);
            }}
          >
            Add time to {date === today ? "today" : dayLabel(date)}
          </button>
        ) : null}
      </section>

      {/* Add or edit */}
      {editable || form.id ? (
        <form ref={formRef} onSubmit={submitForm} className="flex scroll-mt-4 flex-col rounded-lg border border-border bg-surface md:max-h-[calc(100dvh-8rem)] md:overflow-hidden" aria-labelledby="tm-form">
          <div className="space-y-3 p-4 md:min-h-0 md:flex-1 md:overflow-y-auto">
          <h2 id="tm-form" className="text-lg font-semibold">{form.id ? "Edit entry" : "Add time"}</h2>
          <div>
            <label className={label} htmlFor="tm-date">Date</label>
            <input id="tm-date" type="date" className={field} value={form.date} required onChange={(e) => setForm({ ...form, date: e.target.value })} />
          </div>
          <div>
            <label className={label} htmlFor="tm-job" data-help="time-form-job">Job or task</label>
            <select id="tm-job" className={field} value={form.targetKey} onChange={(e) => {
              const key = e.target.value;
              if (key !== form.targetKey) {
                setFormRouting("");
                setFormRoutingTouched(Boolean(form.id));
              }
              setForm((f) => {
                const next = jobPick(key, f.targetKey, f.codeId);
                return next ? { ...f, targetKey: key, codeId: next.codeId, costCodeId: next.costCodeId } : f;
              });
            }}>
              <option value="">Pick a job…</option>
              {targetOptions()}
            </select>
          </div>
          {formKind === "task" ? null : (
            <div>
              <label className={label} htmlFor="tm-code">Category</label>
              <select id="tm-code" className={field} value={form.codeId} onChange={(e) => setForm({ ...form, codeId: e.target.value })}>
                <option value="">Pick a category…</option>
                {codeOptions()}
              </select>
            </div>
          )}
          {formCodes.error ? (
            <p className="text-base text-warn" role="alert">{formCodes.error}</p>
          ) : formNeeds || formCodes.loading || form.costCodeId || formCostList.some((c) => String(c.id) === form.costCodeId) ? (
            <div>
              <label className={label} htmlFor="tm-cost">Cost code</label>
              <select id="tm-cost" className={field} value={form.costCodeId} onChange={(e) => {
                const picked = e.target.value;
                setForm((f) => ({
                  ...f,
                  costCodeId: keepCostCode({
                    jobChanged: false,
                    current: f.costCodeId,
                    remembered: "",
                    picked,
                    loadedIds: formCostList.map((c) => String(c.id)),
                    loading: formCodes.loading || (f.costCodeId !== "" && !formCostList.some((c) => String(c.id) === f.costCodeId)),
                  }),
                }));
              }}>
                <option value="">{form.id ? "Keep as is" : formNeeds ? "Pick a cost code…" : "No cost code"}</option>
                {form.costCodeId && !formCostList.some((c) => String(c.id) === form.costCodeId) ? (
                  <option value={form.costCodeId}>{formCodes.loading ? "Loading cost codes…" : "Selected cost code"}</option>
                ) : null}
                {formCostList.map((c) => <option key={c.id} value={String(c.id)}>{c.isDefault ? TBD_CHOICE_LABEL : `${c.code} · ${c.description}`}{c.active ? "" : " (archived)"}</option>)}
              </select>
            </div>
          ) : null}
          <TimeRoutingPick
            fieldJobId={jobIdOf(form.targetKey)}
            value={formRouting}
            onChange={(value) => {
              setFormRouting(value);
              setFormRoutingTouched(true);
            }}
          />
          <div className="grid grid-cols-2 gap-1 rounded-md border border-border p-1" role="radiogroup" aria-label="Enter as" data-help="time-form-mode">
            {(["span", "hours"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={form.mode === m}
                className={cn("h-11 rounded-sm text-base font-medium", form.mode === m ? "bg-raised text-fg" : "text-muted")}
                onClick={() => setForm({ ...form, mode: m })}
              >
                {m === "span" ? "Start & end" : "Hours"}
              </button>
            ))}
          </div>
          {form.mode === "span" ? (
            <div className="grid grid-cols-2 gap-3">
              <div className="min-w-0">
                <label className={label} htmlFor="tm-start">Start</label>
                <input id="tm-start" type="time" className={field} value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} />
              </div>
              <div className="min-w-0">
                <label className={label} htmlFor="tm-end">End</label>
                <input id="tm-end" data-help="time-form-end" type="time" className={field} value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} />
              </div>
            </div>
          ) : (
            <div>
              <label className={label} htmlFor="tm-hours">Hours</label>
              <input
                id="tm-hours"
                data-help="time-form-hours"
                type="number"
                inputMode="decimal"
                min="0.25"
                max="16"
                step="0.25"
                placeholder="e.g. 8 or 7.5"
                className={field}
                value={form.hours}
                onChange={(e) => setForm({ ...form, hours: e.target.value })}
              />
            </div>
          )}
          <div className="grid grid-cols-2 gap-1 rounded-md border border-border p-1" role="radiogroup" aria-label="Pay" data-help="time-form-pay">
            {(["straight", "ot"] as const).map((p) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={form.pay === p}
                className={cn("h-11 rounded-sm text-base font-medium", form.pay === p ? "bg-raised text-fg" : "text-muted")}
                onClick={() => setForm({ ...form, pay: p })}
              >
                {p === "ot" ? "Overtime" : "Straight time"}
              </button>
            ))}
          </div>
          <div>
            <label className={label} htmlFor="tm-note">Note</label>
            <textarea
              id="tm-note"
              rows={2}
              maxLength={200}
              className={cn(field, "h-auto min-h-20 py-2")}
              value={form.note}
              onChange={(e) => setForm({ ...form, note: e.target.value })}
            />
          </div>
          </div>
          <StickySaveBar
            edge="bottom"
            className="px-4"
            help="time-form-save"
            dirty={JSON.stringify(form) !== JSON.stringify(baseline)}
            pending={save.isPending}
            saveLabel={form.id ? "Save changes" : "Save time"}
            discardLabel={form.id ? "Cancel" : "Discard"}
            error={error}
            onSave={() => formRef.current?.requestSubmit()}
            onDiscard={() => {
              setError(null);
              if (form.id) {
                const cleared = blank(date, form);
                setForm(cleared);
                setBaseline(cleared);
              } else {
                setForm(baseline);
              }
            }}
          />
        </form>
      ) : null}

      {/* The whole week */}
      <section aria-labelledby="tm-weeklist">
        <h2 id="tm-weeklist" className="mb-2 text-lg font-semibold">This week</h2>
        {segments.length === 0 ? (
          <p className="text-base text-muted">No time this week.</p>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border">
            {DAY_SHORT.map((d, i) => {
              const iso = addDays(week, i);
              const rows = segments.filter((s) => s.workDate === iso);
              if (!rows.length) return null;
              return (
                <li key={d}>
                  <button type="button" className="flex min-h-12 w-full items-center gap-3 px-3 py-2 text-left" onClick={() => setDate(iso)}>
                    <span className="w-24 shrink-0 text-base font-medium">{d} {Number(iso.slice(8))}</span>
                    <span className="min-w-0 flex-1 truncate text-sm text-muted">{rows.map(rowTitle).join(", ")}</span>
                    <span className="shrink-0 font-mono text-base">{hm(dayTotals[i].st + dayTotals[i].ot)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {desk?.weekStatus === "rejected" ? (
          <p className="mt-3 flex flex-wrap items-center gap-2 text-base text-muted">
            <ApprovalChip status="rejected" reason={desk.rejectReason} />
            Sent back: {desk.rejectReason || "see your supervisor"}. Fix the week and submit again.
          </p>
        ) : null}
        {readOnly ? null : weekSubmitted ? (
          <p className="mt-3 flex flex-wrap items-center gap-2 text-base text-muted">
            {desk?.weekStatus ? <ApprovalChip status={desk.weekStatus} /> : null}
            {desk?.weekStatus === "approved" ? "Approved. This week is read only." : "Submitted. This week is read only."}
          </p>
        ) : reviewOpen ? (
          <TimeWeekReview
            weekLabel={weekLabel}
            days={DAY_SHORT.map((label, i) => ({ label: `${label} ${reviewDates[i].slice(8)}`, pay: reviewPays[i] }))}
            cap={cap}
            dayLen={dayLen ?? 8}
            now={deviceNow}
            ended={weekEnded}
            blocked={deviceNow && !weekEnded ? WEEK_STILL_OPEN : null}
            pending={submitWeek.isPending}
            hold={segments.some((x) => x.costCodeIsDefault)}
            onConfirm={() => submitWeek.mutate()}
            onBack={() => setReviewOpen(false)}
            extra={
              <RecodeList
                big
                rows={segments.filter((x) => x.costCodeIsDefault)}
                clock={clock}
                label={(row) => rowTitle(row as TimeSegment)}
                onRecode={(id, costCodeId) => recodeTimeSegment({ data: { id, costCodeId } }).then(refresh)}
              />
            }
          />
        ) : (
          <button type="button" data-help="time-submit" className={cn(btn, "mt-3 w-full")} disabled={!segments.length} onClick={() => setReviewOpen(true)}>
            Submit week…
          </button>
        )}
      </section>
    </div>
  );
}
