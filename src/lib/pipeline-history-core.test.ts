import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildTimeline, type StageBar, type StageEvent } from "./pipeline-core.ts";
import {
  ESTIMATE_CAP,
  RANGE_SPAN_MS,
  backToLive,
  currentWindow,
  ensureHistory,
  fetchUntil,
  knownStageEvents,
  laneDurationMs,
  liveProgress,
  mergeLive,
  median,
  p90,
  packLaneBars,
  panViewport,
  patternBand,
  patternMedians,
  percentile,
  progressLabel,
  setRange,
  sortSummary,
  stageSummary,
  stageTrend,
  viewportFor,
  zoomToRun,
  type HistoryRun,
} from "./pipeline-history-core.ts";
import type { LiveBoard } from "./pipeline-live-core.ts";

const read = (path: string) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const MIN = 60_000;

function bar(over: Partial<StageBar> & Pick<StageBar, "lane" | "start" | "end">): StageBar {
  return {
    key: over.lane + "-" + over.start,
    label: over.lane,
    detail: "",
    runner: "",
    status: "ok",
    hint: "",
    ...over,
  };
}

function run(sha: string, bars: StageBar[]): HistoryRun {
  return {
    sha,
    shortSha: sha.slice(0, 7),
    title: "Synthetic " + sha.slice(0, 4),
    prNumber: null,
    bars,
    leadMinutes: null,
    leadLabel: "—",
    backup: { state: "none", installedAt: null, at: null },
  };
}

/** A run whose deb build took sec seconds, starting dayIndex days after T0. */
function debRun(sha: string, dayIndex: number, sec: number): HistoryRun {
  const start = dayIndex * 86_400;
  return run(sha, [bar({ lane: "deb", start: at(start), end: at(start + sec) })]);
}

