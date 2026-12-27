import { MfaRecover } from "@/components/mfa-recover";
import { isMfaRequired } from "@/lib/auth/mfa-error";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { SaveStatus } from "@/components/save/save-status";
import { useAutoSave } from "@/components/save/use-auto-save";
import { cn } from "@/lib/cn";
import { useDiagnosticsWrite } from "@/components/diagnostics-mode";
import { PipelineTimeline } from "@/components/pipeline-timeline";
import { PipelineRunners } from "@/components/pipeline-runners";
import { getPipelineHosts, saveLxcLabel } from "@/lib/pipeline";
import type { PipelineHistory } from "@/lib/pipeline-history-core";
import { HOSTS_EMPTY_NOTE, ensureHosts, queryErrorMessage } from "@/lib/pipeline-query";
import { useShowNonCrokGuests } from "@/lib/guest-visibility-pref";
import type { LiveBoard } from "@/lib/pipeline-live-core";
import {
  LXC_ROLE_OPTIONS,
  buildHostChart,
  formatDeviceAxis,
  round1,
  type HostChart,
  type LabelRow,
  type LxcRole,
  type PipelineHosts,
  type Timeframe,
} from "@/lib/pipeline-core";

const PALETTE = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `var(--color-chart-${n})`);

type Segment = "timeline" | "hosts" | "names" | "runners";
/** The old Stages and Live tabs are one Timeline now; links that still name them land there. */
type SegmentInput = Segment | "stages" | "live";

function segmentFor(input: SegmentInput): Segment {
  return input === "stages" || input === "live" ? "timeline" : input;
}

