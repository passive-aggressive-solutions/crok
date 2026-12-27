import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  bucketSecondsFor,
  carryForwardSentinel,
  chartYDomain,
  formatDeviceStamp,
  gpuCardNote,
  gpuHeartbeatNote,
  hasFreshSentinel,
  hasPointGap,
  mlaChartLabel,
  POST_CADENCE_SEC,
  rangeSummary,
  segmentBuckets,
  sentinelSeries,
  sinceBootWatts,
  skipSentinelSamples,
  storedReadings,
  TELEMETRY_WINDOWS,
  telemetryFootnote,
  timeTicks,
  useRollupFor,
  validMetricKey,
  windowStats,
} from "./telemetry-core.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const b = (t: number, avg: number, n = 1) => ({ t, avg, min: avg - 1, max: avg + 1, n });

describe("telemetry ranges", () => {
  it("offers 5m through 30d", () => {
    assert.deepEqual(TELEMETRY_WINDOWS.map((w) => w.label), ["5m", "15m", "1h", "6h", "24h", "7d", "30d"]);
  });
  it("sizes buckets to about 300 points or fewer per range", () => {
    for (const w of TELEMETRY_WINDOWS) {
      const n = (w.minutes * 60) / bucketSecondsFor(w.minutes);
      assert.ok(n <= 361 && n >= 60, `${w.label}: ${n}`);
    }
  });
  it("reads the rollup from 7d up", () => {
    assert.equal(useRollupFor(1440), false);
    assert.equal(useRollupFor(10080), true);
    assert.equal(useRollupFor(43200), true);
  });
});

describe("segmentBuckets", () => {
  it("keeps contiguous buckets in one line", () => {
    const pts = [0, 300, 600, 900].map((s) => b(s * 1000, 5));
    assert.equal(segmentBuckets(pts, 300).length, 1);
  });
  it("tolerates one missing bucket, breaks on a real gap", () => {
    assert.equal(segmentBuckets([b(0, 1), b(600_000, 1)], 300).length, 1);
    assert.equal(segmentBuckets([b(0, 1), b(900_000, 1)], 300).length, 2);
  });
  it("returns lone buckets as one-point segments (drawn as dots)", () => {
    const segs = segmentBuckets([b(0, 1), b(10_000_000, 2), b(20_000_000, 3)], 300);
    assert.deepEqual(segs.map((s) => s.length), [1, 1, 1]);
  });
  it("keeps a GPU cadence of ~14s as one line, and still breaks a real hole", () => {
    const steady = [0, 14, 28, 42, 56].map((s) => b(s * 1000, 80));
    assert.equal(segmentBuckets(steady, 5).length, 5);
    assert.equal(hasPointGap(steady, 5, 0), true);
    assert.equal(segmentBuckets(steady, 5, POST_CADENCE_SEC.gpu).length, 1);
    assert.equal(hasPointGap(steady, bucketSecondsFor(5, POST_CADENCE_SEC.gpu), POST_CADENCE_SEC.gpu), false);
    const hole = [b(0, 80), b(14_000, 80), b(60_000, 80)];
    assert.equal(segmentBuckets(hole, 5, POST_CADENCE_SEC.gpu).length, 2);
  });
  it("sizes 5m and 15m GPU buckets at least as wide as the posting cadence", () => {
    assert.ok(bucketSecondsFor(5, POST_CADENCE_SEC.gpu) >= POST_CADENCE_SEC.gpu);
    assert.ok(bucketSecondsFor(15, POST_CADENCE_SEC.gpu) >= POST_CADENCE_SEC.gpu);
    assert.equal(bucketSecondsFor(5), 5);
    assert.equal(POST_CADENCE_SEC.edgekit, 5);
  });
});

describe("windowStats", () => {
  it("weights by sample count and uses bucket max for peak", () => {
    const s = windowStats([b(0, 10, 3), b(1, 20, 1)]);
    assert.equal(s?.avg, 12.5);
    assert.equal(s?.peak, 21);
    assert.equal(windowStats([]), null);
  });
});

describe("sentinelSeries", () => {
  it("splits board vs MLA temps and keeps MLA non-temp metrics", () => {
    const out = sentinelSeries({
      metrics: [
        { key: "soc_temp", unit: "C", group: "thermal" },
        { key: "ddr_temp", unit: "C", group: "thermal" },
        { key: "rtsn_0", unit: "C", group: "mla" },
        { key: "mla_util", unit: "%", group: "mla" },
        { key: "power_current_watts", unit: "W", group: "power" },
      ],
      latest: { values: { soc_temp: 51, ddr_temp: 48, rtsn_0: 60, mla_util: 33, power_current_watts: 7 } },
    });
    assert.deepEqual(out, { board_temp_c: 51, mla_temp_c: 60, "mla:mla_util": 33 });
  });
  it("handles an empty snapshot", () => {
    assert.deepEqual(sentinelSeries(null), {});
  });
});

