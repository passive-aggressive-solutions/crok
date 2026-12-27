import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useClientNow } from "@/components/use-client-now";
import { TimeWeekReview } from "@/components/time-week-review";
import { localCalendarDay } from "@/lib/clock-time";
import { ApprovalChip } from "@/components/approval-chip";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { planFill, planToggleSlot, applyOps, type SegOp, type SlotEntry } from "@/lib/time-slots";
import { CATEGORY_HINT, START_HINT, jobDrop, moveTimeEnd, startReady, tileDropEnabled } from "@/lib/time-flow";
import { timeCodeChoices } from "@/lib/cost-codes-core";
import { CostCodePicker, RecodeList, TbdMark, useJobCostCodes } from "@/components/cost-code-picker";
import { lastForJob, rememberForJob } from "@/lib/time-memory";
import { routingSaveFields } from "@/lib/manufacturing/routing-core";
import { TimeRoutingPick } from "@/components/time-routing-pick";
import { AppShell } from "@/components/app-shell";
import { ListSkeleton } from "@/components/skeleton";
import { useAssistantPage } from "@/components/assistant-panel";
import { Button } from "@/components/ui/button";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { TimeRules } from "@/components/time-rules";
import { TimeMobile } from "@/components/time-mobile";
import { TimeSheetBoard, useTimeSheetLayout } from "@/components/time-sheet-board";
import { useRouterState } from "@tanstack/react-router";
import { Input, Label, Select } from "@/components/ui/input";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { filterTimeJobs, readTimeJobView, TIME_JOB_VIEW, timeJobUsedKey, timeJobViewKey, type TimeJobView } from "@/lib/time-job-list";
import { cn } from "@/lib/cn";
import "@/components/time-sheet.css";
import { listFieldJobs, listMyJobs, setMyJob } from "@/lib/field-jobs";
import { weekStartOf } from "@/lib/time-shop";
import { reviewWeekDays, statedDayHours, WEEK_STILL_OPEN, weekHasEnded, weekPayTotals } from "@/lib/time-week";
import {
  addDays,
  formatMin,
  getTimeDesk,
  getTimePrefs,
  submitTimeWeek,
  todayIso,
  deleteTimeSegment,
  saveTimeSegment,
  recodeTimeSegment,
} from "@/lib/time";

const MON_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const SUN_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Start-time quarters fill the card: four 1fr columns, rows share leftover height.
 *  Labels scale with the grid and stay at least 12px, so "10:45 AM" does not clip. */
const TIME_SLOT =
  "flex h-full min-h-0 min-w-0 w-full items-center justify-center whitespace-nowrap leading-none [font-size:clamp(0.75rem,min(4.2cqw,7cqh),0.95rem)]";
/** Two clicks on one slot inside this window are a double-click, so a lone click waits this long. */
const DOUBLE_CLICK_MS = 230;
const LONG_PRESS_MS = 500;
const PENDING_HINT = "Now click the last quarter of the span. Esc or the start again cancels. Double-click a quarter to add or remove just that one.";
const rowKey = (r: { targetKey: string | null; codeId: number; costCodeId: number | null; pay: string; workOrderId: number | null; routingStepId: number | null }) =>
  [r.targetKey, r.codeId, r.costCodeId ?? "", r.pay, r.workOrderId ?? "", r.routingStepId ?? ""].join("|");
const TIME_SLOT_GRID =
  "mt-2 grid min-h-0 flex-1 grid-cols-4 gap-1 [container-type:size] max-lg:gap-1.5 [@media(pointer:coarse)]:gap-1.5";

