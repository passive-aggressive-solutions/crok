import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { MfaRecover } from "@/components/mfa-recover";
import { LiveMark, PipelineLive } from "@/components/pipeline-live";
import { usePipelineLive } from "@/components/use-pipeline-live";
import { isMfaRequired } from "@/lib/auth/mfa-error";
import { cn } from "@/lib/cn";
import { formatDeviceStamp } from "@/lib/deploys-core";
import { getPipelineHistory } from "@/lib/pipeline";
import {
  LANE_ORDER,
  formatDeviceAxis,
  formatStageSpan,
  sameSha,
  type PostDeployBackupStatus,
  type StageBar,
  type StageLane,
} from "@/lib/pipeline-core";
import {
  BAND_LABEL,
  HISTORY_RANGES,
  PATTERN_EXCLUDED,
  RANGE_LABEL,
  RANGE_SPAN_MS,
  backToLive,
  barsInWindow,
  currentWindow,
  ensureHistory,
  fetchUntil,
  formatMs,
  hasOpenBar,
  laneDurationMs,
  liveProgress,
  liveSignature,
  mergeLive,
  packLaneBars,
  panViewport,
  patternBand,
  patternMedians,
  progressLabel,
  setRange,
  sortSummary,
  stageSummary,
  viewportFor,
  windowTicks,
  zoomToRun,
  type HistoryRange,
  type HistoryRun,
  type PatternBand,
  type PipelineHistory,
  type StageSummaryRow,
  type SummarySortKey,
  type Viewport,
} from "@/lib/pipeline-history-core";
import type { LiveBoard } from "@/lib/pipeline-live-core";
import { queryErrorMessage } from "@/lib/pipeline-query";

/** Lanes that only appear when something was reported for them. */
const OPTIONAL_LANES = new Set<StageLane>([
  "coder",
  "rollback",
  "wait-merge",
  "staging-checks",
  "prod-checks",
  "banner",
]);

const BAND_FILL: Record<PatternBand, string> = {
  normal: "var(--color-chart-1)",
  slower: "var(--color-warn)",
  "much-slower": "var(--color-danger)",
};

function stageToken(status: string): string {
  if (status === "ok") return "ok";
  if (status === "failed" || status === "rolled_back") return "failed";
  if (status === "running") return "running";
  if (status === "skipped") return "skipped";
  return "unknown";
}

type Item = StageBar & { run: HistoryRun; drawKey: string };

/**
 * Pipeline > Timeline. One chart for Live and history: stage lanes down the side, time across.
 * The right edge is now while following (Live); a running stage grows there with its %.
 * Pan back or pick Day, Week or 30d to read history; Patterns colors stages that ran slow.
 * The Live stream drives refreshes; nothing polls the server on a timer.
 */
