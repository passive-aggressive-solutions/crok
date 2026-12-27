import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { PHONE_TAPS } from "@/lib/tap";
import { getShopTime, saveShopTime, type ShopTimeView } from "@/lib/time";
import type { ShopTime } from "@/lib/time-shop";

const field = "mt-1 block h-9 w-full rounded-sm border border-border bg-bg px-2 text-sm text-fg disabled:opacity-70";

function pick(row: ShopTimeView): ShopTime {
  return {
    weekStart: row.weekStart,
    dayHours: row.dayHours,
    weekHours: row.weekHours,
    weekendOt: row.weekendOt,
    clockStyle: row.clockStyle,
  };
}

function same(a: ShopTime, b: ShopTime) {
  return a.weekStart === b.weekStart && a.dayHours === b.dayHours && a.weekHours === b.weekHours && a.weekendOt === b.weekendOt && a.clockStyle === b.clockStyle;
}

export function ShopTimeSettings() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["shop-time"], queryFn: () => getShopTime() });
  const [base, setBase] = useState<ShopTime | null>(null);
  const [draft, setDraft] = useState<ShopTime | null>(null);
  const canEdit = q.data?.canEdit === true;
  const dirty = Boolean(draft && base && !same(draft, base));
  const dayN = Number(draft?.dayHours);
  const weekN = Number(draft?.weekHours);
  const valid = Number.isFinite(dayN) && dayN >= 0.25 && dayN <= 24 && Number.isFinite(weekN) && weekN >= 0.25 && weekN <= 168;

  useEffect(() => {
    if (!q.data) return;
    const next = pick(q.data);
    setBase(next);
    setDraft((cur) => (cur && base && !same(cur, base) ? cur : next));
  }, [q.data]);

  const save = useMutation({
    mutationFn: (next: ShopTime) => saveShopTime({ data: next }),
    onSuccess: (saved) => {
      const next = pick(saved);
      setBase(next);
      setDraft(next);
      qc.setQueryData(["shop-time"], saved);
      void qc.invalidateQueries({ queryKey: ["time-prefs"] });
    },
  });

  const error = save.isError ? (save.error instanceof Error ? save.error.message : "Could not save.") : null;

  function patch(partial: Partial<ShopTime>) {
    setDraft((cur) => (cur ? { ...cur, ...partial } : cur));
  }

  if (!draft) {
    return <p className="mt-4 text-sm text-muted">{q.isError ? "Time settings could not be loaded." : "Loading time settings…"}</p>;
  }

  return (
    <section className={"mt-4 max-w-3xl " + PHONE_TAPS} data-testid="shop-time-settings">
      <div className="rounded-xl border border-border bg-surface p-4">
        {canEdit ? (
          <StickySaveBar
            edge="top"
            dirty={dirty}
            pending={save.isPending}
            valid={valid}
            error={error}
            onSave={() => draft && save.mutate(draft)}
            onDiscard={() => base && setDraft(base)}
          />
        ) : null}
        <p className="text-sm">Time</p>
        <p className="mt-1 text-xs text-muted">
          These are the shop's time rules. Owner and Admin save them. Everyone else can view them.
          A change here is not saved on one person's account. Clocks follow this AM/PM or military setting and still use the device's local time.
          Weekend hours are straight time until the week passes the hours before OT, unless Weekend OT is on.
          A day longer than Day hours stays straight until the week passes that cap.
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="text-[10px] uppercase tracking-wide text-muted">
            Week starts on
            <select
              id="shop-week-start"
              className={field}
              value={draft.weekStart}
              disabled={!canEdit}
              onChange={(e) => patch({ weekStart: e.target.value === "Sunday" ? "Sunday" : "Monday" })}
            >
              <option value="Monday">Monday</option>
              <option value="Sunday">Sunday</option>
            </select>
          </label>
          <label className="text-[10px] uppercase tracking-wide text-muted">
            Day hours
            <input
              id="shop-day-hours"
              className={field}
              inputMode="decimal"
              value={draft.dayHours}
              disabled={!canEdit}
              onChange={(e) => patch({ dayHours: e.target.value })}
            />
          </label>
          <label className="text-[10px] uppercase tracking-wide text-muted">
            Hours before OT
            <input
              id="shop-week-hours"
              className={field}
              inputMode="decimal"
              value={draft.weekHours}
              disabled={!canEdit}
              onChange={(e) => patch({ weekHours: e.target.value })}
            />
          </label>
          <label className="text-[10px] uppercase tracking-wide text-muted">
            Clock
            <select
              id="shop-clock-style"
              className={field}
              value={draft.clockStyle}
              disabled={!canEdit}
              onChange={(e) => patch({ clockStyle: e.target.value === "military" ? "military" : "ampm" })}
            >
              <option value="ampm">AM/PM</option>
              <option value="military">Military</option>
            </select>
          </label>
        </div>
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input
            id="shop-weekend-ot"
            type="checkbox"
            checked={draft.weekendOt}
            disabled={!canEdit}
            onChange={(e) => patch({ weekendOt: e.target.checked })}
          />
          Weekend OT
          {canEdit ? null : <span className="text-xs text-muted">Only an owner or admin can change this.</span>}
        </label>
        {!canEdit ? <p className="mt-2 text-xs text-muted">You can view these. Owner and Admin can change them.</p> : null}
        {canEdit && !valid ? <p className="mt-2 text-xs text-danger">Day hours are 0.25 to 24. Hours before OT are 0.25 to 168.</p> : null}
      </div>
    </section>
  );
}
