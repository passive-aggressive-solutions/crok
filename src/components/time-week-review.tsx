import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { formatDeviceDateTime } from "@/lib/clock-time";
import { cn } from "@/lib/cn";
import { straightWeekAtypical, type ReviewDayPay } from "@/lib/time-week";

function hm(hours: number): string {
  const mins = Math.round(hours * 60);
  const abs = Math.abs(mins);
  return `${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, "0")}`;
}

/**
 * Review before submit. Days run down one column. Straight time that is not
 * the shop week (40 unless Hours before OT changed) is marked, and can still
 * be submitted once the week has ended on this device.
 */
export function TimeWeekReview({
  weekLabel,
  days,
  cap,
  dayLen,
  now,
  ended,
  blocked,
  pending,
  hold,
  extra,
  onConfirm,
  onBack,
}: {
  weekLabel: string;
  days: { label: string; pay: ReviewDayPay }[];
  cap: number;
  dayLen: number;
  now: Date | null;
  ended: boolean;
  blocked: string | null;
  pending: boolean;
  /** Something else still blocks submit, such as a TBD cost code. */
  hold?: boolean;
  extra?: ReactNode;
  onConfirm: () => void;
  onBack: () => void;
}) {
  const totalSt = days.reduce((sum, day) => sum + day.pay.st, 0);
  const totalOt = days.reduce((sum, day) => sum + day.pay.ot, 0);
  const atypical = straightWeekAtypical(totalSt, cap);
  return (
    <section className="mb-4 rounded-sm border border-border bg-surface p-4" data-testid="week-review">
      <p className="text-[11px] uppercase tracking-wide text-muted">Review before submit</p>
      <p className="mt-1 font-display text-lg font-semibold">Week of {weekLabel}</p>
      <p className="mt-1 font-mono text-sm">ST {hm(totalSt)} of {cap} · OT {hm(totalOt)}</p>
      <p className="mt-1 text-sm text-muted" data-testid="week-review-clock">
        {now ? `Device time ${formatDeviceDateTime(now)}` : "Device time …"}
      </p>
      <table className="mt-3 w-full max-w-md text-sm">
        <thead>
          <tr className="text-left text-[11px] uppercase tracking-wide text-muted">
            <th className="py-1 font-medium">Day</th>
            <th className="py-1 text-right font-medium">ST</th>
            <th className="py-1 text-right font-medium">OT</th>
          </tr>
        </thead>
        <tbody>
          {days.map((day) => (
            <tr key={day.pay.date} className="border-t border-border font-mono text-xs">
              <td className="py-1">{day.label}</td>
              <td className="py-1 text-right">{hm(day.pay.st)}</td>
              <td className="py-1 text-right">{hm(day.pay.ot)}</td>
            </tr>
          ))}
          <tr className="border-t border-border font-mono text-xs font-medium">
            <td className="py-1">Total</td>
            <td className={cn("py-1 text-right", atypical && "text-danger")} data-testid="week-review-st-total">
              {hm(totalSt)}
            </td>
            <td className="py-1 text-right" data-testid="week-review-ot-total">{hm(totalOt)}</td>
          </tr>
        </tbody>
      </table>
      {atypical ? (
        <p className="mt-2 text-sm text-danger" data-testid="week-review-atypical">
          Straight time is not {cap}. You can still submit.
        </p>
      ) : null}
      {blocked ? <p className="mt-2 text-sm text-danger">{blocked}</p> : null}
      <p className="mt-3 max-w-xl text-sm text-muted">
        Submit locks this week. Straight time is balanced to {cap} across the days. A day is {dayLen} hours. Overtime stays separate. A submitted week is read only.
      </p>
      {extra}
      <div className="mt-3 flex gap-2">
        <Button type="button" size="sm" disabled={pending || !ended || Boolean(hold) || Boolean(blocked)} onClick={onConfirm}>
          Confirm submit
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onBack}>
          Back
        </Button>
      </div>
    </section>
  );
}