export function PipelineTimeline({
  preview,
  initialRange = "live",
}: {
  preview?: {
    history?: PipelineHistory;
    live?: LiveBoard;
    nowMs?: number;
    patterns?: boolean;
    focusSha?: string;
    view?: Partial<Viewport>;
    showChanges?: boolean;
  };
  initialRange?: HistoryRange;
} = {}) {
  const { board, phase } = usePipelineLive(preview?.live);
  const fixedNow = preview?.nowMs;
  const [ready, setReady] = useState(Boolean(preview));
  useEffect(() => setReady(true), []);
  const [clock, setClock] = useState(fixedNow ?? 0);
  const [view, setView] = useState<Viewport>(() => ({
    ...viewportFor(initialRange, fixedNow ?? 0),
    ...preview?.view,
  }));
  const [patterns, setPatterns] = useState(preview?.patterns ?? false);
  const [focusSha, setFocusSha] = useState(preview?.focusSha ?? "");
  const [sort, setSort] = useState<{ key: SummarySortKey; dir: "asc" | "desc" }>({
    key: "slowCount",
    dir: "desc",
  });
  const now = fixedNow ?? clock;
  const until = now ? fetchUntil(view, now) : null;
  const history = useQuery({
    queryKey: ["pipeline-history", view.range, until],
    queryFn: async () =>
      ensureHistory(
        await getPipelineHistory({ data: { range: view.range, until: until ?? undefined } }),
        view.range,
      ),
    enabled: !preview?.history && ready,
    retry: false,
    placeholderData: (previous) => previous,
  });
  const data = preview?.history ?? history.data;
  const runs = useMemo(() => mergeLive(data?.runs ?? [], board), [data, board]);
  const open = hasOpenBar(runs);

  // The clock that moves the Live edge and grows open bars. Fast only while something runs.
  useEffect(() => {
    if (fixedNow != null) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), open ? 1000 : 15000);
    return () => clearInterval(timer);
  }, [fixedNow, open]);

  // History is re-read when the Live stream reports something, not on a timer.
  const queryClient = useQueryClient();
  const signature = liveSignature(board);
  const seen = useRef<string | null>(null);
  const fromPreview = Boolean(preview?.history);
  useEffect(() => {
    if (fromPreview) return;
    if (seen.current === null) {
      seen.current = signature;
      return;
    }
    if (seen.current === signature) return;
    seen.current = signature;
    void queryClient.invalidateQueries({ queryKey: ["pipeline-history"] });
  }, [signature, fromPreview, queryClient]);

  const win = currentWindow(view, now);
  const visible = useMemo(
    () => runs.filter((run) => barsInWindow(run.bars, win.start, win.end, now).length > 0),
    [runs, win.start, win.end, now],
  );
  const baseline = useMemo(() => data?.baseline ?? [], [data]);
  const medians = useMemo(() => patternMedians(visible, baseline), [visible, baseline]);
  const summary = useMemo(
    () => sortSummary(stageSummary(visible, baseline), sort.key, sort.dir),
    [visible, baseline, sort],
  );
  const focus = focusSha ? runs.find((run) => sameSha(run.sha, focusSha)) : undefined;

  const focusRun = (sha: string) => {
    setFocusSha(sha);
    const run = runs.find((item) => sameSha(item.sha, sha));
    if (run) setView((current) => zoomToRun(current, run, now || Date.now()));
  };

  if (!preview?.history && history.isPending && !data && ready) {
    return <p className="text-sm text-muted">Reading the pipeline…</p>;
  }
  const error = preview?.history ? null : history.error;
  if (isMfaRequired(error)) return <MfaRecover />;
  if (error) return <p className="text-sm text-danger">{queryErrorMessage(error)}</p>;

  const step = view.span / 2;
  return (
    <div className="flex h-full min-h-0 flex-col gap-2" data-testid="pipeline-timeline">
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <div
          role="group"
          aria-label="Range"
          className="flex gap-1 rounded-md border border-border p-0.5"
        >
          {HISTORY_RANGES.map((range) => (
            <button
              key={range}
              type="button"
              aria-pressed={view.range === range && Math.abs(view.span - RANGE_SPAN_MS[range]) < 1}
              data-testid={"pipeline-range-" + range}
              onClick={() => {
                if (range === "live") setFocusSha("");
                setView((current) => setRange(current, range, now || Date.now()));
              }}
              className={cn(
                "h-8 rounded-sm px-3 text-sm",
                view.range === range ? "bg-raised text-fg" : "text-muted",
              )}
            >
              {RANGE_LABEL[range]}
            </button>
          ))}
        </div>
        <div className="flex gap-1">
          <button
            type="button"
            aria-label="Earlier"
            title="Earlier"
            data-testid="pipeline-pan-back"
            onClick={() => setView((current) => panViewport(current, -step, now || Date.now()))}
            className="h-8 rounded-sm border border-border px-2 text-sm"
          >
            <ChevronLeft className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            aria-label="Later"
            title="Later"
            data-testid="pipeline-pan-forward"
            disabled={view.following}
            onClick={() => setView((current) => panViewport(current, step, now || Date.now()))}
            className="h-8 rounded-sm border border-border px-2 text-sm disabled:opacity-40"
          >
            <ChevronRight className="size-4" aria-hidden />
          </button>
        </div>
        {view.following ? (
          <span className="text-xs text-muted" data-testid="pipeline-following">
            Following now
          </span>
        ) : (
          <button
            type="button"
            data-testid="pipeline-back-to-live"
            onClick={() => {
              setFocusSha("");
              setView((current) => backToLive(current, now || Date.now()));
            }}
            className="h-8 rounded-sm border border-border-strong bg-raised px-3 text-sm text-fg"
          >
            Back to live
          </button>
        )}
        <button
          type="button"
          role="switch"
          aria-checked={patterns}
          data-testid="pipeline-patterns"
          onClick={() => setPatterns((on) => !on)}
          className={cn(
            "h-8 rounded-sm border px-3 text-sm",
            patterns ? "border-border-strong bg-raised text-fg" : "border-border text-muted",
          )}
        >
          Patterns: {patterns ? "on" : "off"}
        </button>
        <label className="flex items-center gap-1 text-xs text-muted">
          Change
          <select
            data-testid="pipeline-zoom-change"
            value={focus ? focus.sha : ""}
            onChange={(event) => {
              if (event.target.value) focusRun(event.target.value);
              else setFocusSha("");
            }}
            className="h-8 max-w-[16rem] rounded-sm border border-border bg-bg px-2 text-sm text-fg"
          >
            <option value="">All changes</option>
            {runs.map((run) => (
              <option key={run.sha} value={run.sha}>
                {(run.shortSha || run.sha.slice(0, 7)) + (run.title ? " · " + run.title : "")}
              </option>
            ))}
          </select>
        </label>
        {focus ? (
          <p className="text-sm" data-testid="pipeline-focus-lead">
            <span className="text-muted">Lead time </span>
            <span className="font-medium">{focus.leadLabel}</span>
          </p>
        ) : null}
        <span className="ml-auto">
          <LiveMark phase={phase} />
        </span>
      </div>
      {data?.forgejoNote || data?.historyNote ? (
        <p className="shrink-0 text-xs text-muted">
          {[data.forgejoNote, data.historyNote].filter(Boolean).join(" · ")}
        </p>
      ) : null}
      <div className="min-h-[16rem] flex-1 overflow-auto rounded-xl border border-border bg-surface p-2">
        {ready && now ? (
          <TimelineChart
            runs={runs}
            win={win}
            now={now}
            ready={ready}
            patterns={patterns}
            medians={medians}
            baseline={new Map(baseline.map((row) => [row.lane, row.medianMs]))}
            focus={focus}
            onFocus={(sha) =>
              setFocusSha((current) => (current && sameSha(current, sha) ? "" : sha))
            }
            onPan={(delta) => setView((current) => panViewport(current, delta, now))}
            following={view.following}
          />
        ) : (
          <p className="text-sm text-muted">Reading the clock…</p>
        )}
      </div>
      <Legend patterns={patterns} />
      <div className="grid min-h-0 shrink-0 gap-2 lg:h-[38%] lg:grid-cols-2">
        <StageSummaryTable
          rows={summary}
          sort={sort}
          onSort={(key) =>
            setSort((current) =>
              current.key === key
                ? { key, dir: current.dir === "asc" ? "desc" : "asc" }
                : { key, dir: key === "lane" ? "asc" : "desc" },
            )
          }
          runs={runs}
          onFocus={focusRun}
        />
        {preview?.showChanges === false ? null : (
          <div className="min-h-0 overflow-y-auto" data-testid="pipeline-timeline-changes">
            <PipelineLive compact feed={{ board, phase }} onOpenHistory={focusRun} />
          </div>
        )}
      </div>
    </div>
  );
}