describe("metric keys and ticks", () => {
  it("only allows known keys", () => {
    assert.ok(validMetricKey("power_w"));
    assert.ok(validMetricKey("mla:mla_util"));
    assert.ok(!validMetricKey("x'; drop table"));
  });
  it("gives 5 ticks spanning the range", () => {
    assert.deepEqual(timeTicks(0, 400), [0, 100, 200, 300, 400]);
  });
});

describe("chart scale, labels, and copy", () => {
  it("clamps the padded minimum at 0", () => {
    const memory = chartYDomain([0], [100], false);
    assert.equal(memory.yMin, 0);
    assert.ok(memory.yMax > 100);
    const nearZero = chartYDomain([0.2], [0.4], false);
    assert.equal(nearZero.yMin, 0);
    const warm = chartYDomain([40], [55], false);
    assert.ok(warm.yMin > 0 && warm.yMin < 40);
    assert.equal(chartYDomain([10], [20], true).yMin, 0);
  });
  it("names MLA memory instead of prefixing the short code", () => {
    assert.equal(
      mlaChartLabel("mla:mla_mem_allocated_mb", { short: "MLAMB", unit: "MB" }),
      "MLA memory (MB)",
    );
    assert.equal(mlaChartLabel("mla:mla_util", { short: "UTIL", label: "utilization" }), "MLA utilization");
    assert.equal(mlaChartLabel("mla:util", { label: "MLA utilization" }), "MLA utilization");
  });
  it("mentions missing readings only when the line actually breaks", () => {
    assert.equal(telemetryFootnote(5, false), "Line is the average per 5s, the band is min to max.");
    assert.match(telemetryFootnote(5, true), /A break means no readings arrived\.$/);
    assert.doesNotMatch(telemetryFootnote(15, false), /no readings arrived/);
  });
  it("labels the since-boot peak and the range peak", () => {
    assert.equal(sinceBootWatts(12.2, 19.1), "avg 12.2 W since boot · peak 19.1 W since boot");
    assert.equal(sinceBootWatts(0, 19.1), "peak 19.1 W since boot");
    assert.equal(rangeSummary("12.0 W", "14.6 W"), "avg 12.0 W · peak 14.6 W for range");
    assert.equal(sinceBootWatts(0, 0), "");
  });
});

describe("gpu last seen", () => {
  it("says awaiting only when nothing has ever posted", () => {
    assert.equal(gpuHeartbeatNote({ live: false }), "Awaiting first heartbeat from NODE-1 24GB GPU");
    assert.equal(gpuHeartbeatNote({ live: false, seenAt: null }), "Awaiting first heartbeat from NODE-1 24GB GPU");
    const iso = "2026-10-16T13:49:00.000Z";
    assert.equal(gpuHeartbeatNote({ live: false, seenAt: iso }), "No heartbeat since …");
    assert.equal(
      gpuHeartbeatNote({ live: false, seenAt: iso, seenLabel: "Oct 16, 9:49 AM" }),
      "No heartbeat since Oct 16, 9:49 AM",
    );
    assert.doesNotMatch(gpuHeartbeatNote({ live: false, seenAt: iso, seenLabel: "Oct 16, 9:49 AM" }), /Awaiting first/);
    assert.equal(gpuCardNote({ live: true, note: "80% util", seenAt: iso }), "80% util");
    assert.equal(
      gpuCardNote({ live: false, note: "Awaiting first heartbeat from Atlanta.", seenAt: null }),
      "Awaiting first heartbeat from Atlanta.",
    );
  });
  it("formats that clock in the device zone and does not name a zone", () => {
    assert.doesNotMatch(formatDeviceStamp.toString(), /timeZone/);
    const script = `
      import { formatDeviceStamp, gpuHeartbeatNote } from ${JSON.stringify(new URL("./telemetry-core.ts", import.meta.url).href)};
      const at = new Date("2026-10-16T13:49:00.000Z");
      const label = formatDeviceStamp(at);
      process.stdout.write(label + "\\n" + gpuHeartbeatNote({ live: false, seenAt: at.toISOString(), seenLabel: label }));
    `;
    const eastern = runInZone(script, "America/New_York");
    const utc = runInZone(script, "UTC");
    assert.match(eastern, /9:49/);
    assert.match(eastern, /No heartbeat since /);
    assert.doesNotMatch(eastern, /Awaiting first/);
    assert.match(utc, /1:49/);
    assert.notEqual(eastern.split("\n")[0], utc.split("\n")[0]);
  });
});

