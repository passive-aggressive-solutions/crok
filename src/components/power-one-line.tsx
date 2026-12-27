import type { ReactNode } from "react";
import { Leaf, Zap } from "lucide-react";
import { defaultOutlets, type UpsOutlet, type UpsReading } from "@/lib/cluster-model";
import { upsReadingVisible } from "@/lib/diag-display-core";
import { cn } from "@/lib/cn";
import { StatusDot } from "@/components/ui/status-dot";

function n(v: number | undefined, d = 0) {
  return Number.isFinite(Number(v)) ? Number(v) : d;
}

export function PowerOneLine({ u, ping }: { u: UpsReading; ping?: string }) {
  const raw = (u.rawStatus ?? "").toUpperCase();
  const onBattery = (u.status === "battery" || /\bOB\b/.test(raw)) && !/\bOL\b/.test(raw);
  const eco = !onBattery && (u.eco || raw.includes("BYPASS"));
  const fault = u.status === "fault";
  const utility = !onBattery && !fault;
  const minutes = u.runtimeDays * 1440;
  const updated = u.live ? `${Math.round(u.ageSec ?? 0)}s` : "sample";
  const inVac = n(u.inputVac) || (utility ? 208 : 0);
  const inHz = n(u.inputHz) || (utility ? 60 : 0);
  const inA = n(u.inputAmp);
  const outVac = n(u.outputVac, 241);
  const outW = n(u.outputWatts);
  const outA = n(u.outputAmp);
  const outlets = u.outlets?.length === 4 ? u.outlets : defaultOutlets(outVac, outW);
  const alwaysOn = outlets.filter((o) => !o.groupId);
  const groups = outlets.filter((o) => o.groupId);
  const mode = onBattery ? "On battery" : eco ? "ECO" : fault ? "Fault" : "Normal";
  const modeTone = onBattery || fault ? "warn" : "ok";
  const live = upsReadingVisible(u.live);

  if (!live) {
    return (
      <div className="flex flex-col gap-3 pb-10">
        <div>
          <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted">Equipment on file</p>
          <h2 className="font-display text-xl font-semibold tracking-tight">
            {u.vendor} {u.model}
          </h2>
          <p className="mt-2 max-w-xl text-sm text-muted">
            No live UPS reading. Charge, load, watts, and outlet lights stay hidden until the UPS posts.
          </p>
        </div>
        {ping ? <p className="font-mono text-[11px] text-muted">ping {ping}</p> : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 pb-10">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-muted">Vertiv</p>
          <h2 className="font-display text-xl font-semibold tracking-tight">
            {u.vendor} {u.model}
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={modeTone}>
            {eco ? <Leaf className="size-3" /> : <Zap className="size-3" />}
            {mode}
          </Badge>
          <p className="font-mono text-[11px] text-muted">
            {ping ? `ping ${ping}` : ""}
            {ping ? " · " : ""}
            {u.live ? `live ${updated}` : updated}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        <Meter label="Charge" value={`${Math.round(u.chargePct)}%`} bar={u.chargePct} tone={onBattery ? "warn" : "ok"} />
        <Meter label="Load" value={`${Math.round(u.loadPct)}%`} bar={u.loadPct} tone={u.loadPct > 80 ? "warn" : "ok"} />
        <Meter label="Output" value={`${outW.toFixed(0)} W`} hint={`${outVac.toFixed(0)} VAC · ${outA.toFixed(1)} A`} />
        <Meter label="Runtime" value={`${minutes.toFixed(0)} min`} hint={`${n(u.batteryVdc, 219).toFixed(0)} VDC`} />
        <Meter
          label="Utility"
          value={utility ? `${inVac.toFixed(0)} V` : "lost"}
          hint={utility ? `${inHz.toFixed(1)} Hz · ${inA.toFixed(1)} A` : "input open"}
          tone={utility ? "ok" : "warn"}
        />
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <OutletBank title="Always on · L6-30R" items={alwaysOn} />
        <OutletBank title="Programmable · L6-20R" items={groups} />
      </div>
    </div>
  );
}

function Meter({
  label,
  value,
  hint,
  bar,
  tone = "ok",
}: {
  label: string;
  value: string;
  hint?: string;
  bar?: number;
  tone?: "ok" | "warn";
}) {
  const pct = Math.max(0, Math.min(100, bar ?? 0));
  return (
    <div className="rounded-xl border border-border bg-surface p-3">
      <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">{label}</p>
      <p className={cn("mt-1 font-mono text-2xl tabular-nums tracking-tight", tone === "warn" ? "text-warn" : "text-fg")}>
        {value}
      </p>
      {hint ? <p className="mt-0.5 font-mono text-[11px] text-muted">{hint}</p> : null}
      {bar != null ? (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-raised">
          <div
            className={cn("h-full rounded-full transition-[width] duration-700", tone === "warn" ? "bg-warn" : "bg-ok")}
            style={{ width: `${pct}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}

function OutletBank({ title, items }: { title: string; items: UpsOutlet[] }) {
  return (
    <section className="rounded-xl border border-border bg-surface p-3">
      <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">{title}</p>
      <ul className="mt-2 grid gap-2 sm:grid-cols-2">
        {items.map((o) => {
          const hot = o.groupId ? !!o.groupOn : true;
          return (
            <li key={o.id} className="rounded-lg border border-border bg-bg px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <p className="font-display text-base font-semibold">{o.label}</p>
                <StatusDot tone={hot ? "ok" : "muted"} label={hot ? "On" : "Off"} className={hot ? "diag-live" : undefined} />
              </div>
              <p className="font-mono text-[11px] text-muted">
                {o.receptacle}
                {o.groupId ? ` · group ${o.groupId}` : ""}
                {o.ratingA ? ` · ${o.ratingA} A` : ""}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Badge({ children, tone }: { children: ReactNode; tone: "ok" | "warn" }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em]",
        tone === "warn" ? "border-warn/50 text-warn" : "border-ok/40 text-ok",
      )}
    >
      {children}
    </span>
  );
}