function Legend({ patterns }: { patterns: boolean }) {
  return (
    <div className="shrink-0 space-y-0.5 text-[11px] text-muted" data-testid="pipeline-legend">
      <p>
        Solid bars are work, drawn from real start and end times. Blank space means nothing was
        running. A dashed outline is idle time spent waiting for the merge word. A running stage
        grows at the Live edge; “est.” means its % is time so far against that stage’s usual
        (median) time, capped at 99% until the real end arrives.
      </p>
      {patterns ? (
        <p
          className="flex flex-wrap items-center gap-x-3 gap-y-0.5"
          data-testid="pipeline-patterns-legend"
        >
          <span>Patterns, against each stage’s median:</span>
          {(["normal", "slower", "much-slower"] as const).map((band) => (
            <span key={band} className="inline-flex items-center gap-1">
              <svg width="14" height="10" aria-hidden>
                <rect width="14" height="10" rx="2" fill={BAND_FILL[band]} />
              </svg>
              {BAND_LABEL[band]}
            </span>
          ))}
        </p>
      ) : null}
    </div>
  );
}

function TimelineChart({
  runs,
  win,
  now,
  ready,
  patterns,
  medians,
  baseline,
  focus,
  onFocus,
  onPan,
  following,
}: {
  runs: HistoryRun[];
  win: { start: number; end: number };
  now: number;
  ready: boolean;
  patterns: boolean;
  medians: Map<StageLane, number>;
  baseline: Map<StageLane, number | null>;
  focus: HistoryRun | undefined;
  onFocus: (sha: string) => void;
  onPan: (deltaMs: number) => void;
  following: boolean;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const drag = useRef<{ x: number; moved: boolean } | null>(null);
  const labelW = 148;
  const width = 960;
  const right = width - 4;
  const plot = right - labelW;
  const span = Math.max(win.end - win.start, 60_000);
  const xAt = (t: number) => labelW + ((t - win.start) / span) * plot;
  const items: Item[] = runs.flatMap((run) =>
    barsInWindow(run.bars, win.start, win.end, now).map((bar) => ({
      ...bar,
      run,
      drawKey: run.sha + ":" + bar.key,
    })),
  );
  const lanes = LANE_ORDER.filter(
    (lane) => !OPTIONAL_LANES.has(lane.id) || items.some((item) => item.lane === lane.id),
  );
  // The post-deploy backup row speaks for one change: the one picked, else the newest prod install in view.
  const installEnd = (run: HistoryRun): number | null => {
    const ends = run.bars
      .filter((bar) => bar.lane === "prod-install" && bar.end)
      .map((bar) => Date.parse(bar.end as string))
      .filter(Number.isFinite);
    return ends.length ? Math.min(...ends) : null;
  };
  const backupRun =
    focus ??
    runs
      .filter((run) => {
        const at = installEnd(run);
        return at != null && at >= win.start && at <= win.end;
      })
      .sort((a, b) => (installEnd(b) ?? 0) - (installEnd(a) ?? 0))[0];
  const backupStatus = backupRun && backupRun.backup.state !== "none" ? backupRun.backup : null;
  const backupDrawn =
    backupStatus?.state === "backed-up" &&
    Date.parse(backupStatus.at) >= win.start &&
    Date.parse(backupStatus.at) <= win.end;
  let y = 30;
  const blocks = lanes.map((lane) => {
    const rows = packLaneBars(
      items.filter((item) => item.lane === lane.id),
      now,
    );
    const height = Math.max(rows.length, 1) * 22 + 6;
    const top = y;
    y += height;
    return { ...lane, rows, top, height };
  });
  const svgH = y + 76;
  const nowX = now >= win.start && now <= win.end + 1000 ? xAt(Math.min(now, win.end)) : null;
  const backupAt = backupRun ? (installEnd(backupRun) ?? win.start) : win.start;
  const backupX = xAt(Math.max(win.start, Math.min(backupAt, win.end)));

  const onPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    drag.current = { x: event.clientX, moved: false };
  };
  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const state = drag.current;
    const box = svgRef.current?.getBoundingClientRect();
    if (!state || !box || !box.width) return;
    const dx = event.clientX - state.x;
    if (Math.abs(dx) < 3) return;
    state.moved = true;
    state.x = event.clientX;
    // Dragging right looks back in time.
    onPan(-((dx * (width / box.width)) / plot) * span);
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  return (
    <svg
      ref={svgRef}
      viewBox={"0 0 " + width + " " + svgH}
      className="h-full min-h-[16rem] w-full touch-pan-y select-none overflow-visible"
      role="group"
      aria-label="Stage timeline, live and history"
      data-following={following ? "yes" : "no"}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={onPointerUp}
    >
      {windowTicks(win.start, win.end, 5).map(({ part, t }) => {
        const anchor = part === 0 ? "start" : part === 1 ? "end" : "middle";
        return (
          <g key={part}>
            <line
              x1={labelW + plot * part}
              x2={labelW + plot * part}
              y1={22}
              y2={y}
              stroke="var(--color-border)"
              strokeWidth={0.5}
            />
            <text
              x={labelW + plot * part}
              y={16}
              textAnchor={anchor}
              fill="var(--color-muted)"
              fontSize="11"
            >
              {ready ? formatDeviceAxis(t) : ""}
            </text>
          </g>
        );
      })}
      {blocks.map((lane) => (
        <g key={lane.id}>
          <text x={0} y={lane.top + 16} fill="var(--color-fg)" fontSize="12">
            {lane.label}
          </text>
          {lane.id === "post-backup" && backupStatus && !backupDrawn ? (
            <BackupStatus
              status={backupStatus}
              x={backupX}
              right={right}
              y={lane.top + 16}
              ready={ready}
            />
          ) : null}
          {lane.rows.map((row, rowIndex) =>
            row.map((bar, index) => (
              <Bar
                key={bar.drawKey}
                bar={bar}
                next={row[index + 1]}
                rowTop={lane.top + 4 + rowIndex * 22}
                xAt={xAt}
                win={win}
                now={now}
                ready={ready}
                labelW={labelW}
                width={width}
                right={right}
                svgH={svgH}
                patterns={patterns}
                medians={medians}
                baseline={baseline}
                dim={Boolean(focus) && !sameSha(bar.run.sha, focus?.sha ?? "")}
                onFocus={onFocus}
              />
            )),
          )}
        </g>
      ))}
      {nowX != null ? (
        <g data-testid="pipeline-live-edge">
          <line
            x1={nowX}
            x2={nowX}
            y1={22}
            y2={y}
            stroke="var(--color-primary)"
            strokeWidth={1.5}
          />
          <text
            x={nowX - 3}
            y={y + 14}
            textAnchor="end"
            fill="var(--color-fg)"
            fontSize="11"
            fontWeight="600"
          >
            Live
          </text>
        </g>
      ) : null}
    </svg>
  );
}

