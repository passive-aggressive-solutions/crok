import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import {
  Area, CartesianGrid, ComposedChart, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import {
  applyPidTuning, getPid, getPidHistory, listPidAudit, resetPidTuning, revertPidTuning, setPersonScore, setPidMagnitude,
  type PidPerson, type PidView,
} from "@/lib/pid";
import {
  DEFAULT_TUNING, RANGES, TUNING_BOUNDS, TUNING_KEYS, contribution, processValue, simulate, verdict,
  type PidDriver, type PidRange, type PidTuning, type TuningKey,
} from "@/lib/pid-core";
import {
  cardBodyId, cardIsOpen, parseCollapsedCards, persistCollapsedCards, pidCardStorageKey, toggleCollapsedCard,
  type PidCardId,
} from "@/lib/pid-cards";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { readStored } from "@/lib/legacy-keys";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { cn } from "@/lib/cn";

const C = {
  pv: "var(--color-fg)",
  sp: "var(--color-warn)",
  p: "var(--color-chart-1)",
  i: "var(--color-ok)",
  d: "var(--color-danger)",
  out: "var(--color-chart-5)",
  grid: "var(--color-border)",
  muted: "var(--color-muted)",
};
const CARD_TITLE = "text-[10px] font-medium uppercase tracking-[0.18em] text-muted";

type CardRollup = {
  isOpen: (id: PidCardId) => boolean;
  toggle: (id: PidCardId) => void;
};

/**
 * Per-user roll-up. Read after mount so the server and the first paint both start expanded.
 * Company Modules uses the same chevron; this screen keys the choice by the signed-in user.
 */
function usePidCardCollapse(): CardRollup {
  const { user } = useCurrentUserState();
  const userId = user?.id ?? null;
  const [collapsed, setCollapsed] = useState<readonly PidCardId[]>([]);
  useEffect(() => {
    if (!userId) {
      setCollapsed([]);
      return;
    }
    try {
      setCollapsed(parseCollapsedCards(readStored(localStorage, pidCardStorageKey(userId))));
    } catch {
      setCollapsed([]);
    }
  }, [userId]);
  const toggle = (id: PidCardId) => {
    setCollapsed((prev) => {
      const next = toggleCollapsedCard(prev, id);
      if (userId) {
        try {
          persistCollapsedCards(localStorage, userId, next);
        } catch {
          /* private mode or full storage */
        }
      }
      return next;
    });
  };
  return {
    isOpen: (id: PidCardId) => cardIsOpen(collapsed, id),
    toggle,
  };
}

/** Header chevron. A button, so Enter and Space toggle it. */
function CardToggle({
  id,
  open,
  onToggle,
  title,
  titleClassName,
  className,
  label,
}: {
  id: PidCardId;
  open: boolean;
  onToggle: (id: PidCardId) => void;
  title: string;
  titleClassName?: string;
  className?: string;
  label?: string;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={cardBodyId(id)}
      aria-label={label}
      data-testid={`pid-card-toggle-${id}`}
      onClick={() => onToggle(id)}
      className={cn("flex min-w-0 items-center gap-2 rounded-sm text-left", className)}
    >
      <ChevronDown className={cn("size-3.5 shrink-0 text-muted transition-transform", open ? "" : "-rotate-90")} aria-hidden />
      <span className={cn("min-w-0", titleClassName, !open && "truncate")}>{title}</span>
    </button>
  );
}

function RollupSection({
  id,
  open,
  onToggle,
  title,
  titleClassName,
  aside,
  pinAside = false,
  className,
  openClassName,
  headerClassName,
  bodyClassName,
  children,
  dock,
}: {
  id: PidCardId;
  open: boolean;
  onToggle: (id: PidCardId) => void;
  title: string;
  titleClassName?: string;
  aside?: ReactNode;
  pinAside?: boolean;
  className?: string;
  openClassName?: string;
  headerClassName?: string;
  bodyClassName?: string;
  children?: ReactNode;
  dock?: ReactNode;
}) {
  return (
    <section
      data-testid={`pid-card-${id}`}
      data-open={open ? "true" : "false"}
      className={cn("min-w-0 rounded-xl border border-border bg-surface", className, open && openClassName)}
    >
      <div className={cn("flex shrink-0 flex-wrap items-center justify-between gap-2", headerClassName ?? (open ? "px-4 pt-4" : "px-4 py-2"))}>
        <CardToggle id={id} open={open} onToggle={onToggle} title={title} titleClassName={titleClassName} className="flex-1" />
        {aside && (open || pinAside) ? aside : null}
      </div>
      {open && children != null ? (
        <div id={cardBodyId(id)} className={bodyClassName}>
          {children}
        </div>
      ) : null}
      {dock ? <div className="shrink-0">{dock}</div> : null}
    </section>
  );
}

export function PidCockpit() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["pid"], queryFn: () => getPid() });
  const [tab, setTab] = useState<"output" | "people">("output");
  const cards = usePidCardCollapse();
  const onView = (next: PidView) => {
    qc.setQueryData(["pid"], next);
    void qc.invalidateQueries({ queryKey: ["pid-audit"] });
    void qc.invalidateQueries({ queryKey: ["pid-history"] });
  };
  const view = q.data;
  if (q.isError) return <p className="text-sm text-danger">Could not load the PID cockpit.</p>;
  if (!view) return <p className="text-sm text-muted">Loading company output…</p>;
  return (
    <div className="grid gap-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Company output</h1>
          <p className="text-xs text-muted">
            A PID controller on the business. Output (0–100) is built from the drivers below; the controller says how hard to push.
          </p>
        </div>
        <div role="tablist" className="flex gap-1 rounded-md border border-border p-0.5">
          {(["output", "people"] as const).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              type="button"
              onClick={() => setTab(t)}
              className={cn("rounded-sm px-3 py-1 text-xs font-medium", tab === t ? "bg-raised text-fg" : "text-muted hover:text-fg")}
            >
              {t === "output" ? "Output & tuning" : "People"}
            </button>
          ))}
        </div>
      </header>
      {!view.ready ? (
        <p className="rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn">
          The PID history tables are not on this database yet. Showing defaults; tuning and history turn on after the production deploy.
        </p>
      ) : null}
      {tab === "output" ? <OutputTab view={view} onView={onView} cards={cards} /> : <PeopleTab people={view.people} onView={onView} cards={cards} />}
    </div>
  );
}