export function TimeSheet() {
  useAssistantPage({});
  const deviceNow = useClientNow(30_000);
  const settings = useRouterState({ select: (st) => st.location.searchStr.includes("settings=1") });
  if (settings) return <AppShell><TimeRules /></AppShell>;
  const qc = useQueryClient();
  const [week, setWeek] = useState(() => weekStartOf(todayIso(), "Monday"));
  const [allHours, setAllHours] = useState(false);
  const prefs = useQuery({ queryKey: ["time-prefs"], queryFn: () => getTimePrefs() });
  const weekAnchor = prefs.data?.weekStart === "Sunday" ? "Sunday" : "Monday";
  const DAYS = weekAnchor === "Sunday" ? SUN_DAYS : MON_DAYS;
  const clockStyle = prefs.data?.clockStyle === "military" ? "military" : "ampm";
  const weekCap = Number(prefs.data?.weekHours);
  const cap = Number.isFinite(weekCap) && weekCap > 0 ? weekCap : 40;
  const dayLen = statedDayHours({ weekStart: week, dayHours: Number(prefs.data?.dayHours) });
  const savedHours = prefs.data?.dropHours?.length ? prefs.data.dropHours : Array.from({ length: 12 }, (_, i) => i + 6);
  const dropHours = allHours ? Array.from({ length: 24 }, (_, i) => i) : savedHours;
  const clock = (n: number | null) => {
    if (n == null) return "—";
    const h = Math.floor(n / 60);
    const m = n % 60;
    if (clockStyle === "military") return String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0");
    return (h % 12 || 12) + ":" + String(m).padStart(2, "0") + " " + (h >= 12 ? "PM" : "AM");
  };
  const [day, setDay] = useState(() => {
    const today = todayIso();
    const start = weekStartOf(today, "Monday");
    return Math.max(0, Math.round((Date.parse(today) - Date.parse(start)) / 86400000));
  });
  const alignedWeek = useRef(false);
  useEffect(() => {
    if (!prefs.data || alignedWeek.current) return;
    alignedWeek.current = true;
    const anchor = prefs.data.weekStart === "Sunday" ? "Sunday" : "Monday";
    const start = weekStartOf(todayIso(), anchor);
    setWeek(start);
    const today = todayIso();
    setDay(Math.max(0, Math.round((Date.parse(today) - Date.parse(start)) / 86400000)));
  }, [prefs.data]);
  const { user } = useCurrentUserState();
  const panels = useTimeSheetLayout(user?.id ?? "");
  const viewKey = timeJobViewKey(user?.id ?? "");
  const usedKey = timeJobUsedKey(user?.id ?? "");
  const [jobView, setJobView] = useState<TimeJobView>(TIME_JOB_VIEW);
  const [usedAt, setUsedAt] = useState<Record<string, number>>({});
  useEffect(() => {
    setJobView(readTimeJobView(localStorage.getItem(viewKey)));
    try {
      const raw = JSON.parse(localStorage.getItem(usedKey) || "{}") as Record<string, number>;
      setUsedAt(raw && typeof raw === "object" ? raw : {});
    } catch {
      setUsedAt({});
    }
  }, [viewKey, usedKey]);
  function rememberJobView(next: TimeJobView) {
    setJobView(next);
    try {
      localStorage.setItem(viewKey, JSON.stringify(next));
    } catch {
      /* this visit still filters */
    }
  }
  const [which, setWhich] = useState<"favorites" | "all">("favorites");
  const [jobKey, setJobKey] = useState("");
  const [jobNo, setJobNo] = useState("");
  const [jobName, setJobName] = useState("");
  const [inMin, setInMin] = useState<number | null>(null);
  const [outMin, setOutMin] = useState<number | null>(null);
  const [codeId, setCodeId] = useState("");
  const [codeOpen, setCodeOpen] = useState(false);
  const [codeTyped, setCodeTyped] = useState("");
  const [costCodeId, setCostCodeId] = useState<number | null>(null);
  const [routingValue, setRoutingValue] = useState("");
  const [routingTouched, setRoutingTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const ignoreClick = useRef(false);

  const year = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric" }).format(new Date()));
  const favQ = useQuery({ queryKey: ["time-fav"], queryFn: () => listMyJobs() });
  const jobQ = useQuery({ queryKey: ["time-jobs", year], queryFn: () => listFieldJobs({ data: { year } }) });
  const deskQ = useQuery({ queryKey: ["time", week], queryFn: () => getTimeDesk({ data: { week } }) });
  const desk = deskQ.data;
  const date = addDays(week, day);
  const dayRows = (desk?.segments ?? []).filter((s) => s.workDate === date);
  const favorites = (favQ.data ?? []).map((row) => `field:${row.id}`);
  const jobs = (jobQ.data ?? []).map((row) => ({ key: `field:${row.id}`, id: row.id, number: row.number, name: row.name, client: row.client, status: row.status }));
  const lastUsed = { ...usedAt };
  for (const row of desk?.segments ?? []) {
    if (row.fieldJobId == null) continue;
    const key = `field:${row.fieldJobId}`;
    const at = Date.parse(row.workDate);
    if (Number.isFinite(at) && at > (lastUsed[key] ?? 0)) lastUsed[key] = at;
  }
  const pool = which === "favorites" ? jobs.filter((job) => favorites.includes(job.key)) : jobs;
  const shown = filterTimeJobs(pool, jobView, lastUsed);
  const statuses = [...new Set(jobs.map((job) => job.status).filter(Boolean))].sort();
  const customers = [...new Set(jobs.map((job) => job.client).filter(Boolean))].sort();
  const codes = (desk?.codes ?? []).filter((c) => c.active || String(c.id) === codeId);
  const selected = codes.find((c) => String(c.id) === codeId);
  const needle = codeTyped.trim().toLowerCase();
  const matches = codes.filter((c) => !needle || `${c.code} ${c.name}`.toLowerCase().includes(needle));

  const fieldJobId = jobKey.startsWith("field:") ? Number(jobKey.slice(6)) : null;
  const jobCodes = useJobCostCodes(fieldJobId);
  const needsCostCode = jobCodes.available && jobCodes.active.length > 0;
  // Real codes only; TBD shows up only when the job has no real codes, as an explicit, flagged pick.
  const costChoices = timeCodeChoices(jobCodes.active);
  const pickedCost = costChoices.find((c) => c.id === costCodeId);
  const ready = startReady({ job: Boolean(jobKey), category: Boolean(codeId), costCode: Boolean(pickedCost), needsCostCode, loading: jobCodes.loading || Boolean(jobCodes.error) });
  // Prefill the last category and cost code used on this job.
  useEffect(() => {
    if (!jobKey) return;
    const last = lastForJob(jobKey);
    // Fill only empty picks, so a refetch never overrides what the user just chose.
    if (last.codeId && (desk?.codes ?? []).some((c) => c.id === last.codeId && c.active)) setCodeId((cur) => cur || String(last.codeId));
    if (last.costCodeId && costChoices.some((c) => c.id === last.costCodeId)) setCostCodeId((cur) => cur ?? last.costCodeId ?? null);
  }, [jobKey, jobCodes.active.length, desk?.codes]);

  function saveBlock(category: number, spanEnd: number, start: number | null = inMin) {
    if (start == null || !jobKey) return;
    if (needsCostCode && !pickedCost) {
      setCodeId(String(category));
      setError("Pick a cost code for this job.");
      return;
    }
    setCodeId(String(category));
    setError(null);
    rememberForJob(jobKey, { codeId: category, costCodeId: pickedCost ? pickedCost.id : null });
    save.mutate({ data: { userId: desk?.viewerUserId, workDate: date, inMin: start, outMin: spanEnd, hours: 0, pay: "straight", charge: "job", targetKey: jobKey, codeId: category, costCodeId: pickedCost ? pickedCost.id : null, allowTbd: Boolean(pickedCost?.isDefault), note: "", ...routingSaveFields(routingValue, routingTouched) } });
  }

  function selectJob(key: string, number: string, name: string) {
    if (weekSubmitted) return;
    setUsedAt((current) => {
      const next = { ...current, [key]: Date.now() };
      try {
        localStorage.setItem(usedKey, JSON.stringify(next));
      } catch {
        /* recent sort still updates this visit */
      }
      return next;
    });
    if (key !== jobKey) {
      setJobKey(key);
      setJobNo(number);
      setJobName(name);
      setCodeId("");
      setCostCodeId(null);
      setRoutingValue("");
      setRoutingTouched(false);
    }
    setInMin(null);
    setOutMin(null);
    setError(null);
  }

  const routingFields = routingSaveFields(routingValue, routingTouched);
  const currentKey = rowKey({ targetKey: jobKey, codeId: Number(codeId) || 0, costCodeId: pickedCost ? pickedCost.id : null, pay: "straight", workOrderId: routingFields.workOrderId ?? null, routingStepId: routingFields.routingStepId ?? null });
  const editQueue = useRef<Promise<void>>(Promise.resolve());
  const clickTimer = useRef<number | null>(null);
  const pressTimer = useRef<number | null>(null);
  const pressed = useRef(false);
  const [hoverMin, setHoverMin] = useState<number | null>(null);
  const pending = inMin != null && outMin == null;

  /** Run a plan against the freshest day data, show it at once, save it in order, then refetch. */
  function editDay(plan: (entries: SlotEntry[]) => SegOp[]) {
    const at = { week, date, jobKey, jobNo, jobName, codeId, pickedCost, selected, key: currentKey, routing: routingFields, userId: desk?.viewerUserId };
    editQueue.current = editQueue.current.then(async () => {
      const deskKey = ["time", at.week];
      const data = qc.getQueryData<typeof desk>(deskKey);
      const rows = (data?.segments ?? []).filter((r) => r.workDate === at.date);
      const entries: SlotEntry[] = rows.filter((r) => r.inMin != null && r.outMin != null).map((r) => ({ id: r.id, inMin: r.inMin as number, outMin: r.outMin as number, key: rowKey(r) }));
      const ops = plan(entries);
      if (!ops.length) return;
      const fromPicks = (inMin: number, outMin: number, id: number) => ({
        id, userId: at.userId ?? "", workDate: at.date, inMin, outMin, hours: (outMin - inMin) / 60, pay: "straight" as const, charge: "job" as const,
        projectId: null, fieldJobId: at.jobKey.startsWith("field:") ? Number(at.jobKey.slice(6)) : null, taskId: null, targetKey: at.jobKey,
        projectLabel: `${at.jobNo} · ${at.jobName}`, codeId: Number(at.codeId), code: at.selected?.code ?? 0, codeName: at.selected?.name ?? "",
        costCodeId: at.pickedCost ? at.pickedCost.id : null, costCode: at.pickedCost?.code ?? "", costCodeIsDefault: Boolean(at.pickedCost?.isDefault),
        note: "", workOrderId: null, routingStepId: null, routingLabel: "",
      });
      let temp = -1;
      const after = applyOps(entries, ops, at.key, () => temp--);
      if (data) {
        const others = data.segments.filter((r) => r.workDate !== at.date || r.inMin == null || r.outMin == null);
        const mine = after.map((e) => {
          const old = rows.find((r) => r.id === e.id);
          if (old) return { ...old, inMin: e.inMin, outMin: e.outMin, hours: (e.outMin - e.inMin) / 60 };
          const src = ops.find((o) => o.kind === "create" && o.inMin === e.inMin);
          const from = src && src.kind === "create" && src.from != null ? rows.find((r) => r.id === src.from) : undefined;
          return from ? { ...from, id: e.id, inMin: e.inMin, outMin: e.outMin, hours: (e.outMin - e.inMin) / 60 } : fromPicks(e.inMin, e.outMin, e.id);
        });
        qc.setQueryData(deskKey, { ...data, segments: [...others, ...mine] });
      }
      try {
        for (const op of ops) {
          if (op.kind === "delete") { await deleteTimeSegment({ data: { id: op.id } }); continue; }
          const src = op.kind === "update" ? rows.find((r) => r.id === op.id) : op.from != null ? rows.find((r) => r.id === op.from) : undefined;
          const base = src
            ? { userId: src.userId, pay: src.pay, charge: src.charge, targetKey: src.targetKey ?? "", codeId: src.codeId || undefined, costCodeId: src.costCodeId, allowTbd: src.costCodeIsDefault, note: src.note, workOrderId: src.workOrderId, routingStepId: src.routingStepId }
            : { userId: at.userId, pay: "straight" as const, charge: "job" as const, targetKey: at.jobKey, codeId: Number(at.codeId), costCodeId: at.pickedCost ? at.pickedCost.id : null, allowTbd: Boolean(at.pickedCost?.isDefault), note: "", ...at.routing };
          if (!base.targetKey) throw new Error("That entry has no job to copy. Remove it with Remove.");
          await saveTimeSegment({ data: { ...base, ...(op.kind === "update" ? { id: op.id } : {}), workDate: at.date, inMin: op.inMin, outMin: op.outMin, hours: 0 } });
        }
        if (at.jobKey && at.codeId) rememberForJob(at.jobKey, { codeId: Number(at.codeId), costCodeId: at.pickedCost ? at.pickedCost.id : null });
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not save time");
      } finally {
        await qc.invalidateQueries({ queryKey: ["time"] });
      }
    });
  }

  function cancelPending() { setInMin(null); setOutMin(null); setHoverMin(null); setError(null); }

  /** One click: the first marks the start, the next fills start through this quarter, end included. */
  function clickSlot(minute: number) {
    if (weekSubmitted) return;
    if (pending) {
      if (minute === inMin) { cancelPending(); return; }
      const lo = Math.min(inMin as number, minute);
      const hi = Math.max(inMin as number, minute);
      const key = currentKey;
      cancelPending();
      editDay((entries) => planFill(entries, lo, hi, key));
      return;
    }
    if (used(minute)) return;
    if (!ready) { setError(START_HINT); return; }
    setInMin(minute);
    setOutMin(null);
    setError(PENDING_HINT);
  }

  /** Double-click or long-press: take just this quarter out when it is filled, put it in when it is empty. */
  function toggleSlotAt(minute: number) {
    if (weekSubmitted) return;
    if (!used(minute) && !ready) { setError(START_HINT); return; }
    const key = currentKey;
    editDay((entries) => planToggleSlot(entries, minute, key));
  }

  /** A lone click waits a beat so the first click of a double-click never starts a range. */
  function tapSlot(minute: number) {
    if (clickTimer.current != null) window.clearTimeout(clickTimer.current);
    clickTimer.current = window.setTimeout(() => { clickTimer.current = null; clickSlot(minute); }, DOUBLE_CLICK_MS);
  }
  function doubleTapSlot(minute: number) {
    if (clickTimer.current != null) { window.clearTimeout(clickTimer.current); clickTimer.current = null; }
    toggleSlotAt(minute);
  }
  function pressStart(e: { pointerType: string }, minute: number) {
    if (e.pointerType !== "touch") return;
    pressed.current = false;
    pressTimer.current = window.setTimeout(() => { pressTimer.current = null; pressed.current = true; toggleSlotAt(minute); }, LONG_PRESS_MS);
  }
  function pressEnd() { if (pressTimer.current != null) { window.clearTimeout(pressTimer.current); pressTimer.current = null; } }
  useEffect(() => {
    if (!pending) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") cancelPending(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pending]);
  useEffect(() => () => { if (clickTimer.current != null) window.clearTimeout(clickTimer.current); if (pressTimer.current != null) window.clearTimeout(pressTimer.current); }, []);
  const blockReady = inMin != null && outMin != null && Boolean(jobKey);
  const rememberedCat = (desk?.codes ?? []).find((c) => String(c.id) === codeId && c.active);

  const refresh = () => void qc.invalidateQueries({ queryKey: ["time"] });
  const save = useMutation({
    mutationFn: saveTimeSegment,
    onSuccess: () => {
      // Keep the job, category and cost code so the next span is one click away.
      setError(null);
      setInMin(null);
      setOutMin(null);
      refresh();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save time"),
  });
  const remove = useMutation({
    mutationFn: deleteTimeSegment,
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not remove time"),
  });
  const submitWeek = useMutation({
    mutationFn: () => {
      if (!deviceNow) throw new Error(WEEK_STILL_OPEN);
      return submitTimeWeek({ data: { week, deviceDay: localCalendarDay(deviceNow) } });
    },
    onSuccess: refresh,
    onError: (err) => setError(err instanceof Error ? err.message : "Could not submit the week"),
  });

  function used(minute: number) {
    return dayRows.some((row) => row.inMin != null && row.outMin != null && minute < row.outMin && row.inMin < minute + 15);
  }

  function spanOverlaps(start: number, end: number) {
    return dayRows.some((row) => row.inMin != null && row.outMin != null && start < row.outMin && row.inMin < end);
  }

  function applyStop(action: { inMin: number; outMin: number; save: boolean }) {
    setInMin(action.inMin);
    setOutMin(action.outMin);
    if (!action.save || !rememberedCat) {
      setError(CATEGORY_HINT);
      return;
    }
    saveBlock(rememberedCat.id, action.outMin, action.inMin);
  }

  function moveEnd(which: string, minute: number) {
    const start = inMin;
    const action = moveTimeEnd({
      weekSubmitted,
      taken: used(minute),
      overlaps: start != null && outMin == null && minute !== start ? spanOverlaps(Math.min(start, minute), Math.max(start, minute)) : false,
      which,
      inMin,
      outMin,
      minute,
      hasCategory: Boolean(rememberedCat),
    });
    if (action.kind === "error") { setError(action.message); return; }
    if (action.kind === "adjust") { setInMin(action.inMin); setOutMin(action.outMin); return; }
    if (action.kind === "set-stop") applyStop(action);
  }

  function onDrop(key: string, minute: number, number: string, name: string) {
    const start = inMin;
    const action = jobDrop({
      weekSubmitted,
      taken: used(minute),
      overlaps: start != null && minute > start ? spanOverlaps(start, minute) : false,
      ready,
      jobKey,
      dropKey: key,
      inMin,
      outMin,
      minute,
      hasCategory: Boolean(rememberedCat),
    });
    if (action.kind === "need-setup") {
      selectJob(key, number, name);
      setError(START_HINT);
      return;
    }
    if (action.kind === "error") { setError(action.message); return; }
    if (action.kind === "set-start") {
      setInMin(action.minute);
      setOutMin(null);
      setError(null);
      return;
    }
    if (action.kind === "set-stop") applyStop(action);
  }

  const weekLabel = new Date(`${week}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const weekSubmitted = Boolean(desk?.submittedAt);
  const tbdRows = (desk?.segments ?? []).filter((s) => s.costCodeIsDefault);
  const spanHours = (row: { hours: number; inMin: number | null; outMin: number | null }) => row.hours || (row.inMin != null && row.outMin != null ? (row.outMin - row.inMin) / 60 : 0);
  const hoursFor = (index: number) => {
    const rows = (desk?.segments ?? []).filter((s) => s.workDate === addDays(week, index));
    const pending = index === day && inMin != null ? ((outMin != null ? outMin : inMin + 15) - inMin) / 60 : 0;
    const st = rows.filter((row) => row.pay !== "ot").reduce((sum, row) => sum + spanHours(row), 0) + pending;
    const ot = rows.filter((row) => row.pay === "ot").reduce((sum, row) => sum + spanHours(row), 0);
    return { st, ot };
  };
  const selectedPay = hoursFor(day);
  const weekendOt = prefs.data ? prefs.data.weekendOt : false;
  const pendingHours = inMin != null ? ((outMin != null ? outMin : inMin + 15) - inMin) / 60 : 0;
  const weekPay = weekPayTotals(
    [
      ...(desk?.segments ?? []).map((s) => ({ workDate: s.workDate, hours: spanHours(s), pay: s.pay })),
      ...(pendingHours > 0 ? [{ workDate: addDays(week, day), hours: pendingHours, pay: "straight" as const }] : []),
    ],
    { weekStart: week, weekHours: cap, dayHours: dayLen ?? undefined, weekendOt },
  );
  const weekSt = weekPay.straight;
  const weekOt = weekPay.ot;
  const reviewDates = DAYS.map((_, i) => addDays(week, i));
  const reviewPays = reviewWeekDays(
    (desk?.segments ?? []).map((s) => ({ workDate: s.workDate, hours: spanHours(s), pay: s.pay })),
    { weekStart: week, weekHours: cap, dayHours: dayLen ?? undefined, weekendOt },
    reviewDates,
  );
  const deviceDay = deviceNow ? localCalendarDay(deviceNow) : "";
  const weekEnded = deviceDay ? weekHasEnded(week, deviceDay) : false;
  const hm = (hours: number) => {
    const mins = Math.round(hours * 60);
    return `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, "0")}`;
  };

  return (
    <AppShell>
      {/* Phones and tablets: one-column, tap-only entry. Desktop keeps the drag sheet. */}
      <div className="lg:hidden">
        <TimeMobile />
      </div>
      <div className="time-week hidden lg:block">
      <div className="mb-4 flex items-end gap-3 border-b border-border pb-3">
        <div data-help="time-week">
          <p className="font-display text-xl font-semibold tracking-tight">Week of {weekLabel}</p>
          {desk?.weekStatus ? (
            <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <ApprovalChip status={desk.weekStatus} reason={desk.rejectReason} />
              {desk.weekStatus === "rejected"
                ? `Sent back: ${desk.rejectReason || "see your supervisor"}. Fix the week and submit again.`
                : desk.weekStatus === "approved"
                  ? "Approved. This week is read only."
                  : "Submitted. This week is read only until your supervisor decides."}
            </p>
          ) : null}
          <p className="mt-1 font-mono text-sm text-fg">ST {hm(weekSt)} of {cap} · OT {hm(weekOt)}</p>
        </div>
        <div className="ml-auto flex gap-1">
          <Button type="button" size="sm" data-help="time-submit" disabled={weekSubmitted || submitWeek.isPending} onClick={() => setReviewOpen(true)}>
            {weekSubmitted ? "Submitted" : "Submit week"}
          </Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => setWeek(addDays(week, -7))}>Prev</Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => { const start = weekStartOf(todayIso(), weekAnchor); setWeek(start); setDay(0); }}>This week</Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => setWeek(addDays(week, 7))}>Next</Button>
          <button type="button" data-testid="time-sheet-reset" className="self-center px-2 text-[11px] text-muted underline-offset-2 hover:text-fg hover:underline" onClick={panels.reset}>
            Reset layout
          </button>
        </div>
      </div>
      {reviewOpen ? (
        <TimeWeekReview
          weekLabel={weekLabel}
          days={DAYS.map((label, i) => ({ label: `${label.slice(0, 3)} ${reviewDates[i].slice(8)}`, pay: reviewPays[i] }))}
          cap={cap}
          dayLen={dayLen ?? 8}
          now={deviceNow}
          ended={weekEnded}
          blocked={deviceNow && !weekEnded ? WEEK_STILL_OPEN : null}
          pending={submitWeek.isPending}
          hold={tbdRows.length > 0}
          onConfirm={() => { setReviewOpen(false); submitWeek.mutate(); }}
          onBack={() => setReviewOpen(false)}
          extra={
            <RecodeList
              rows={tbdRows}
              clock={clock}
              label={(row) => { const t = (desk?.targets ?? []).find((x) => x.key === `field:${row.fieldJobId}`); return t ? `${t.number} ${t.name}` : "Job"; }}
              onRecode={(id, costCodeId) => recodeTimeSegment({ data: { id, costCodeId } }).then(refresh)}
            />
          }
        />
      ) : null}
      {deskQ.isPending ? (
        <ListSkeleton rows={3} label="Loading the week" />
      ) : (
      <div className="overflow-x-auto pb-1">
      <div className="grid min-w-[44rem] grid-cols-7 gap-2" data-help="time-days">
        {DAYS.map((label, i) => {
          const { st, ot } = hoursFor(i);
          const full = Math.round(st * 60) >= 8 * 60;
          return (
          <button key={label} type="button" onClick={() => setDay(i)} className={cn("rounded-sm border px-2 py-2 text-center", full ? "border-primary bg-raised text-fg" : day === i ? "border-fg bg-raised" : "border-border text-muted", day === i && "ring-1 ring-fg")}>
            <div className="text-[11px]">{label.slice(0, 3)}</div>
            <div className="font-mono text-xs">{addDays(week, i).slice(8)}</div>
            <div className="mt-1 space-y-0.5 font-mono text-[11px] leading-4">
              <div>ST {Math.floor(Math.round(st * 60) / 60)}:{String(Math.round(st * 60) % 60).padStart(2, "0")}</div>
              <div>OT {Math.floor(Math.round(ot * 60) / 60)}:{String(Math.round(ot * 60) % 60).padStart(2, "0")}</div>
            </div>
          </button>
          );
        })}
      </div>
      </div>
      )}
      <TimeSheetBoard
        layout={panels}
        dayStraight={selectedPay.st}
        dayOt={selectedPay.ot}
        dayCount={dayRows.length}
        startTitle={inMin != null && outMin == null ? "Drop the stop" : ready ? "Click the start quarter" : "Start time"}
        startAside={
          <button type="button" data-help="time-hours-toggle" className="text-[11px] text-muted hover:text-fg" onClick={() => setAllHours((on) => !on)}>
            {allHours ? "My hours" : "All hours"}
          </button>
        }
        jobs={
        <div className="h-full overflow-y-auto">
          {inMin != null && outMin == null ? <p className="px-1 pt-1 text-xs text-warn">Drop this job on the stop time, or drag the start tile.</p> : null}
          <div className="mt-1 flex gap-1">
            {(["favorites", "all"] as const).map((id) => (
              <button key={id} type="button" onClick={() => setWhich(id)} className={cn("rounded-full border px-2 py-0.5 text-[11px]", which === id ? "border-fg text-fg" : "border-border text-muted")}>
                {id === "favorites" ? "Favorites" : "All jobs"}
              </button>
            ))}
          </div>
          <Input className="mt-1 h-7 px-2 text-[11px]" aria-label="Search jobs" placeholder="Search" value={jobView.query} onChange={(e) => rememberJobView({ ...jobView, query: e.target.value })} />
          <div className="mt-1 grid grid-cols-2 gap-1">
            <Select className="h-7 px-1 text-[11px]" aria-label="Sort jobs" value={jobView.sort} onChange={(e) => rememberJobView({ ...jobView, sort: e.target.value === "name" || e.target.value === "recent" ? e.target.value : "number" })}>
              <option value="number">Job number</option>
              <option value="name">Name</option>
              <option value="recent">Recent</option>
            </Select>
            <Select className="h-7 px-1 text-[11px]" aria-label="Job status" value={jobView.status} onChange={(e) => rememberJobView({ ...jobView, status: e.target.value })}>
              <option value="">Status</option>
              {statuses.map((status) => <option key={status} value={status}>{status}</option>)}
            </Select>
            <Select className="col-span-2 h-7 px-1 text-[11px]" aria-label="Customer" value={jobView.customer} onChange={(e) => rememberJobView({ ...jobView, customer: e.target.value })}>
              <option value="">Customer</option>
              {customers.map((customer) => <option key={customer} value={customer}>{customer}</option>)}
            </Select>
          </div>
          {jobKey && (jobCodes.error || (needsCostCode && costChoices.length)) ? (
            <div className="mt-2 rounded-sm border border-border p-1" data-help="time-cost-codes">
              <p className="px-1 text-[11px] uppercase tracking-wide text-muted">Cost code · {jobNo}</p>
              {jobCodes.error ? (
                <p className="px-1 pt-1 text-xs text-warn" role="alert">{jobCodes.error}</p>
              ) : (
                <>
                  <CostCodePicker
                    className="mt-1"
                    codes={costChoices}
                    value={pickedCost ? pickedCost.id : null}
                    onChange={(id) => { setCostCodeId(id); setError(null); }}
                    onEnter={() => { if (blockReady && rememberedCat && outMin != null) saveBlock(rememberedCat.id, outMin); }}
                    autoFocus
                  />
                  {costChoices.some((c) => c.isDefault) ? <p className="px-1 pt-1 text-[11px] text-warn">No cost codes on this job yet. TBD is flagged and must be recoded before you submit the week.</p> : null}
                </>
              )}
            </div>
          ) : null}
          <TimeRoutingPick
            fieldJobId={fieldJobId}
            value={routingValue}
            onChange={(value) => {
              setRoutingValue(value);
              setRoutingTouched(true);
            }}
          />
          <ul className="mt-1">
            {shown.length === 0 ? <li className="px-1 py-2 text-xs text-muted">No jobs.</li> : shown.map((job) => (
              <li
                key={job.key}
                draggable={!weekSubmitted}
                onDragStart={(e) => {
                  ignoreClick.current = true;
                  e.stopPropagation();
                  e.dataTransfer.setData("text/plain", [job.key, job.number, job.name].join("\n"));
                  e.dataTransfer.effectAllowed = "copy";
                  const ghost = document.createElement("div");
                  ghost.textContent = job.number;
                  ghost.style.cssText = "position:fixed;top:-1000px;padding:4px 8px;background:#111;color:#fff;font:12px monospace;border-radius:4px";
                  document.body.appendChild(ghost);
                  e.dataTransfer.setDragImage(ghost, 12, 12);
                  window.setTimeout(() => ghost.remove(), 0);
                }}
                onDragEnd={() => { window.setTimeout(() => { ignoreClick.current = false; }, 300); }}
                onClick={() => { if (ignoreClick.current) return; selectJob(job.key, job.number, job.name); }}
                aria-selected={job.key === jobKey}
                className={"flex select-none items-center gap-1 border-t border-border px-1 py-1.5 " + (job.key === jobKey ? "bg-raised text-fg " : "") + (weekSubmitted ? "cursor-not-allowed opacity-50" : "cursor-pointer")}
              >
                <button type="button" draggable={false} className="cursor-pointer text-xs" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); void setMyJob({ data: { jobId: job.id, on: !favorites.includes(job.key) } }).then(() => void qc.invalidateQueries({ queryKey: ["time-fav"] })); }}>
                  {favorites.includes(job.key) ? "★" : "☆"}
                </button>
                <span className="min-w-0 flex-1 truncate text-xs">
                  <span className="font-mono text-muted">{job.number}</span> {job.name}
                </span>
              </li>
            ))}
          </ul>
        </div>
        }
        categories={
        <div className="flex h-full min-h-0 flex-col">
          {error ? <p className="px-1 pt-1 text-xs text-warn">{error}</p> : null}
          <StickySaveBar
            edge="inline"
            home="local"
            className="mt-2"
            dirty={inMin != null}
            valid={Boolean(blockReady && rememberedCat && outMin != null && !(needsCostCode && !pickedCost))}
            pending={save.isPending}
            warn={inMin != null}
            saveLabel={rememberedCat ? `Save as ${rememberedCat.name}` : "Save"}
            onSave={() => {
              if (blockReady && rememberedCat && outMin != null) saveBlock(rememberedCat.id, outMin);
            }}
          />
          <ul className="mt-2 min-h-0 flex-1 overflow-y-auto">
            {codes.map((c) => (
              <li key={c.id} role="option" aria-selected={String(c.id) === codeId} draggable onDragStart={(e) => { e.dataTransfer.setData("text/plain", "cat\n" + c.id); e.dataTransfer.effectAllowed = "copy"; }} onClick={() => { setCodeId(String(c.id)); setError(null); }} className={cn("cursor-pointer whitespace-nowrap border-t border-border px-1 py-1.5 text-xs", String(c.id) === codeId ? "bg-raised font-medium text-fg" : "text-muted hover:text-fg")}>
                <span className="font-mono text-muted">{c.code}</span> {c.name}
              </li>
            ))}
          </ul>
        </div>
        }
        start={
        <div className="flex h-full min-h-0 flex-col">
          {!ready && inMin == null ? <p className="px-1 pt-1 text-xs text-warn">{START_HINT}</p> : null}
          <div
            className={TIME_SLOT_GRID}
            style={{ gridTemplateRows: `repeat(${dropHours.length}, minmax(0, 1fr))` }}
          >
            {dropHours.flatMap((hour) =>
              [0, 15, 30, 45].map((q) => {
                const minute = hour * 60 + q;
                const taken = used(minute);
                const picked = inMin != null && outMin != null && minute >= inMin && minute < outMin;
                const end = minute === inMin || minute === outMin;
                const onBlock = inMin != null && outMin != null && minute >= inMin && minute <= outMin;
                const dropOn = tileDropEnabled({ taken, weekSubmitted, ready, inMin });
                const isStart = pending && minute === inMin;
                const lo = pending && hoverMin != null ? Math.min(inMin as number, hoverMin) : null;
                const inPreview = lo != null && !isStart && minute >= lo && minute <= Math.max(inMin as number, hoverMin as number);
                const look = taken || picked ? " border-border bg-raised text-muted line-through" : " border-border text-muted hover:border-fg" + (dropOn || pending ? "" : " cursor-not-allowed time-slot-off");
                const pendingLook = isStart ? " border-primary bg-primary/25 font-semibold text-fg ring-2 ring-primary" : inPreview ? " border-primary/60 bg-primary/10 text-fg" : "";
                return (
                  <div
                    key={minute}
                    role="button"
                    tabIndex={weekSubmitted ? -1 : 0}
                    aria-disabled={weekSubmitted}
                    aria-pressed={isStart}
                    onClick={() => { if (ignoreClick.current) return; if (pressed.current) { pressed.current = false; return; } tapSlot(minute); }}
                    onDoubleClick={() => { if (ignoreClick.current) return; doubleTapSlot(minute); }}
                    onPointerDown={(e) => pressStart(e, minute)}
                    onPointerUp={pressEnd}
                    onPointerCancel={pressEnd}
                    onPointerLeave={pressEnd}
                    onContextMenu={(e) => { if (pressed.current || pressTimer.current != null) e.preventDefault(); }}
                    onMouseEnter={() => { if (pending) setHoverMin(minute); }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && e.shiftKey || e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); toggleSlotAt(minute); return; }
                      if (e.key !== "Enter" && e.key !== " ") return;
                      e.preventDefault();
                      clickSlot(minute);
                    }}
                    draggable={end && !weekSubmitted && !isStart}
                    title={isStart ? "Start. Click the last quarter, or click here to cancel." : taken ? "Double-click to remove just this quarter" : !ready && inMin == null ? START_HINT : pending ? "Click to end the span here" : "Click to start a span. Double-click to add just this quarter."}
                    className={TIME_SLOT + " touch-manipulation select-none rounded-sm border" + (isStart ? pendingLook : end ? " cursor-grab border-fg bg-raised text-fg" + (picked || (minute === inMin && outMin != null) ? " line-through" : "") : look + pendingLook)}
                    onDragStart={(e) => { if (!end) return; ignoreClick.current = true; e.stopPropagation(); e.dataTransfer.setData("text/plain", "end\n" + (minute === outMin ? "out" : "in")); e.dataTransfer.effectAllowed = "copyMove"; }}
                    onDragEnd={() => { window.setTimeout(() => { ignoreClick.current = false; }, 300); }}
                    onDragOver={(e) => { if (dropOn) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } }}
                    onDrop={(e) => { e.preventDefault(); const raw = e.dataTransfer.getData("text/plain"); const parts = raw.split("\n"); if (!dropOn) return; if (parts[0] === "end") { moveEnd(parts[1] || "in", minute); return; } if (parts[0] === "cat") { const oneQuarter = inMin != null && minute === inMin && outMin == null; const spanEnd = oneQuarter ? inMin + 15 : outMin; if ((!onBlock && !oneQuarter) || inMin == null || spanEnd == null || !jobKey) { setError("Mark the start and stop, then drop the category on that block."); return; } saveBlock(Number(parts[1]), spanEnd); return; } if (parts[0]) onDrop(parts[0], minute, parts[1] || "", parts[2] || ""); }}
                  >
                    {clock(minute)}
                  </div>
                );
              }),
            )}
          </div>
        </div>
        }
        day={
          <ul className="space-y-3 text-sm">
            {dayRows.length === 0 ? <li className="text-xs text-muted">No time yet.</li> : dayRows.map((row) => {
              const target = (desk?.targets ?? []).find((t) => t.key === row.targetKey);
              return (
                <li key={row.id} className="border-t border-border pt-2">
                  <div className="font-mono text-xs">{target?.number || row.targetKey}</div>
                  <div>{target?.name || ""}</div>
                  <div className="text-muted">IN {clock(row.inMin)} OUT {clock(row.outMin)}</div>
                  <div className="text-xs text-muted">{(desk?.codes ?? []).find((c) => c.id === row.codeId)?.name || "No category"}{row.costCodeIsDefault ? <TbdMark className="ml-1" /> : row.costCode ? <span className="font-mono"> · {row.costCode}</span> : null}</div>
                  {row.routingLabel ? <div className="text-xs text-muted">{row.routingLabel}</div> : null}
                  {weekSubmitted ? null : <button type="button" className="mt-1 text-[11px] text-muted hover:text-fg" onClick={() => remove.mutate({ data: { id: row.id } })}>Remove</button>}
                </li>
              );
            })}
          </ul>
        }
      />
      </div>
        </AppShell>
  );
}