function Bar({
  bar,
  next,
  rowTop,
  xAt,
  win,
  now,
  ready,
  labelW,
  width,
  right,
  svgH,
  patterns,
  medians,
  baseline,
  dim,
  onFocus,
}: {
  bar: Item;
  next: Item | undefined;
  rowTop: number;
  xAt: (t: number) => number;
  win: { start: number; end: number };
  now: number;
  ready: boolean;
  labelW: number;
  width: number;
  right: number;
  svgH: number;
  patterns: boolean;
  medians: Map<StageLane, number>;
  baseline: Map<StageLane, number | null>;
  dim: boolean;
  onFocus: (sha: string) => void;
}) {
  const startMs = Date.parse(bar.start);
  const open = bar.end === null;
  const endMs = open ? now : Date.parse(bar.end as string);
  const idle = bar.kind === "idle";
  const x = xAt(Math.max(startMs, win.start));
  const end = xAt(Math.min(Math.max(endMs, startMs), win.end));
  const limit = next ? xAt(Date.parse(next.start)) - 4 : right;
  const counted = !idle && !PATTERN_EXCLUDED.has(bar.lane);
  const laneMs = counted ? laneDurationMs(bar.run.bars, bar.lane) : null;
  const median = medians.get(bar.lane) ?? null;
  const band = patterns && counted ? patternBand(laneMs, median) : null;
  const ratio = band && laneMs != null && median ? laneMs / median : null;
  // A colored band needs a few pixels to be seen on a week or 30-day scale.
  const w = Math.max(band ? 6 : 3, end - x);
  const progress =
    open && bar.status === "running" && counted
      ? liveProgress({ startMs, endMs: null, nowMs: now, medianMs: baseline.get(bar.lane) ?? null })
      : open && bar.status === "running"
        ? liveProgress({ startMs, endMs: null, nowMs: now, medianMs: null })
        : null;
  const token = stageToken(bar.status);
  const fill = idle ? "none" : band ? BAND_FILL[band] : "var(--color-stage-" + token + ")";
  const ink = band ? "var(--color-stage-ok-ink)" : "var(--color-stage-" + token + "-ink)";
  const spanLabel = formatStageSpan(bar.start, new Date(endMs).toISOString());
  const finishedLive = !open && bar.run.active && !idle && counted;
  const words = progress
    ? progressLabel(progress)
    : [
        finishedLive ? "100%" : "",
        spanLabel === "0 s" ? "" : spanLabel,
        ratio && band !== "normal" ? ratio.toFixed(1) + "×" : "",
      ]
        .filter(Boolean)
        .join(" · ");
  const identity =
    bar.lane === "ci" || bar.lane === "main-ci" || idle
      ? [bar.label, bar.runner].filter(Boolean).join(" · ")
      : "";
  const full = [identity, words].filter(Boolean).join(" · ") || bar.label;
  let inside = "";
  let beside = "";
  let before = "";
  if (fits(full, w)) inside = full;
  else if (words && fits(words, w)) inside = words;
  else if (fits(full, limit - (x + w))) beside = full;
  else if (words && fits(words, limit - (x + w))) beside = words;
  else if (progress && fits(words, x - labelW)) before = words;
  const tip = [
    (bar.run.shortSha || bar.run.sha.slice(0, 7)) +
      (bar.run.prNumber ? " · PR #" + bar.run.prNumber : "") +
      (bar.run.title ? " · " + bar.run.title : ""),
    bar.lane === "ci" || bar.lane === "main-ci"
      ? [bar.label, bar.runner].filter(Boolean).join(" · ")
      : bar.label,
    ready
      ? open
        ? formatDeviceStamp(bar.start) + " – still running"
        : formatDeviceStamp(bar.start) + " – " + formatDeviceStamp(bar.end)
      : "",
    spanLabel,
    progress
      ? progressLabel(progress) +
        (progress.kind === "estimate"
          ? " (time so far against the usual " + formatMs(baseline.get(bar.lane) ?? null) + ")"
          : progress.kind === "elapsed"
            ? " so far (no history for this stage yet)"
            : "")
      : "",
    band && median
      ? BAND_LABEL[band] + ": " + formatMs(laneMs) + " against a median of " + formatMs(median)
      : "",
    bar.run.stateWord ? "Change: " + bar.run.stateWord : "",
    bar.hint,
    bar.detail,
  ]
    .filter(Boolean)
    .join(". ");
  const tipW = 240;
  const tipX = Math.max(labelW, Math.min(x, width - tipW - 4));
  const tipY = Math.min(rowTop + 18, svgH - 74);
  return (
    <g
      className="pipeline-bar"
      tabIndex={0}
      role="img"
      aria-label={tip}
      opacity={dim ? 0.35 : 1}
      onClick={() => onFocus(bar.run.sha)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") onFocus(bar.run.sha);
      }}
    >
      <rect
        className="pipeline-bar-rect"
        x={x}
        y={rowTop}
        width={w}
        height={16}
        rx={3}
        fill={fill}
        data-status={bar.status}
        data-kind={idle ? "idle" : "stage"}
        data-band={band ?? undefined}
        data-progress={progress ? progress.kind : undefined}
        style={
          idle
            ? { stroke: "var(--color-muted)", strokeDasharray: "4 3", strokeWidth: 1 }
            : undefined
        }
      />
      {inside ? (
        <text x={x + 4} y={rowTop + 12} fill={idle ? "var(--color-muted)" : ink} fontSize="10">
          {inside}
        </text>
      ) : null}
      {beside ? (
        <text x={x + w + 4} y={rowTop + 12} fill="var(--color-fg)" fontSize="10">
          {beside}
        </text>
      ) : null}
      {before ? (
        <text x={x - 4} y={rowTop + 12} textAnchor="end" fill="var(--color-fg)" fontSize="10">
          {before}
        </text>
      ) : null}
      <foreignObject x={tipX} y={tipY} width={tipW} height={70} className="pipeline-tip">
        <div className="rounded-md border border-border bg-surface px-2 py-1 text-[11px] leading-snug text-fg">
          {tip}
        </div>
      </foreignObject>
    </g>
  );
}