function OutputTab({ view, onView, cards }: { view: PidView; onView: (v: PidView) => void; cards: CardRollup }) {
  const v = verdict(view.now, view.drivers);
  return (
    <div className="grid items-start gap-5 xl:grid-cols-[1fr_22rem]">
      <div className="grid min-w-0 content-start items-start gap-5">
        <VerdictCard view={view} verdict={v} cards={cards} />
        <OutputGraph view={view} cards={cards} />
        <DriverTable drivers={view.drivers} onView={onView} cards={cards} />
      </div>
      <TuningRail view={view} onView={onView} cards={cards} />
    </div>
  );
}

function VerdictCard({ view, verdict: v, cards }: { view: PidView; verdict: ReturnType<typeof verdict>; cards: CardRollup }) {
  const n = view.now;
  const open = cards.isOpen("status");
  const tone = v.action === "add" ? "text-ok" : v.action === "ease" ? "text-danger" : "text-fg";
  return (
    <section data-testid="pid-card-status" data-open={open ? "true" : "false"} className="min-w-0 rounded-xl border border-border bg-surface">
      <div className={cn("flex gap-2", open ? "items-start p-4" : "items-center px-4 py-2")}>
        <CardToggle
          id="status"
          open={open}
          onToggle={cards.toggle}
          title={open ? "Status" : v.headline}
          label={open ? "Collapse status" : undefined}
          titleClassName={open ? "sr-only" : cn("text-base font-semibold normal-case tracking-normal", tone)}
          className={open ? "mt-1 shrink-0" : "flex-1"}
        />
        {open ? (
          <div id={cardBodyId("status")} className="grid min-w-0 flex-1 gap-4 md:grid-cols-[1fr_auto]">
            <div>
              <p className={cn("text-base font-semibold", tone)}>{v.headline}</p>
              <ul className="mt-2 space-y-0.5 text-xs text-muted">
                {v.reasons.map((r) => <li key={r}>• {r}</li>)}
              </ul>
            </div>
            <dl className="grid grid-cols-3 gap-x-5 gap-y-2 text-right sm:grid-cols-6">
              <Stat k="Output now" v={n.pv.toFixed(1)} />
              <Stat k="Target" v={String(n.sp)} />
              <Stat k="Push" v={signed(n.output)} tone={n.output >= 0 ? "text-ok" : "text-danger"} />
              <Stat k="P · gap now" v={signed(n.p)} color={C.p} />
              <Stat k="I · lasting gap" v={signed(n.i)} color={C.i} />
              <Stat k="D · trend" v={signed(n.d)} color={C.d} />
            </dl>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function Stat({ k, v, tone, color }: { k: string; v: string; tone?: string; color?: string }) {
  return (
    <div>
      <dt className="text-[10px] uppercase tracking-[0.14em] text-muted">{k}</dt>
      <dd className={cn("font-mono text-lg tabular-nums", tone)} style={color ? { color } : undefined}>{v}</dd>
    </div>
  );
}

function signed(n: number) {
  return `${n > 0 ? "+" : ""}${n.toFixed(1)}`;
}

function OutputGraph({ view, cards }: { view: PidView; cards: CardRollup }) {
  const open = cards.isOpen("graph");
  const [range, setRange] = useState<PidRange>("30d");
  const h = useQuery({ queryKey: ["pid-history", range], queryFn: () => getPidHistory({ data: { range } }) });
  const rows = (h.data?.samples ?? []).map((s) => ({ t: new Date(s.ts).getTime(), pv: s.pv, sp: s.sp, p: s.p, i: s.i, d: s.d, output: s.output }));
  const marks = h.data?.marks ?? [];
  const short = range === "7d";
  const fmt = (t: number) => new Date(t).toLocaleString(undefined, short ? { weekday: "short", hour: "numeric" } : { month: "short", day: "numeric" });
  return (
    <RollupSection
      id="graph"
      open={open}
      onToggle={cards.toggle}
      title="Output vs target over time"
      titleClassName={CARD_TITLE}
      bodyClassName="px-4 pb-4"
      aside={
        <div className="flex gap-1" role="group" aria-label="Time range">
          {(Object.keys(RANGES) as PidRange[]).map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={range === r}
              onClick={() => setRange(r)}
              className={cn("rounded-sm border px-2 py-0.5 font-mono text-[11px]", range === r ? "border-primary bg-primary/15 text-fg" : "border-border text-muted hover:text-fg")}
            >
              {r}
            </button>
          ))}
        </div>
      }
    >
      <Legend />
      {rows.length < 2 ? (
        <div className="mt-4 grid h-64 place-items-center rounded-md border border-dashed border-border text-center">
          <div className="max-w-sm text-xs text-muted">
            <p className="text-sm text-fg">History is building.</p>
            <p className="mt-1">
              The controller takes one step every {view.stepHours} hour. {view.sampleCount === 0 ? "No steps are stored yet." : `${view.sampleCount} step${view.sampleCount === 1 ? "" : "s"} stored so far.`} The graph draws once there are two in this range.
            </p>
          </div>
        </div>
      ) : (
        <div className="mt-3 h-72">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: -18 }}>
              <CartesianGrid stroke={C.grid} vertical={false} />
              <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={fmt} stroke={C.muted} fontSize={10} />
              <YAxis yAxisId="pv" domain={[0, 100]} stroke={C.muted} fontSize={10} />
              <YAxis yAxisId="out" orientation="right" stroke={C.muted} fontSize={10} />
              <Tooltip
                contentStyle={{ background: "#15181d", border: `1px solid ${C.grid}`, fontSize: 11 }}
                labelFormatter={(t) => new Date(Number(t)).toLocaleString()}
                formatter={(val: number, name: string) => [Number(val).toFixed(1), name]}
              />
              <Area yAxisId="out" dataKey="p" name="P · gap now" stackId="pid" stroke={C.p} fill={C.p} fillOpacity={0.18} />
              <Area yAxisId="out" dataKey="i" name="I · lasting gap" stackId="pid" stroke={C.i} fill={C.i} fillOpacity={0.18} />
              <Area yAxisId="out" dataKey="d" name="D · trend" stackId="pid" stroke={C.d} fill={C.d} fillOpacity={0.18} />
              <Line yAxisId="out" dataKey="output" name="Push (controller output)" stroke={C.out} dot={false} strokeWidth={1.5} />
              <Line yAxisId="pv" dataKey="sp" name="Target" stroke={C.sp} dot={false} strokeDasharray="5 4" type="stepAfter" />
              <Line yAxisId="pv" dataKey="pv" name="Company output" stroke={C.pv} dot={false} strokeWidth={2} />
              {marks.map((m) => (
                <ReferenceLine key={m.version} yAxisId="pv" x={new Date(m.at).getTime()} stroke={C.muted} strokeDasharray="2 3" label={{ value: `v${m.version}`, fill: C.muted, fontSize: 10, position: "insideTopLeft" }} />
              ))}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
      <p className="mt-2 text-[11px] text-muted">Left axis: company output and target (0–100). Right axis: push and its P, I, D parts. Dotted lines mark tuning changes.</p>
    </RollupSection>
  );
}

function Legend() {
  const items: [string, string, boolean?][] = [
    ["Company output", C.pv], ["Target", C.sp, true], ["Push", C.out], ["P · gap now", C.p], ["I · lasting gap", C.i], ["D · trend", C.d],
  ];
  return (
    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted">
      {items.map(([label, color, dash]) => (
        <span key={label} className="flex items-center gap-1">
          <span className="inline-block h-0.5 w-4" style={{ background: dash ? `repeating-linear-gradient(90deg, ${color} 0 4px, transparent 4px 7px)` : color }} />
          {label}
        </span>
      ))}
    </div>
  );
}

function pickTuning(t: PidTuning): PidTuning {
  return { sp: t.sp, kp: t.kp, ki: t.ki, kd: t.kd, iMax: t.iMax, outMax: t.outMax };
}

function TuningRail({ view, onView, cards }: { view: PidView; onView: (v: PidView) => void; cards: CardRollup }) {
  const live = pickTuning(view.tuning);
  const [draft, setDraft] = useState<PidTuning>(live);
  const [note, setNote] = useState("");
  const [base, setBase] = useState(view.tuning.version);
  if (base !== view.tuning.version) {
    setBase(view.tuning.version);
    setDraft(live);
  }
  const dirty = TUNING_KEYS.some((k) => draft[k] !== live[k]);
  const open = cards.isOpen("tuning");
  const whatOpen = cards.isOpen("whatif");
  const pv0 = view.now.pv;
  const baseline = processValue(view.drivers);
  const sim = useMemo(() => {
    const a = simulate(view.state, pv0, baseline, live, 48);
    const b = simulate(view.state, pv0, baseline, draft, 48);
    return a.map((s, k) => ({ k, now: s.pv, next: b[k].pv, sp: draft.sp }));
  }, [view.state, pv0, baseline, live, draft]);
  const apply = useMutation({ mutationFn: () => applyPidTuning({ data: { ...draft, note } }), onSuccess: (v) => { setNote(""); onView(v); } });
  const revert = useMutation({ mutationFn: () => revertPidTuning(), onSuccess: onView });
  const reset = useMutation({ mutationFn: () => resetPidTuning(), onSuccess: onView });
  const busy = apply.isPending || revert.isPending || reset.isPending || !view.ready;
  const err = apply.error ?? revert.error ?? reset.error;
  return (
    <aside className="grid content-start items-start gap-4">
      <RollupSection
        id="tuning"
        open={open}
        onToggle={cards.toggle}
        title="Tuning"
        titleClassName={CARD_TITLE}
        pinAside
        aside={<p className="font-mono text-[11px] text-muted">live v{view.tuning.version || 1}</p>}
        openClassName="flex max-h-[calc(100dvh-var(--app-header,6rem)-2rem)] flex-col overflow-hidden"
        bodyClassName="min-h-0 flex-1 overflow-y-auto px-4 pb-4"
        dock={
          open || dirty ? (
            <>
              <StickySaveBar
                edge="bottom"
                className="px-4"
                dirty={dirty}
                pending={apply.isPending}
                saveLabel="Save"
                error={apply.error ? (apply.error as Error).message : null}
                onSave={() => apply.mutate()}
                onDiscard={() => { setDraft(live); setNote(""); }}
                extra={
                  <>
                    <button type="button" disabled={busy || view.tuning.version <= 1} onClick={() => revert.mutate()} className="rounded-sm border border-border px-3 py-1.5 text-xs disabled:opacity-40" title="Go back to the tuning before this one">Revert</button>
                    <button type="button" disabled={busy || TUNING_KEYS.every((k) => live[k] === DEFAULT_TUNING[k])} onClick={() => reset.mutate()} className="rounded-sm border border-border px-3 py-1.5 text-xs disabled:opacity-40">Reset to defaults</button>
                  </>
                }
              />
              {err && !apply.error ? <p className="px-4 pb-2 text-xs text-danger">{(err as Error).message}</p> : null}
            </>
          ) : null
        }
      >
        <div className="mt-3 grid gap-3">
          {TUNING_KEYS.map((k) => (
            <TuneField key={k} k={k} value={draft[k]} live={live[k]} onChange={(n) => setDraft((d) => ({ ...d, [k]: n }))} />
          ))}
        </div>
        <RollupSection
          id="whatif"
          open={whatOpen}
          onToggle={cards.toggle}
          title="What-if, next 48 hours"
          titleClassName={CARD_TITLE}
          className="mt-4"
          headerClassName={whatOpen ? "px-3 pt-3" : "px-3 py-2"}
          bodyClassName="px-3 pb-3"
        >
          <div className="mt-1 h-32">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={sim} margin={{ top: 4, right: 4, bottom: 0, left: -26 }}>
                <CartesianGrid stroke={C.grid} vertical={false} />
                <XAxis dataKey="k" stroke={C.muted} fontSize={9} tickFormatter={(k) => `${k}h`} />
                <YAxis domain={[0, 100]} stroke={C.muted} fontSize={9} />
                <Tooltip contentStyle={{ background: "#15181d", border: `1px solid ${C.grid}`, fontSize: 11 }} labelFormatter={(k) => `+${k}h`} formatter={(val: number, name: string) => [Number(val).toFixed(1), name]} />
                <Line dataKey="sp" name="Target" stroke={C.sp} dot={false} strokeDasharray="2 3" />
                <Line dataKey="now" name="Live tuning" stroke={C.muted} dot={false} />
                <Line dataKey="next" name="Your tuning" stroke={C.pv} dot={false} strokeDasharray="6 4" strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="text-[11px] leading-4 text-muted">
            Grey is live tuning, dashed is yours. Simple model: output drifts back toward today's drivers, and each 100 of push moves it 4 points. It's a sketch, not a forecast.
          </p>
        </RollupSection>
        <label className="mt-3 block text-[11px] text-muted">
          Note for the log
          <input value={note} maxLength={280} onChange={(e) => setNote(e.target.value)} className="mt-1 w-full rounded-sm border border-border bg-bg px-2 py-1 text-xs text-fg" placeholder="Why this change" />
        </label>
      </RollupSection>
      <AuditList cards={cards} />
    </aside>
  );
}

function TuneField({ k, value, live, onChange }: { k: TuningKey; value: number; live: number; onChange: (n: number) => void }) {
  const b = TUNING_BOUNDS[k];
  const id = `pid-tune-${k}`;
  const [text, setText] = useState<string | null>(null);
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-xs font-medium">
          {b.label}
          {value !== live ? <span className="ml-1.5 font-mono text-[10px] text-warn">was {live}</span> : null}
        </label>
        <input
          aria-label={`${b.label} value`}
          type="number"
          min={b.min}
          max={b.max}
          step={b.step}
          value={text ?? String(value)}
          onChange={(e) => {
            setText(e.target.value);
            const n = Number(e.target.value);
            if (e.target.value !== "" && Number.isFinite(n) && n >= b.min && n <= b.max) onChange(n);
          }}
          onBlur={() => setText(null)}
          className="w-20 rounded-sm border border-border bg-bg px-1.5 py-0.5 text-right font-mono text-xs tabular-nums"
        />
      </div>
      <input id={id} type="range" min={b.min} max={b.max} step={b.step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="pid-range mt-1 w-full" />
      <p className="text-[10px] text-muted">{b.help} {b.min}–{b.max}.</p>
    </div>
  );
}

function AuditList({ cards }: { cards: CardRollup }) {
  const open = cards.isOpen("changelog");
  const a = useQuery({ queryKey: ["pid-audit"], queryFn: () => listPidAudit() });
  const rows = a.data ?? [];
  const label = (f: string) => (f in TUNING_BOUNDS ? TUNING_BOUNDS[f as TuningKey].label : f);
  return (
    <RollupSection
      id="changelog"
      open={open}
      onToggle={cards.toggle}
      title="Change log"
      titleClassName={CARD_TITLE}
      bodyClassName="px-4 pb-4"
    >
      {rows.length === 0 ? (
        <p className="mt-2 text-xs text-muted">No tuning or driver changes yet.</p>
      ) : (
        <ul className="mt-2 max-h-64 space-y-1.5 overflow-y-auto text-xs">
          {rows.map((r) => (
            <li key={r.id} className="border-b border-border pb-1.5 last:border-0">
              <span className="font-medium">{label(r.field)}</span>{" "}
              <span className="font-mono tabular-nums text-muted">{r.old_value ?? "—"} → </span>
              <span className="font-mono tabular-nums">{r.new_value}</span>
              {r.tuningVersion ? <span className="ml-1 font-mono text-[10px] text-muted">v{r.tuningVersion}</span> : null}
              <p className="text-[10px] text-muted">
                {new Date(r.changedAt).toLocaleString()} · {r.changedBy ?? "unknown"}{r.note ? ` · ${r.note}` : ""}
              </p>
            </li>
          ))}
        </ul>
      )}
    </RollupSection>
  );
}

function DriverTable({ drivers, onView, cards }: { drivers: PidDriver[]; onView: (v: PidView) => void; cards: CardRollup }) {
  const open = cards.isOpen("drivers");
  const set = useMutation({ mutationFn: (input: { id: string; magnitude: number }) => setPidMagnitude({ data: input }), onSuccess: onView });
  const rows = [...drivers].map((d) => ({ d, c: contribution(d) })).sort((a, b) => Math.abs(b.c) - Math.abs(a.c));
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.c)));
  return (
    <RollupSection
      id="drivers"
      open={open}
      onToggle={cards.toggle}
      title="Drivers, biggest effect first"
      titleClassName={CARD_TITLE}
      aside={<p className="text-[11px] text-muted">Changes are logged. The next hourly step picks them up.</p>}
      bodyClassName="overflow-x-auto px-4 pb-4"
    >
      {set.error ? <p className="mt-2 text-xs text-danger">{(set.error as Error).message}</p> : null}
      <table className="mt-2 w-full text-xs">
        <thead className="text-left text-[10px] uppercase tracking-[0.12em] text-muted">
          <tr>
            <th className="py-1 font-medium">Driver</th>
            <th className="w-[34%] py-1 font-medium">Effect on output</th>
            <th className="w-48 py-1 font-medium">Level (0–10)</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map(({ d, c }) => (
            <DriverRow key={d.id} d={d} c={c} max={max} busy={set.isPending} onCommit={(m) => set.mutate({ id: d.id, magnitude: m })} />
          ))}
        </tbody>
      </table>
    </RollupSection>
  );
}