describe("median and p90", () => {
  it("takes the middle value, or the mean of the middle two", () => {
    assert.equal(median([5, 1, 3]), 3);
    assert.equal(median([4, 1, 3, 2]), 2.5);
    assert.equal(median([]), null);
    assert.equal(median([7]), 7);
  });

  it("uses nearest rank for p90", () => {
    assert.equal(p90([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 9);
    assert.equal(p90([10, 1, 2]), 10);
    assert.equal(p90([7]), 7);
    assert.equal(p90([]), null);
    assert.equal(percentile([1, 2, 3, 4], 50), 2);
    assert.equal(percentile([1, 2, 3, 4], 100), 4);
  });
});

describe("live % estimate", () => {
  it("is elapsed time over the stage median, labelled est.", () => {
    const p = liveProgress({ startMs: T0, endMs: null, nowMs: T0 + MIN, medianMs: 2 * MIN });
    assert.deepEqual(p, { kind: "estimate", pct: 50 });
    assert.equal(progressLabel(p), "50% est.");
  });

  it("caps at 99% while the stage is still open, however long it runs", () => {
    const p = liveProgress({ startMs: T0, endMs: null, nowMs: T0 + 30 * MIN, medianMs: 2 * MIN });
    assert.deepEqual(p, { kind: "estimate", pct: ESTIMATE_CAP });
    assert.equal(ESTIMATE_CAP, 99);
  });

  it("snaps to a solid 100% only when the real end arrives", () => {
    const p = liveProgress({
      startMs: T0,
      endMs: T0 + MIN,
      nowMs: T0 + 5 * MIN,
      medianMs: 10 * MIN,
    });
    assert.deepEqual(p, { kind: "done", pct: 100 });
    assert.equal(progressLabel(p), "100%");
  });

  it("shows elapsed time and no % when the stage has no history", () => {
    const p = liveProgress({ startMs: T0, endMs: null, nowMs: T0 + 90_000, medianMs: null });
    assert.equal(p.kind, "elapsed");
    assert.doesNotMatch(progressLabel(p), /%/);
    assert.equal(
      liveProgress({ startMs: T0, endMs: null, nowMs: T0, medianMs: 0 }).kind,
      "elapsed",
    );
  });

  it("prefers a reported value, without est., and never claims 100% before the end", () => {
    const p = liveProgress({
      startMs: T0,
      endMs: null,
      nowMs: T0 + MIN,
      medianMs: MIN,
      reportedPct: 100,
    });
    assert.deepEqual(p, { kind: "reported", pct: 99 });
    assert.equal(progressLabel(p), "99%");
  });
});

describe("pattern bands", () => {
  it("splits at over 1.5x and over 2x the median", () => {
    assert.equal(patternBand(100, 100), "normal");
    assert.equal(patternBand(150, 100), "normal");
    assert.equal(patternBand(151, 100), "slower");
    assert.equal(patternBand(200, 100), "slower");
    assert.equal(patternBand(201, 100), "much-slower");
    assert.equal(patternBand(100, null), null);
    assert.equal(patternBand(null, 100), null);
    assert.equal(patternBand(100, 0), null);
  });

  it("compares with the runs in range, or the long-run median when range has too few", () => {
    const three = [
      debRun("a".repeat(40), 0, 60),
      debRun("b".repeat(40), 1, 60),
      debRun("c".repeat(40), 2, 90),
    ];
    assert.equal(patternMedians(three).get("deb"), 60_000);
    const one = [debRun("a".repeat(40), 0, 60)];
    const baseline = [{ lane: "deb" as const, medianMs: 120_000, p90Ms: 120_000, samples: 30 }];
    assert.equal(patternMedians(one, baseline).get("deb"), 120_000);
  });
});

describe("per-stage summary", () => {
  const runs = [
    debRun("1".repeat(40), 0, 60),
    debRun("2".repeat(40), 1, 60),
    debRun("3".repeat(40), 2, 60),
    debRun("4".repeat(40), 3, 200),
  ];

  it("gives median, p90, slowest, slow-run count and trend for each stage", () => {
    const [row] = stageSummary(runs);
    assert.ok(row);
    assert.equal(row.lane, "deb");
    assert.equal(row.runs, 4);
    assert.equal(row.medianMs, 60_000);
    assert.equal(row.p90Ms, 200_000);
    assert.equal(row.slowestMs, 200_000);
    assert.equal(row.slowestSha, "4".repeat(40));
    assert.equal(row.slowCount, 1);
    assert.equal(row.trend, "slower");
  });

  it("sorts by any column, missing values last", () => {
    const ci = run("9".repeat(40), [bar({ lane: "ci", start: at(0), end: at(30) })]);
    const rows = stageSummary([...runs, ci]);
    assert.deepEqual(
      sortSummary(rows, "slowCount", "desc").map((r) => r.lane),
      ["deb", "ci"],
    );
    assert.deepEqual(
      sortSummary(rows, "lane", "asc").map((r) => r.lane),
      ["ci", "deb"],
    );
    // ci has one run, so no trend: it sorts last both ways.
    assert.equal(sortSummary(rows, "trend", "asc").at(-1)?.lane, "ci");
    assert.equal(sortSummary(rows, "trend", "desc").at(-1)?.lane, "ci");
  });

  it("needs four runs for a trend", () => {
    assert.equal(stageTrend([1, 2, 3]).trend, "n/a");
    assert.equal(stageTrend([10, 10, 10, 10]).trend, "steady");
    assert.equal(stageTrend([20, 20, 10, 10]).trend, "faster");
  });

  it("measures parallel CI jobs once and skips open, failed or moment lanes", () => {
    const bars = [
      bar({ lane: "ci", start: at(0), end: at(100) }),
      bar({ lane: "ci", start: at(10), end: at(240) }),
    ];
    assert.equal(laneDurationMs(bars, "ci"), 240_000);
    assert.equal(
      laneDurationMs(
        [...bars, bar({ lane: "ci", start: at(5), end: null, status: "running" })],
        "ci",
      ),
      null,
    );
    assert.equal(
      laneDurationMs([bar({ lane: "deb", start: at(0), end: at(9), status: "failed" })], "deb"),
      null,
    );
    assert.equal(laneDurationMs([bar({ lane: "deb", start: at(0), end: at(0) })], "deb"), null);
  });
});

describe("follow live", () => {
  const now = T0;

  it("follows now: the right edge moves with the clock", () => {
    const view = viewportFor("live", now);
    assert.equal(view.following, true);
    assert.equal(view.span, RANGE_SPAN_MS.live);
    assert.deepEqual(currentWindow(view, now + MIN), {
      start: now + MIN - view.span,
      end: now + MIN,
    });
    assert.equal(fetchUntil(view, now), null);
  });

  it("stops following when panned back, and stays put as time passes", () => {
    const back = panViewport(viewportFor("day", now), -3_600_000, now);
    assert.equal(back.following, false);
    assert.equal(currentWindow(back, now + 10 * MIN).end, now - 3_600_000);
    assert.ok(fetchUntil(back, now + 10 * MIN));
  });

  it("Back to live resumes following; panning forward to now does too", () => {
    const back = panViewport(viewportFor("day", now), -3_600_000, now);
    const live = backToLive(back, now + MIN);
    assert.equal(live.following, true);
    assert.equal(currentWindow(live, now + 2 * MIN).end, now + 2 * MIN);
    assert.equal(panViewport(back, 2 * 3_600_000, now).following, true);
  });

  it("a preset keeps a panned view where it was looking; Live always follows", () => {
    const back = panViewport(viewportFor("day", now), -2 * 86_400_000, now);
    const week = setRange(back, "week", now);
    assert.equal(week.span, RANGE_SPAN_MS.week);
    assert.equal(week.following, true, "a week centered two and a half days back reaches now");
    const thirty = setRange(
      panViewport(viewportFor("week", now), -20 * 86_400_000, now),
      "day",
      now,
    );
    assert.equal(thirty.following, false);
    assert.equal(setRange(back, "live", now).following, true);
  });

  it("zooms to one change's own work, the backup left out", () => {
    const r = run("5".repeat(40), [
      bar({ lane: "ci", start: at(-7200), end: at(-6900) }),
      bar({ lane: "prod-install", start: at(-6000), end: at(-5940) }),
      bar({ lane: "post-backup", start: at(-60), end: at(-60) }),
    ]);
    const view = zoomToRun(viewportFor("live", now), r, now);
    assert.equal(view.following, false);
    const win = currentWindow(view, now);
    assert.ok(win.start <= T0 - 7200_000 && win.end >= T0 - 5940_000);
    assert.ok(win.end < T0 - 60_000, "the nightly backup does not stretch the zoom");
  });
});

describe("live stream on the history chart", () => {
  const sha = "abcdef1234567890abcdef1234567890abcdef12";
  const stage = (id: string, status: string, start: string | null, end: string | null) => ({
    id,
    label: id,
    group: "Ship",
    status,
    statusLabel: status,
    shape: "circle",
    connector: "solid",
    at: start,
    finishedAt: end,
    external: false,
    origin: "",
    originLabel: "",
    detail: "",
  });
  const board = (stages: unknown[]): LiveBoard =>
    ({
      changes: [
        {
          key: "k1",
          title: "Synthetic change",
          sha,
          historySha: sha,
          shortSha: "abcdef1",
          prNumber: 7,
          stateWord: "Running",
          active: true,
          updatedAt: at(0),
          stages,
        },
      ],
      counters: { lastDeployAt: null },
    }) as unknown as LiveBoard;

  it("draws a running step as an open bar from its real start, and skips unreported steps", () => {
    const merged = mergeLive(
      [],
      board([
        stage("deb", "running", at(0), null),
        stage("staging-dump", "waiting", null, null),
        stage("prod-install", "not-reported", null, null),
      ]),
    );
    assert.equal(merged.length, 1);
    assert.equal(merged[0]!.liveOnly, true);
    assert.deepEqual(
      merged[0]!.bars.map((b) => [b.lane, b.end, b.status]),
      [["deb", null, "running"]],
    );
  });

  it("draws a coder run as an open bar, and closes it when the job finishes", () => {
    const open = mergeLive([], board([stage("coder", "running", at(0), null)]));
    assert.equal(open.length, 1);
    assert.equal(open[0]!.liveOnly, true);
    assert.deepEqual(
      open[0]!.bars.map((b) => [b.lane, b.end, b.status]),
      [["coder", null, "running"]],
    );
    const done = mergeLive([], board([stage("coder", "passed", at(0), at(120))]));
    assert.deepEqual(
      done[0]!.bars.map((b) => [b.lane, b.end, b.status]),
      [["coder", at(120), "ok"]],
    );
  });

  it("never stretches a passed step with no finish time", () => {
    const merged = mergeLive([], board([stage("staging-install", "passed", at(0), null)]));
    const b = merged[0]!.bars[0]!;
    assert.equal(b.end, b.start);
    assert.match(b.hint, /Only the start/);
  });

  it("keeps the history's own bars and adds only lanes it has not recorded", () => {
    const history = run(sha, [bar({ lane: "deb", start: at(0), end: at(100) })]);
    const merged = mergeLive(
      [history],
      board([
        stage("deb", "running", at(0), null),
        stage("staging-dump", "running", at(120), null),
      ]),
    );
    assert.equal(merged.length, 1);
    assert.deepEqual(
      merged[0]!.bars.map((b) => [b.lane, b.end]),
      [
        ["deb", at(100)],
        ["staging-dump", null],
      ],
    );
    assert.equal(merged[0]!.stateWord, "Running");
  });

  it("packs overlapping bars of one lane onto separate rows", () => {
    const rows = packLaneBars(
      [
        bar({ lane: "ci", start: at(0), end: at(100) }),
        bar({ lane: "ci", start: at(50), end: at(80) }),
        bar({ lane: "ci", start: at(100), end: null, status: "running" }),
      ],
      T0 + 200_000,
    );
    assert.equal(rows.length, 2);
  });
});

describe("stage events only for real changes", () => {
  const real = "c1a797c7b9ca73abc5858dafbc193d3a1717da45";
  const head = "972b84e45940b616bd0afe045a65db4666e0454e";
  const event = (sha: string, phase: "start" | "end", sec: number, run = ""): StageEvent => ({
    sha,
    stage: "deb",
    phase,
    status: "ok",
    run,
    at: at(sec),
    actor: "synthetic",
    note: "",
  });
  const events = [
    event("0000000", "start", 0),
    event("0000000", "end", 30),
    event("0000000", "start", 40, "helper-check"),
    event("0000000", "end", 50, "helper-check"),
    event(real, "start", 100),
    event(real, "end", 160),
    event(head, "start", 10),
    event("ffffffffffff", "start", 5),
    event("not-a-sha", "start", 5),
  ];

  it("drops test events (sha 0000000) and any commit no pull request or deploy knows", () => {
    const kept = knownStageEvents(events, [real, head]);
    assert.deepEqual(
      kept.map((e) => e.sha),
      [real, real, head],
    );
    assert.equal(knownStageEvents(events, []).length, 0);
    // A short known sha still matches its full form.
    assert.equal(knownStageEvents(events, [real.slice(0, 8)]).length, 2);
  });

  it("keeps the 0000000 rows off the chart even if a deploy carried a zero sha", () => {
    const kept = knownStageEvents(events, ["0000000000000000000000000000000000000000"]);
    assert.equal(kept.length, 0);
    const built = buildTimeline({
      sha: real,
      pulls: [],
      jobs: [],
      deploys: [],
      dumps: [],
      forgejoConfigured: false,
      events: knownStageEvents(events, [real]),
      nowMs: T0 + 3_600_000,
    });
    const deb = built.bars.filter((b) => b.lane === "deb");
    assert.equal(deb.length, 1);
    assert.equal(deb[0]!.start, at(100));
  });

  it("the server filters events before building the chart and never deletes them", () => {
    const server = read("src/lib/pipeline.server.ts");
    assert.match(server, /events: knownStageEvents\(allEvents/);
    assert.match(server, /events: knownStageEvents\(await loadStageEvents\(\)/);
    assert.doesNotMatch(server, /delete from pipeline_stage_events/i);
  });
});

describe("one combined screen", () => {
  it("turns Stages and Live into one Timeline tab, and old names land there", () => {
    const panel = read("src/components/pipeline-panel.tsx");
    assert.match(panel, /\["timeline", "Timeline"\]/);
    assert.doesNotMatch(panel, /\["stages", "Stages"\]/);
    assert.doesNotMatch(panel, /\["live", "Live"\]/);
    assert.match(panel, /input === "stages" \|\| input === "live" \? "timeline"/);
  });

  it("is driven by the Live stream, with one stream for the page and no timed refetch", () => {
    const screen = read("src/components/pipeline-timeline.tsx");
    assert.match(screen, /usePipelineLive\(/);
    assert.match(screen, /feed=\{\{ board, phase \}\}/);
    assert.doesNotMatch(screen, /refetchInterval/);
    assert.match(screen, /invalidateQueries\(\{ queryKey: \["pipeline-history"\] \}\)/);
    assert.match(screen, /data-testid="pipeline-back-to-live"/);
    assert.match(screen, /data-testid="pipeline-patterns"/);
    assert.match(screen, /data-testid="pipeline-legend"/);
    assert.match(screen, /strokeDasharray: "4 3"/);
    const live = read("src/components/pipeline-live.tsx");
    assert.match(live, /usePipelineLive\(preview, \{ off: Boolean\(feed\) \}\)/);
  });

  it("never hands the query an undefined answer", () => {
    assert.equal(ensureHistory(undefined, "week").runs.length, 0);
    assert.equal(ensureHistory({ runs: [{ sha: "x" }] }, "day").runs[0]!.bars.length, 0);
    assert.equal(ensureHistory({ range: "bogus" }, "30d").range, "30d");
  });
});
