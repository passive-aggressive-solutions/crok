import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MutationStatus } from "@/components/save/save-status";
import { ShiftBar } from "@/components/shift-bar";
import { complementHours, dropHoursFor, editShift, hourLabel, normalizeShifts, shiftLabel } from "@/lib/shift-hours";
import { getTimePrefs, saveTimePrefs } from "@/lib/time";

export function dayHours() {
  return Array.from({ length: 12 }, (_, i) => i + 6);
}

export function nightHours() {
  return complementHours(dayHours());
}

export function allHours() {
  return Array.from({ length: 24 }, (_, i) => i);
}

export { hourLabel };

type DropSave = {
  dropMode: "day" | "night" | "all";
  daySet: number[];
  nightSet: number[];
  dropHours: number[];
};

export function TimeRules() {
  const qc = useQueryClient();
  const prefs = useQuery({ queryKey: ["time-prefs"], queryFn: () => getTimePrefs() });
  const [dropHours, setDropHours] = useState<number[]>(dayHours());
  const [daySet, setDaySet] = useState<number[]>(dayHours());
  const [nightSet, setNightSet] = useState<number[]>(nightHours());
  const [dropMode, setDropMode] = useState<"day" | "night" | "all">("day");
  const hydrated = useRef(false);
  const clockStyle = prefs.data?.clockStyle === "military" ? "military" : "ampm";

  useEffect(() => {
    if (!prefs.data || hydrated.current) return;
    setDropHours(prefs.data.dropHours);
    const shifts = normalizeShifts(prefs.data.daySet?.length ? prefs.data.daySet : dayHours(), prefs.data.nightSet);
    setDaySet(shifts.day);
    setNightSet(shifts.night);
    setDropMode(prefs.data.dropMode || "day");
    hydrated.current = true;
  }, [prefs.data]);

  const save = useMutation({
    mutationFn: (next: DropSave) => saveTimePrefs({ data: next }),
    onSuccess: (next) => qc.setQueryData(["time-prefs"], next),
  });

  function current(patch: Partial<DropSave> = {}): DropSave {
    return { dropMode, daySet, nightSet, dropHours, ...patch };
  }

  function persist(patch: Partial<DropSave>) {
    if (!hydrated.current) return;
    save.mutate(current(patch));
  }

  function choose(mode: "day" | "night" | "all", nextDay = daySet, nextNight = nightSet) {
    const hours = dropHoursFor(mode, nextDay, nextNight);
    setDropMode(mode);
    setDaySet(nextDay);
    setNightSet(nextNight);
    setDropHours(hours);
    persist({ dropMode: mode, daySet: nextDay, nightSet: nextNight, dropHours: hours });
  }

  function setSelected(next: number[]) {
    if (dropMode === "all") return;
    const shifts = editShift({ day: daySet, night: nightSet }, dropMode, next);
    choose(dropMode, shifts.day, shifts.night);
  }

  const dayText = shiftLabel(daySet, clockStyle);
  const nightText = shiftLabel(nightSet, clockStyle);
  const custom = normalizeShifts(daySet, nightSet).contiguous === false;
  const onDay = dropMode === "day";
  const onNight = dropMode === "night";
  const onAll = dropMode === "all";

  return (
    <section className="mt-6">
      <div className="max-w-3xl rounded-xl border border-border bg-surface p-4" data-help="timeset-hours">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm">Hours in the drop</p>
          <MutationStatus
            pending={save.isPending}
            error={save.isError}
            success={save.isSuccess}
            onRetry={() => save.mutate(current())}
          />
        </div>
        <p className="mt-1 text-xs text-muted">
          Pick which hours the drop shows. Drag on the bar to set the selected shift. Day and Night keep their own hours, and Night can run past midnight.
          This saves on your account. Clock labels follow the shop's AM/PM or military setting and this device's local time.
          The shop's week, overtime and clock are on Shop desk settings, under Time.
        </p>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <button type="button" onClick={() => choose("day")} className={"rounded-lg border px-3 py-2 text-left " + (onDay ? "border-primary bg-raised" : "border-border hover:border-border-strong")}>
            <span className="block text-[10px] uppercase tracking-wide text-muted">Day</span>
            <span className="text-sm font-medium">{dayText}</span>
          </button>
          <button type="button" onClick={() => choose("night")} className={"rounded-lg border px-3 py-2 text-left " + (onNight ? "border-primary bg-raised" : "border-border hover:border-border-strong")}>
            <span className="block text-[10px] uppercase tracking-wide text-muted">Night</span>
            <span className="text-sm font-medium">{nightText}</span>
          </button>
          <button type="button" onClick={() => choose("all")} className={"rounded-lg border px-3 py-2 text-left " + (onAll ? "border-primary bg-raised" : "border-border hover:border-border-strong")}>
            <span className="block text-[10px] uppercase tracking-wide text-muted">All</span>
            <span className="text-sm font-medium">All hours</span>
          </button>
        </div>
        {onAll ? (
          <p className="mt-2 text-xs text-muted">All hours show in the drop. Pick Day or Night to set its hours.</p>
        ) : (
          <ShiftBar key={dropMode} day={onNight ? nightSet : daySet} name={onNight ? "Night" : "Day"} style={clockStyle} onChange={setSelected} />
        )}
        <p className="mt-1 text-sm" aria-live="polite">
          <span className={onDay ? "font-medium" : "text-muted"}>Day {dayText}</span>
          <span className="text-muted"> · </span>
          <span className={onNight ? "font-medium" : "text-muted"}>Night {nightText}</span>
          {onAll ? <span className="font-medium"> · Showing all hours</span> : null}
        </p>
        {custom ? <p className="mt-1 text-xs text-muted">These custom hours came from the old checkboxes. Drag on the bar to set one block for the selected shift.</p> : null}
      </div>
    </section>
  );
}