function DriverRow({ d, c, max, busy, onCommit }: { d: PidDriver; c: number; max: number; busy: boolean; onCommit: (m: number) => void }) {
  const [local, setLocal] = useState<number | null>(null);
  const shown = local ?? d.magnitude;
  const commit = (n: number) => {
    setLocal(null);
    if (n !== d.magnitude) onCommit(n);
  };
  const width = (Math.abs(c) / max) * 50;
  return (
    <tr className="align-middle">
      <td className="py-1.5 pr-2">
        <span className="font-medium" title={d.note}>{d.label}</span>
        <span className="ml-1.5 text-[10px] text-muted">{d.group}</span>
        <span className={cn("ml-1.5 rounded-sm border px-1 text-[9px] uppercase tracking-wide", d.fixed ? "border-border text-muted" : "border-primary/40 text-fg")}>
          {d.fixed ? "fixed" : "adjustable"}
        </span>
      </td>
      <td className="py-1.5 pr-2">
        <div className="flex items-center gap-2">
          <span className="relative h-2.5 flex-1 rounded-sm bg-raised">
            <span className="absolute inset-y-0 left-1/2 w-px bg-border-strong" />
            <span className={cn("absolute inset-y-0", c >= 0 ? "bg-ok" : "bg-danger")} style={c >= 0 ? { left: "50%", width: `${width}%` } : { right: "50%", width: `${width}%` }} />
          </span>
          <span className={cn("w-10 text-right font-mono tabular-nums", c >= 0 ? "text-ok" : "text-danger")}>{signed(c)}</span>
        </div>
      </td>
      <td className="py-1.5">
        {d.fixed ? (
          <span className="font-mono tabular-nums text-muted">{d.magnitude.toFixed(1)}</span>
        ) : (
          <div className="flex items-center gap-2">
            <input
              type="range"
              aria-label={`${d.label} level`}
              min={0}
              max={10}
              step={0.5}
              disabled={busy}
              value={shown}
              onChange={(e) => setLocal(Number(e.target.value))}
              onPointerUp={() => local != null && commit(local)}
              onKeyUp={() => local != null && commit(local)}
              className="pid-range flex-1"
            />
            <input
              type="number"
              aria-label={`${d.label} level value`}
              min={0}
              max={10}
              step={0.5}
              disabled={busy}
              value={shown}
              onChange={(e) => setLocal(Number(e.target.value))}
              onBlur={() => local != null && local >= 0 && local <= 10 && commit(local)}
              onKeyDown={(e) => { if (e.key === "Enter" && local != null && local >= 0 && local <= 10) commit(local); }}
              className="w-14 rounded-sm border border-border bg-bg px-1 py-0.5 text-right font-mono tabular-nums"
            />
          </div>
        )}
      </td>
    </tr>
  );
}