describe("stale Modalix snapshots", () => {
  const previous = {
    sentinelJson: JSON.stringify({ metrics: [{ key: "mla_util", unit: "%", group: "mla" }], latest: { values: { mla_util: 33 } } }),
    metricCount: 4,
    powerAvgW: 12.2,
    powerPeakW: 19.1,
    mlaTempC: 48,
    powerW: 11,
  };
  it("reuses the last snapshot for the card and marks it stale", () => {
    assert.equal(hasFreshSentinel({ sentinelJson: previous.sentinelJson }), true);
    assert.equal(hasFreshSentinel({ sentinelJson: "short" }), false);
    const fresh = carryForwardSentinel({ sentinelJson: previous.sentinelJson, powerW: 9 }, previous);
    assert.equal(fresh.stale, false);
    assert.equal("sentinelStale" in fresh.stats, false);
    const reused = carryForwardSentinel({ host: ["192", "168", "15", "82"].join(".") }, previous);
    assert.equal(reused.stale, true);
    assert.equal(reused.stats.sentinelStale, 1);
    assert.equal(reused.stats.sentinelJson, previous.sentinelJson);
    assert.equal(reused.stats.powerPeakW, 19.1);
    assert.equal("powerW" in reused.stats, false);
    assert.equal(carryForwardSentinel({ host: "x" }, {}).stale, false);
  });
  it("does not store a reused snapshot as new samples", () => {
    const snap = {
      metrics: [{ key: "mla_util", unit: "%", group: "mla" }],
      latest: { values: { mla_util: 33 } },
    };
    const fresh = storedReadings({ deviceId: "edgekit", freshW: 0, snap });
    assert.equal(fresh["mla:mla_util"], 33);
    assert.equal(Object.hasOwn(fresh, "power_w"), false);
    assert.deepEqual(storedReadings({ deviceId: "edgekit", freshW: 0, snap: null }), {});
    assert.deepEqual(storedReadings({ deviceId: "edgekit", freshW: 7.5, snap: null }), { power_w: 7.5 });
    assert.equal(skipSentinelSamples({ sentinelStale: 1 }), true);
    assert.equal(skipSentinelSamples({}, true), true);
    assert.equal(skipSentinelSamples({}, false), false);
  });
});

describe("wiring", () => {
  it("prune is off the ingest path and runs from an authed cron", () => {
    assert.doesNotMatch(read("src/lib/ingest.ts"), /delete from ingest_samples/);
    const route = read("src/routes/api/telemetry-prune.ts");
    assert.match(route, /authorizeRoute\(request, \{ cronSecret: process\.env\.CRON_SECRET \}\)/);
    assert.match(route, /purgeRemoteGateAudit/);
    assert.match(route, /CROK_REMOTE_GATE_KEEP_DAYS/);
    assert.match(read("packaging/systemd/crok-cron-telemetry-prune.timer"), /OnCalendar=\*-\*-\* \*:30:00/);
    assert.match(read("packaging/systemd/crok-cron-telemetry-prune.timer"), /crok-cron@telemetry-prune\.service/);
  });
  it("history server function requires auth", () => {
    assert.match(read("src/lib/telemetry.ts"), /getTelemetryHistory = createServerFn\(\{ method: "GET" \}\)\s*\.middleware\(\[authMiddleware\]\)/);
  });
  it("GPU posts on a fixed start interval and history follows that cadence", () => {
    const timer = read("scripts/crok-gpu.timer");
    assert.match(timer, /OnUnitActiveSec=10s/);
    assert.doesNotMatch(timer, /OnUnitInactiveSec/);
    assert.match(read("src/lib/telemetry.ts"), /bucketSecondsFor\(data\.minutes, cadenceSec\)/);
    assert.match(read("src/lib/telemetry.ts"), /skipSentinelSamples/);
  });
  it("a failed power sample is logged instead of an empty catch", () => {
    const ingest = read("src/lib/ingest.ts");
    assert.match(ingest, /await noteWriterFault\("ingest_samples", err\)/);
    assert.doesNotMatch(ingest, /add column if not exists mem_used_mb/);
    assert.doesNotMatch(ingest, /samples table may not exist/);
    assert.match(read("migrations/0093_ingest_writer_columns.sql"), /add column if not exists mem_used_mb double precision not null default 0/i);
    assert.match(read("src/lib/telemetry.ts"), /noteWriterFault\("telemetry_read"/);
    assert.match(read("src/components/diagnostics-core.tsx"), /Last ingest error/);
  });
  it("a Modalix post without a new snapshot does not record it again", () => {
    const ingest = read("src/lib/ingest.ts");
    assert.match(ingest, /carryForwardSentinel/);
    assert.match(ingest, /recordTelemetry\(sql, id, freshW, stats, \{ staleSentinel \}\)/);
    assert.doesNotMatch(ingest, /Awaiting first heartbeat/);
  });
  it("keeps the new copy free of the old product name", () => {
    const blobs = [
      sinceBootWatts(1, 2),
      rangeSummary("1 W", "2 W"),
      mlaChartLabel("mla:mla_mem_allocated_mb", { short: "MLAMB" }),
      telemetryFootnote(15, true),
      gpuHeartbeatNote({ live: false, seenAt: "2026-10-16T13:49:00.000Z", seenLabel: "Oct 16, 9:49 AM" }),
      read("src/components/telemetry-chart.tsx"),
      read("src/components/infrastructure-diagnostics.tsx"),
    ];
    for (const text of blobs) assert.doesNotMatch(text, /BOSS/);
  });
});

function runInZone(script: string, tz: string): string {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", script], {
    env: { ...process.env, TZ: tz },
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}