function fits(text: string, width: number): boolean {
  return width >= text.length * 6.4 + 8;
}

const SORT_COLUMNS: { key: SummarySortKey; label: string; title: string }[] = [
  { key: "lane", label: "Stage", title: "Pipeline order" },
  { key: "runs", label: "Runs", title: "Finished runs in this range" },
  { key: "medianMs", label: "Median", title: "Middle duration in this range" },
  { key: "p90Ms", label: "p90", title: "9 in 10 runs were this fast or faster" },
  { key: "slowestMs", label: "Slowest", title: "Longest run in this range" },
  { key: "slowCount", label: "Slow runs", title: "Runs over 1.5× the stage median" },
  { key: "trend", label: "Trend", title: "Newer half of the runs against the older half" },
];

function StageSummaryTable({
  rows,
  sort,
  onSort,
  runs,
  onFocus,
}: {
  rows: StageSummaryRow[];
  sort: { key: SummarySortKey; dir: "asc" | "desc" };
  onSort: (key: SummarySortKey) => void;
  runs: HistoryRun[];
  onFocus: (sha: string) => void;
}) {
  return (
    <div
      className="min-h-0 overflow-auto rounded-xl border border-border bg-surface"
      data-testid="pipeline-stage-summary"
    >
      <h2 className="sticky top-0 border-b border-border bg-surface px-2 py-1.5 text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
        Stages in view
      </h2>
      {rows.length ? (
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-border text-left text-[10px] uppercase tracking-[0.12em] text-muted">
              {SORT_COLUMNS.map((column) => (
                <th
                  key={column.key}
                  className="px-2 py-1 font-medium"
                  aria-sort={
                    sort.key === column.key
                      ? sort.dir === "asc"
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    type="button"
                    title={column.title}
                    data-testid={"pipeline-summary-sort-" + column.key}
                    onClick={() => onSort(column.key)}
                    className={cn("uppercase", sort.key === column.key ? "text-fg" : "")}
                  >
                    {column.label}
                    {sort.key === column.key ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const slowRun = runs.find((run) => sameSha(run.sha, row.slowestSha));
              return (
                <tr key={row.lane} className="border-b border-border last:border-b-0">
                  <td className="px-2 py-1">{row.label}</td>
                  <td className="px-2 py-1 tabular-nums">{row.runs}</td>
                  <td className="px-2 py-1 tabular-nums">{formatMs(row.medianMs)}</td>
                  <td className="px-2 py-1 tabular-nums">{formatMs(row.p90Ms)}</td>
                  <td className="px-2 py-1 tabular-nums">
                    <button
                      type="button"
                      className="underline"
                      title="Zoom to this change"
                      onClick={() => onFocus(row.slowestSha)}
                    >
                      {formatMs(row.slowestMs)}
                    </button>
                    <span className="ml-1 font-mono text-[10px] text-muted">
                      {slowRun?.shortSha || row.slowestSha.slice(0, 7)}
                    </span>
                  </td>
                  <td
                    className={cn(
                      "px-2 py-1 tabular-nums",
                      row.slowCount ? "font-semibold text-warn" : "",
                    )}
                  >
                    {row.slowCount} of {row.runs}
                  </td>
                  <td className="px-2 py-1">{trendText(row)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className="px-2 py-2 text-xs text-muted">No finished stages in this range yet.</p>
      )}
    </div>
  );
}

function trendText(row: StageSummaryRow): string {
  if (row.trend === "n/a" || row.trendRatio == null) return "—";
  const ratio = row.trendRatio.toFixed(1) + "×";
  if (row.trend === "slower") return "↑ slower " + ratio;
  if (row.trend === "faster") return "↓ faster " + ratio;
  return "→ steady";
}

/**
 * Post-deploy backup row: "Not backed up" until the first dump after the prod install exists, then
 * "Backed up · <time>". Placed just after the prod install's end; if that leaves no room, the label
 * ends at the right edge. The backup never sets the time scale.
 */
function BackupStatus({
  status,
  x,
  right,
  y,
  ready,
}: {
  status: Exclude<PostDeployBackupStatus, { state: "none" }>;
  x: number;
  right: number;
  y: number;
  ready: boolean;
}) {
  const backed = status.state === "backed-up";
  const word = backed ? "Backed up" : "Not backed up";
  const stamp = backed && ready ? formatDeviceStamp(status.at) : "";
  const tail = stamp ? " · " + stamp : "";
  const full = word + tail;
  // Once a backup exists, a small arrow always sits at the right edge of this row.
  const edge = backed ? right - 18 : right;
  const fitsAfter = edge - (x + 6) >= full.length * 6.4 + 4;
  const tx = fitsAfter ? x + 6 : edge;
  const anchor = fitsAfter ? "start" : "end";
  const after = backed ? formatStageSpan(status.installedAt, status.at) : "";
  const arrowTip = backed
    ? "Backed up" +
      (stamp ? " · " + stamp : "") +
      (after ? " · " + after + " after prod install" : "") +
      ". The backup is outside this view."
    : "";
  const tip = backed
    ? "Backed up" + (stamp ? " · " + stamp : "") + ". First backup after the production install."
    : "Not backed up yet. No backup has been recorded since the production install (the nightly backup fills this in).";
  return (
    <g data-testid="pipeline-backup-status" data-state={status.state}>
      <g className="pipeline-bar" tabIndex={0} role="img" aria-label={tip}>
        <title>{tip}</title>
        <text
          x={tx}
          y={y}
          textAnchor={anchor}
          fontSize="12"
          fill={backed ? "var(--color-fg)" : "var(--color-muted)"}
        >
          {backed ? (
            <>
              <tspan fill="var(--color-ok)" fontWeight="600">
                {word}
              </tspan>
              <tspan fill="var(--color-fg)">{tail}</tspan>
            </>
          ) : (
            word
          )}
        </text>
      </g>
      {backed ? (
        <g
          className="pipeline-bar"
          tabIndex={0}
          role="img"
          aria-label={arrowTip}
          data-testid="pipeline-backup-later"
        >
          <title>{arrowTip}</title>
          <rect x={right - 16} y={y - 13} width={18} height={18} fill="transparent" />
          <text x={right} y={y} textAnchor="end" fontSize="13" fill="var(--color-ok)">
            →
          </text>
        </g>
      ) : null}
    </g>
  );
}