export function PipelinePanel({
  preview,
  initialSegment = "timeline",
}: {
  preview?: {
    history?: PipelineHistory;
    live?: LiveBoard;
    nowMs?: number;
  };
  initialSegment?: SegmentInput;
} = {}) {
  const [segment, setSegment] = useState<Segment>(segmentFor(initialSegment));
  const [frame, setFrame] = useState<Timeframe>("day");
  const [ciHelpers, setCiHelpers] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [ready, setReady] = useState(Boolean(preview));
  useEffect(() => setReady(true), []);

  const [showNonCrok, setShowNonCrok] = useShowNonCrokGuests();
  const hosts = useQuery({
    queryKey: ["pipeline-hosts", frame, showNonCrok],
    queryFn: async () =>
      ensureHosts(
        await getPipelineHosts({
          data: { timeframe: frame, showNonMembers: showNonCrok || undefined },
        }),
        frame,
      ),
    enabled: segment === "hosts" || segment === "names",
    retry: false,
  });

  return (
    <div className="flex h-full min-h-0 flex-col gap-2" data-testid="pipeline-panel">
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <div role="tablist" className="flex gap-1 rounded-md border border-border p-0.5">
          {(
            [
              ["timeline", "Timeline"],
              ["hosts", "Hosts"],
              ["names", "Names"],
              ["runners", "Runners"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={segment === id}
              data-testid={`pipeline-segment-${id}`}
              onClick={() => setSegment(id)}
              className={cn(
                "h-8 rounded-sm px-3 text-sm",
                segment === id ? "bg-raised text-fg" : "text-muted",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {segment === "hosts" ? (
          <div className="flex gap-1 rounded-md border border-border p-0.5">
            {(["hour", "day", "week"] as const).map((item) => (
              <button
                key={item}
                type="button"
                data-testid={`pipeline-window-${item}`}
                onClick={() => setFrame(item)}
                className={cn(
                  "h-8 rounded-sm px-3 text-sm capitalize",
                  frame === item ? "bg-raised text-fg" : "text-muted",
                )}
              >
                {item}
              </button>
            ))}
          </div>
        ) : null}
        {segment === "hosts" ? (
          <button
            type="button"
            aria-pressed={ciHelpers}
            data-testid="pipeline-ci-helpers"
            onClick={() => setCiHelpers((on) => !on)}
            className={cn(
              "h-8 rounded-sm border px-3 text-sm",
              ciHelpers ? "border-border-strong bg-raised text-fg" : "border-border text-muted",
            )}
          >
            CI helpers
          </button>
        ) : null}
        {(segment === "hosts" || segment === "names") && hosts.data?.membership?.owner ? (
          <button
            type="button"
            role="switch"
            aria-checked={showNonCrok}
            data-testid="pipeline-show-non-crok"
            onClick={() => setShowNonCrok(!showNonCrok)}
            className={cn(
              "h-8 rounded-sm border px-3 text-sm",
              showNonCrok ? "border-warn/60 bg-warn/10 text-fg" : "border-border text-muted",
            )}
          >
            Show non-CROK guests: {showNonCrok ? "on" : "off"}
          </button>
        ) : null}
        {(segment === "hosts" || segment === "names") && hosts.data?.membership?.notice ? (
          <span data-testid="pipeline-membership-notice" className="text-xs text-muted">
            {hosts.data.membership.notice}
          </span>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {segment === "timeline" ? (
          <PipelineTimeline
            preview={
              preview?.history || preview?.live
                ? { history: preview.history, live: preview.live, nowMs: preview.nowMs }
                : undefined
            }
          />
        ) : null}
        {segment === "runners" ? <PipelineRunners preview={preview?.live} /> : null}
        {segment === "hosts" ? (
          <Hosts
            data={hosts.data}
            pending={hosts.isPending}
            error={hosts.error}
            ciHelpers={ciHelpers}
            showHidden={showHidden}
            onShowHidden={setShowHidden}
            ready={ready}
          />
        ) : null}
        {segment === "names" ? (
          <Names data={hosts.data} pending={hosts.isPending} error={hosts.error} />
        ) : null}
      </div>
    </div>
  );
}

function notice(error: unknown): string {
  return queryErrorMessage(error);
}

function Hosts({
  data,
  pending,
  error,
  ciHelpers,
  showHidden,
  onShowHidden,
  ready,
}: {
  data: PipelineHosts | undefined;
  pending: boolean;
  error: unknown;
  ciHelpers: boolean;
  showHidden: boolean;
  onShowHidden: (on: boolean) => void;
  ready: boolean;
}) {
  const chart = useMemo(() => {
    if (!data) return null;
    const containers = ciHelpers
      ? data.containers.filter((row) => row.role === "ci-runner")
      : data.containers;
    return buildHostChart({
      containers,
      nodes: data.nodes,
      markers: data.markers,
      timeframe: data.timeframe,
      includeHidden: showHidden,
    });
  }, [data, ciHelpers, showHidden]);
  if (pending && !data) return <p className="text-sm text-muted">Reading the hosts…</p>;
  if (isMfaRequired(error)) return <MfaRecover />;
  if (error) return <p className="text-sm text-danger">{notice(error)}</p>;
  if (!data || !chart) return null;
  const colors = colorMap(chart);
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-sm">
        <div>
          {data.note ? <p className="text-muted">{data.note}</p> : null}
          <p>
            CI pool {round1(dataPool(chart).usedCores)} of {round1(dataPool(chart).cores)} cores ·{" "}
            {round1(dataPool(chart).usedMemGb)} of {round1(dataPool(chart).memGb)} GB
          </p>
          <p className="text-xs text-muted">
            {chart.nodes
              .map(
                (node) =>
                  `${node.node} runners ${round1(node.runnerCores)} of ${round1(node.cores)} cores · ${round1(node.runnerMemGb)} of ${round1(node.memGb)} GB`,
              )
              .join("  ·  ")}
          </p>
        </div>
        <button
          type="button"
          aria-pressed={showHidden}
          onClick={() => onShowHidden(!showHidden)}
          className={cn(
            "h-8 rounded-sm border border-border px-3 text-sm",
            showHidden ? "bg-raised text-fg" : "text-muted",
          )}
        >
          Show other
        </button>
      </div>
      {chart.cpuRows.length < 2 ? (
        <p className="text-sm text-muted" data-testid="pipeline-hosts-empty">
          {HOSTS_EMPTY_NOTE}
        </p>
      ) : (
        <div className="grid min-h-0 flex-1 gap-2">
          <ChartCard
            title="CPU, cores"
            rows={chart.cpuRows}
            chart={chart}
            colors={colors}
            ready={ready}
          />
          <ChartCard
            title="Memory, GB"
            rows={chart.memRows}
            chart={chart}
            colors={colors}
            ready={ready}
          />
        </div>
      )}
    </div>
  );
}

function dataPool(chart: HostChart) {
  return chart.pool;
}

function colorMap(chart: HostChart): Record<string, string> {
  const map: Record<string, string> = {};
  chart.containers.forEach((row, index) => {
    map[row.key] = PALETTE[index % PALETTE.length]!;
  });
  chart.nodeKeys.forEach((key) => {
    map[key] = "var(--color-fg)";
  });
  return map;
}

function ChartCard({
  title,
  rows,
  chart,
  colors,
  ready,
}: {
  title: string;
  rows: Record<string, number | null>[];
  chart: HostChart;
  colors: Record<string, string>;
  ready: boolean;
}) {
  return (
    <section className="flex min-h-0 flex-1 flex-col rounded-xl border border-border bg-surface p-2">
      <h2 className="shrink-0 text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
        {title}
      </h2>
      <div className="min-h-[8rem] flex-1">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} margin={{ top: 8, right: 28, bottom: 4, left: 0 }}>
            <CartesianGrid stroke="var(--color-border)" vertical={false} />
            <XAxis
              dataKey="t"
              type="number"
              scale="time"
              domain={["dataMin", "dataMax"]}
              padding={{ left: 12, right: 36 }}
              stroke="var(--color-border)"
              tick={(tickProps: AxisTick) => <TimeTick {...tickProps} ready={ready} />}
            />
            <YAxis stroke="var(--color-muted)" fontSize={11} width={40} />
            <Tooltip
              contentStyle={{
                background: "var(--color-surface)",
                border: "1px solid var(--color-border)",
                color: "var(--color-fg)",
                fontSize: 12,
              }}
              labelStyle={{ color: "var(--color-fg)" }}
              itemStyle={{ color: "var(--color-fg)" }}
              labelFormatter={(value) => (ready ? formatDeviceAxis(Number(value)) : "")}
            />
            <Legend
              wrapperStyle={{ fontSize: 12 }}
              formatter={(value) => (
                <span style={{ color: "var(--color-fg)" }}>{String(value)}</span>
              )}
            />
            {chart.containers.map((row) => (
              <Area
                key={row.key}
                dataKey={row.key}
                name={seriesName(row)}
                stackId="use"
                stroke={colors[row.key]}
                fill={colors[row.key]}
                fillOpacity={0.35}
                connectNulls={false}
                isAnimationActive={false}
              />
            ))}
            {chart.nodeKeys.map((key) => (
              <Line
                key={key}
                dataKey={key}
                name={key.slice(2)}
                stroke={colors[key]}
                dot={false}
                strokeWidth={1.5}
                connectNulls={false}
                isAnimationActive={false}
              />
            ))}
            {chart.markers.map((mark) => (
              <ReferenceLine
                key={`${mark.t}-${mark.label}`}
                x={mark.t}
                stroke="var(--color-warn)"
                strokeDasharray="3 3"
              />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

type AxisTick = {
  x?: number;
  y?: number;
  payload?: { value?: number | string };
  index?: number;
  visibleTicksCount?: number;
};

function TimeTick({
  x = 0,
  y = 0,
  payload,
  index = 0,
  visibleTicksCount = 0,
  ready,
}: AxisTick & { ready: boolean }) {
  const last = visibleTicksCount > 0 && index >= visibleTicksCount - 1;
  const anchor = index <= 0 ? "start" : last ? "end" : "middle";
  const label = ready && payload?.value != null ? formatDeviceAxis(Number(payload.value)) : "";
  return (
    <text x={x} y={y + 12} textAnchor={anchor} fill="var(--color-muted)" fontSize={11}>
      {label}
    </text>
  );
}

function seriesName(row: { name: string; node: string; vmid: number; member?: boolean }): string {
  return `${row.name} · ${row.node}${row.member === false ? " · non-CROK" : ""}`;
}

function Names({
  data,
  pending,
  error,
}: {
  data: PipelineHosts | undefined;
  pending: boolean;
  error: unknown;
}) {
  const qc = useQueryClient();
  if (pending && !data) return <p className="text-sm text-muted">Reading containers…</p>;
  if (isMfaRequired(error)) return <MfaRecover />;
  if (error) return <p className="text-sm text-danger">{notice(error)}</p>;
  if (!data) return null;
  if (!data.labels.length) {
    return <p className="text-sm text-muted">{data.note || "No containers discovered yet."}</p>;
  }
  const save = async (row: LabelRow) => {
    await saveLxcLabel({
      data: {
        node: row.node,
        vmid: row.vmid,
        displayName: row.displayName,
        role: row.role,
        hidden: row.hidden,
      },
    });
    await qc.invalidateQueries({ queryKey: ["pipeline-hosts"] });
  };
  return (
    <div className="min-w-0 overflow-x-auto rounded-xl border border-border bg-surface">
      <table className="w-full min-w-[36rem] border-collapse text-sm">
        <thead>
          <tr className="border-b border-border text-left text-[10px] uppercase tracking-[0.14em] text-muted">
            <th className="px-3 py-2 font-medium">CT</th>
            <th className="px-3 py-2 font-medium">Name</th>
            <th className="px-3 py-2 font-medium">Role</th>
            <th className="px-3 py-2 font-medium">Hide</th>
          </tr>
        </thead>
        <tbody>
          {data.labels.map((row) => (
            <NameRow key={`${row.node}:${row.vmid}`} row={row} onSave={save} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function NameRow({ row, onSave }: { row: LabelRow; onSave: (row: LabelRow) => Promise<unknown> }) {
  const canWrite = useDiagnosticsWrite();
  const [name, setName] = useState(row.displayName);
  const [role, setRole] = useState<LxcRole>(row.role);
  const [hidden, setHidden] = useState(row.hidden);
  useEffect(() => setName(row.displayName), [row.displayName]);
  useEffect(() => setRole(row.role), [row.role]);
  useEffect(() => setHidden(row.hidden), [row.hidden]);
  const nameSave = useAutoSave({
    value: name,
    saved: row.displayName,
    mode: "text",
    onSave: (next) => onSave({ ...row, displayName: next, role, hidden }),
  });
  const roleSave = useAutoSave({
    value: role,
    saved: row.role,
    mode: "instant",
    onSave: (next) => onSave({ ...row, displayName: name, role: next, hidden }),
  });
  const hideSave = useAutoSave({
    value: hidden,
    saved: row.hidden,
    mode: "instant",
    onSave: (next) => onSave({ ...row, displayName: name, role, hidden: next }),
  });
  const roleLabel = LXC_ROLE_OPTIONS.find((option) => option.id === row.role)?.label ?? "—";
  if (!canWrite) {
    return (
      <tr className="border-b border-border">
        <td className="px-3 py-2 align-top">
          <span className="font-mono">{row.vmid}</span>
          <span className="block text-xs text-muted">
            {row.node}
            {row.hint ? ` · ${row.hint}` : ""}
            {row.member === false ? (
              <span className="font-semibold text-warn"> · non-CROK</span>
            ) : null}
          </span>
        </td>
        <td className="px-3 py-2 align-top">{row.displayName || "—"}</td>
        <td className="px-3 py-2 align-top">{roleLabel}</td>
        <td className="px-3 py-2 align-top">{row.hidden ? "Hidden" : "Shown"}</td>
      </tr>
    );
  }
  return (
    <tr className="border-b border-border">
      <td className="px-3 py-2 align-top">
        <span className="font-mono">{row.vmid}</span>
        <span className="block text-xs text-muted">
          {row.node}
          {row.hint ? ` · ${row.hint}` : ""}
          {row.member === false ? (
            <span className="font-semibold text-warn"> · non-CROK</span>
          ) : null}
        </span>
      </td>
      <td className="px-3 py-2 align-top">
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          onBlur={nameSave.onBlur}
          className="h-8 w-[12rem] max-w-full rounded-sm border border-border bg-bg px-2 text-sm"
          aria-label={`Name for ${row.vmid}`}
        />
        <SaveStatus status={nameSave.status} onRetry={nameSave.retry} />
      </td>
      <td className="px-3 py-2 align-top">
        <select
          value={role}
          onChange={(event) => setRole(event.target.value as LxcRole)}
          className="h-8 rounded-sm border border-border bg-bg px-2 text-sm"
          aria-label={`Role for ${row.vmid}`}
        >
          {LXC_ROLE_OPTIONS.map((option) => (
            <option key={option.id || "none"} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
        <SaveStatus status={roleSave.status} onRetry={roleSave.retry} />
      </td>
      <td className="px-3 py-2 align-top">
        <input
          type="checkbox"
          checked={hidden}
          onChange={(event) => setHidden(event.target.checked)}
          aria-label={`Hide ${row.vmid}`}
        />
        <SaveStatus status={hideSave.status} onRetry={hideSave.retry} />
      </td>
    </tr>
  );
}