function heat(score: number | null) {
  if (score == null) return undefined;
  const t = Math.max(0, Math.min(10, score)) / 10;
  const color = t >= 0.5 ? "var(--color-ok)" : "var(--color-danger)";
  const pct = Math.round(15 + Math.abs(t - 0.5) * 2 * 55);
  return { background: `color-mix(in srgb, ${color} ${pct}%, var(--color-raised))` };
}

function PeopleTab({ people, onView, cards }: { people: PidPerson[]; onView: (v: PidView) => void; cards: CardRollup }) {
  const [edit, setEdit] = useState<{ personId: number; axis: string; label: string; name: string } | null>(null);
  const [val, setVal] = useState("");
  const [scoreBase, setScoreBase] = useState("");
  const save = useMutation({ mutationFn: (i: { personId: number; axis: string; score: number }) => setPersonScore({ data: i }), onSuccess: (v) => { setEdit(null); onView(v); } });
  const axes = useMemo(() => {
    const seen = new Map<string, string>();
    for (const p of people) for (const c of p.cells) if (!seen.has(c.axis)) seen.set(c.axis, c.label);
    return [...seen.entries()];
  }, [people]);
  const noteOpen = cards.isOpen("people-note");
  const gridOpen = cards.isOpen("people-grid");
  const scoreOpen = cards.isOpen("people-score");
  const scoreDirty = val !== scoreBase;
  if (!people.length) return <p className="text-sm text-muted">No employees in this book yet.</p>;
  return (
    <section className="grid content-start items-start gap-3">
      <RollupSection
        id="people-note"
        open={noteOpen}
        onToggle={cards.toggle}
        title="People scores"
        titleClassName={CARD_TITLE}
        bodyClassName="px-4 pb-4"
      >
        <p className="pt-2 text-xs text-muted">
          People scores (0–10) are shown here but are <span className="text-fg">not part of company output</span> yet. Empty means not measured, not average. Click a cell to score it.
        </p>
      </RollupSection>
      <RollupSection
        id="people-grid"
        open={gridOpen}
        onToggle={cards.toggle}
        title="Scores"
        titleClassName={CARD_TITLE}
        bodyClassName="overflow-x-auto px-3 pb-3"
      >
        <table className="text-[11px]">
          <thead>
            <tr>
              <th className="sticky left-0 bg-surface pr-3 text-left font-medium text-muted">Person</th>
              {axes.map(([a, l]) => (
                <th key={a} className="h-24 w-8 align-bottom font-normal text-muted">
                  <span className="inline-block origin-bottom-left translate-x-3 -rotate-45 whitespace-nowrap">{l}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {people.map((p) => {
              const cells = new Map(p.cells.map((c) => [c.axis, c]));
              return (
                <tr key={p.id}>
                  <th className="sticky left-0 bg-surface py-0.5 pr-3 text-left font-medium whitespace-nowrap">{p.name}</th>
                  {axes.map(([a, l]) => {
                    const c = cells.get(a);
                    if (!c) return <td key={a} className="p-0.5"><span className="block h-6 w-8" /></td>;
                    return (
                      <td key={a} className="p-0.5">
                        <button
                          type="button"
                          title={`${p.name} · ${l} · ${c.kind} · ${c.score ?? "not measured"}`}
                          onClick={() => { setEdit({ personId: p.id, axis: a, label: l, name: p.name }); const start = c.score == null ? "" : String(c.score); setVal(start); setScoreBase(start); }}
                          className={cn("block h-6 w-8 rounded-sm border font-mono tabular-nums", c.score == null ? "border-dashed border-border text-muted" : "border-transparent text-fg")}
                          style={heat(c.score)}
                        >
                          {c.score == null ? "·" : c.score}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </RollupSection>
      {edit ? (
        <RollupSection
          id="people-score"
          open={scoreOpen}
          onToggle={cards.toggle}
          title={`${edit.name} · ${edit.label}`}
          titleClassName="text-xs font-medium normal-case tracking-normal text-fg"
          headerClassName={scoreOpen || scoreDirty ? "px-3 pt-3" : "px-3 py-2"}
          dock={
            scoreOpen || scoreDirty ? (
              <form
                id={cardBodyId("people-score")}
                className="flex flex-wrap items-center gap-2 px-3 pb-3 text-xs"
                onSubmit={(e) => {
                  e.preventDefault();
                  const n = Number(val);
                  if (val !== "" && n >= 0 && n <= 10) save.mutate({ personId: edit.personId, axis: edit.axis, score: n });
                }}
              >
                {scoreOpen ? (
                  <input autoFocus aria-label="Score" type="number" min={0} max={10} step={0.5} value={val} onChange={(e) => setVal(e.target.value)} className="w-16 rounded-sm border border-border bg-bg px-1 py-0.5 font-mono" />
                ) : null}
                <StickySaveBar
                  edge="inline"
                  home="local"
                  dirty={val !== scoreBase}
                  pending={save.isPending}
                  valid={val !== "" && Number(val) >= 0 && Number(val) <= 10}
                  saveLabel="Save score"
                  discardLabel="Cancel"
                  error={save.error ? (save.error as Error).message : null}
                  onSave={() => {
                    const n = Number(val);
                    if (val !== "" && n >= 0 && n <= 10) save.mutate({ personId: edit.personId, axis: edit.axis, score: n });
                  }}
                  onDiscard={() => setEdit(null)}
                />
              </form>
            ) : null
          }
        />
      ) : null}
    </section>
  );
}
