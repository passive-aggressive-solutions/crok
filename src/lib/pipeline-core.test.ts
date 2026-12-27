import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canSeeInstallOps } from "./install-ops.ts";
import { isMfaRequired } from "./auth/mfa-error.ts";
import {
  forgejoGet,
  forgejoNote,
  forgejoOrgRunnersGet,
  forgejoPath,
  forgejoRunnersRead,
  resetForgejoCache,
} from "./pipeline-forgejo.ts";
import {
  deploysFromPeerRows,
  handlePipelinePeer,
  peerTokenOk,
  readPeerRows,
} from "./pipeline-peer.ts";
import { pinnedRequest } from "./pipeline-tls.ts";
import { handleStageEvent, parseStageEvent, stageEventTokenOk } from "./pipeline-stage-events.ts";
import {
  HOSTS_EMPTY_NOTE,
  emptyHosts,
  ensureHosts,
  ensureTimeline,
  queryErrorMessage,
} from "./pipeline-query.ts";
import {
  OPEN_STAGE_STALE_MS,
  pairStageEvents,
  prCiGreenAt,
  stageEventBars,
  type StageEvent,
} from "./pipeline-core.ts";
import { pruneSnapshots, upsertSnapshots } from "./pipeline-snapshots.ts";
import { PALETTES, contrastRatio } from "./theme.ts";
import {
  BAR_FILL,
  FORGEJO_NOTE_MISSING,
  PipelineForbiddenError,
  buildHostChart,
  buildTimeline,
  defaultCiPool,
  downsampleHours,
  firstReadyHost,
  formatLead,
  formatStageSpan,
  inkOn,
  jobsFromForgejoRuns,
  pullsFromPayload,
  debBuiltAt,
  lxcFromStatus,
  lxcsFromResources,
  parsePveConfig,
  pipelineAccessStatus,
  postDeployBackupStatus,
  postDeployDumps,
  stageAxisRange,
  stageAxisTicks,
  presentContainer,
  samplesFromRrd,
  summarizeRunners,
  type CiJob,
  type ForgePull,
  type HistoryDeploy,
  type HistoryStep,
} from "./pipeline-core.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const sha = "abc1234def567890abcdef1234567890abcdef12";
const day = "2026-03-01";

function step(name: string, status: string, start: string, end: string, log = ""): HistoryStep {
  return { name, status, startedAt: start, finishedAt: end, log };
}

function deploy(
  partial: Partial<HistoryDeploy> & Pick<HistoryDeploy, "id" | "environment" | "result">,
): HistoryDeploy {
  return {
    sha,
    shortSha: "abc1234",
    startedAt: `${day}T15:00:00.000Z`,
    finishedAt: `${day}T15:20:00.000Z`,
    steps: [],
    ...partial,
  };
}

const pull: ForgePull = {
  number: 12,
  title: "Pipeline tab",
  createdAt: `${day}T14:00:00.000Z`,
  mergedAt: `${day}T15:10:00.000Z`,
  mergeCommitSha: sha,
  headSha: "head1234567890abcdef1234567890abcdef12",
};

function job(partial: Partial<CiJob> & Pick<CiJob, "id" | "name" | "workflow">): CiJob {
  return {
    runnerName: "",
    runnerGroup: "",
    startedAt: `${day}T14:10:00.000Z`,
    completedAt: `${day}T14:14:00.000Z`,
    conclusion: "success",
    sha,
    ...partial,
  };
}

describe("CI jobs become a stage timeline", () => {
  const jobs = [
    job({ id: 1, name: "typecheck", workflow: "CI", runnerName: "crok-ci-2", runnerGroup: "crok" }),
    job({
      id: 2,
      name: "test",
      workflow: "CI",
      runnerName: "crok-ci-4",
      runnerGroup: "crok",
      startedAt: `${day}T14:20:00.000Z`,
      completedAt: `${day}T14:35:00.000Z`,
    }),
    job({
      id: 3,
      name: "Deploy production",
      workflow: "Deploy self-hosted",
      runnerName: "crok-deploy",
      startedAt: `${day}T16:00:00.000Z`,
      completedAt: `${day}T16:10:00.000Z`,
    }),
    job({
      id: 4,
      name: "Build and sign deb",
      workflow: "Deploy self-hosted",
      runnerName: "crok-ci",
      startedAt: `${day}T15:40:00.000Z`,
      completedAt: `${day}T15:55:00.000Z`,
    }),
  ];
  const deploys: HistoryDeploy[] = [
    deploy({
      id: "1",
      environment: "staging",
      result: "rolled_back",
      finishedAt: `${day}T15:30:00.000Z`,
      steps: [
        step(
          "backup",
          "ok",
          `${day}T15:12:00.000Z`,
          `${day}T15:14:00.000Z`,
          "backup /var/lib/crok/backups/pre-update.dump; from 1",
        ),
        step("install", "failed", `${day}T15:14:00.000Z`, `${day}T15:20:00.000Z`),
        step("rollback", "ok", `${day}T15:20:00.000Z`, `${day}T15:30:00.000Z`),
      ],
    }),
    deploy({
      id: "2",
      environment: "production",
      result: "ok",
      startedAt: `${day}T16:20:00.000Z`,
      finishedAt: `${day}T16:56:00.000Z`,
      steps: [
        step(
          "backup",
          "ok",
          `${day}T16:20:00.000Z`,
          `${day}T16:30:00.000Z`,
          "backup /var/lib/crok/backups/pre-update-prod.dump; from 2",
        ),
        step("install", "ok", `${day}T16:30:00.000Z`, `${day}T16:56:00.000Z`),
      ],
    }),
  ];

  it("draws CI by runner, the deb, deploys, and skips the SSH job", () => {
    const built = buildTimeline({
      sha,
      pulls: [pull],
      jobs,
      deploys,
      dumps: [
        { name: "crok-pre-update-20260301.dump", at: `${day}T17:05:00.000Z` },
        { name: "nightly.dump", at: `${day}T17:10:00.000Z` },
      ],
      forgejoConfigured: true,
    });
    const lanes = (id: string) => built.bars.filter((bar) => bar.lane === id);
    assert.equal(lanes("pr")[0]?.label, "PR #12");
    assert.equal(lanes("merge")[0]?.label, "Merged");
    assert.deepEqual(
      lanes("ci").map((bar) => bar.runner),
      ["crok-ci-2", "crok-ci-4"],
    );
    assert.equal(lanes("deb")[0]?.label, "Build and sign deb");
    assert.equal(lanes("staging-dump").length, 1);
    assert.equal(lanes("staging-install")[0]?.status, "rolled_back");
    assert.equal(lanes("prod-dump").length, 1);
    assert.equal(lanes("prod-install")[0]?.status, "ok");
    assert.equal(lanes("rollback")[0]?.label, "Staging rollback");
    assert.equal(lanes("post-backup")[0]?.label, "nightly.dump");
    assert.equal(
      built.bars.some((bar) => /pre-update/i.test(bar.label)),
      false,
    );
    assert.equal(
      built.bars.some((bar) => bar.label === "Deploy production"),
      false,
    );
    assert.equal(formatLead(built.leadMinutes), "2h 56m");
    const runners = summarizeRunners(
      jobs,
      Date.parse(`${day}T00:00:00.000Z`),
      Date.parse(`${day}T23:00:00.000Z`),
    );
    assert.equal(
      runners.reduce((sum, row) => sum + row.busyMinutes, 0),
      19,
    );
    assert.equal(runners.find((row) => row.runner === "crok-ci-2")?.jobs, 1);
  });

  it("keeps deploy stages when Forgejo is not configured", () => {
    assert.equal(FORGEJO_NOTE_MISSING, "Forgejo timings not configured");
    const built = buildTimeline({
      sha,
      pulls: [],
      jobs: [],
      deploys,
      dumps: [],
      forgejoConfigured: false,
    });
    assert.equal(
      built.bars.some((bar) => bar.lane === "prod-install"),
      true,
    );
    assert.equal(
      built.bars.some((bar) => bar.lane === "ci"),
      false,
    );
  });
});

describe("rrddata cores and memory", () => {
  const body = {
    data: [
      {
        time: 1_700_000_000,
        cpu: 0.25,
        maxcpu: 4,
        mem: 1024 ** 3,
        maxmem: 4 * 1024 ** 3,
        disk: 1,
        maxdisk: 2,
        diskread: 0,
        diskwrite: 0,
        netin: 0,
        netout: 0,
      },
      { time: 1_700_001_800, cpu: "NaN", maxcpu: 4, mem: null, maxmem: 4 * 1024 ** 3 },
      { time: 1_700_003_600, cpu: 0.5, maxcpu: 4, mem: 2 * 1024 ** 3, maxmem: 4 * 1024 ** 3 },
    ],
  };

  it("turns the fraction into cores and leaves NaN as a gap", () => {
    const points = samplesFromRrd(body);
    assert.equal(points.length, 3);
    assert.equal(points[0]?.cores, 1);
    assert.equal(points[0]?.memGb, 1);
    assert.equal(points[1]?.cores, null);
    assert.equal(points[1]?.mem, null);
    assert.equal(points[2]?.cores, 2);
    assert.equal(points[2]?.memGb, 2);
    const hours = downsampleHours("node1", 871, points);
    assert.equal(hours.length, 2);
    assert.equal(hours[0]?.cpuAvg, 1);
    assert.equal(hours[1]?.cpuAvg, 2);
    const live = lxcFromStatus({
      data: {
        status: "running",
        cpu: 0.5,
        cpus: 4,
        mem: 10,
        maxmem: 20,
        uptime: 3,
        name: "crok-app",
      },
    });
    assert.equal(live?.cores, 2);
    const found = lxcsFromResources({
      data: [
        { type: "lxc", vmid: 871, node: "node1", name: "crok-app", maxcpu: 4 },
        { type: "qemu", vmid: 100, node: "node1", name: "vm" },
      ],
    });
    assert.deepEqual(
      found.map((row) => row.vmid),
      [871],
    );
  });

  it("does not carry the previous sample across a gap", () => {
    const t0 = 1_700_000_000_000;
    const stepMs = 1_800_000;
    const chart = buildHostChart({
      timeframe: "day",
      markers: [],
      nodes: [],
      containers: [
        {
          key: "c871",
          node: "node1",
          vmid: 871,
          name: "crok-app",
          role: "app",
          hidden: false,
          maxcpu: 4,
          maxmem: 4 * 1024 ** 3,
          usedCores: 1,
          usedMem: 1024 ** 3,
          points: [
            { t: t0, cores: 1, mem: 1024 ** 3, maxmem: 4 * 1024 ** 3 },
            { t: t0 + stepMs * 2, cores: 2, mem: 2 * 1024 ** 3, maxmem: 4 * 1024 ** 3 },
          ],
        },
        {
          key: "c872",
          node: "node1",
          vmid: 872,
          name: "crok-db",
          role: "db",
          hidden: false,
          maxcpu: 4,
          maxmem: 4 * 1024 ** 3,
          usedCores: 1,
          usedMem: 1024 ** 3,
          points: [{ t: t0 + stepMs, cores: 5, mem: 1024 ** 3, maxmem: 4 * 1024 ** 3 }],
        },
      ],
    });
    const mid = chart.cpuRows.find((row) => row.c872 === 5);
    assert.ok(mid);
    assert.equal(mid.c871, null);
    assert.equal(
      chart.cpuRows.some((row) => row.c871 === 1),
      true,
    );
  });
});

describe("fingerprint pinning", () => {
  const hex = "ab".repeat(32);
  const colon = hex.toUpperCase().match(/.{2}/g)!.join(":");
  const secret = "super-secret-value";

  it("accepts colon hex and plain hex, and drops a host with no pin", () => {
    const parsed = parsePveConfig({
      hosts: "https://node1.example:8006, https://node2.example:8006",
      tokenId: "crok-metrics@pve!crok",
      tokenSecret: secret,
      fingerprints: `${colon}, ${hex}`,
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.deepEqual(
      parsed.hosts.map((host) => host.fingerprint),
      [hex, hex],
    );
    const named = parsePveConfig({
      hosts: "https://node2.example:8006",
      tokenId: "id",
      tokenSecret: secret,
      fingerprints: `node2.example=${colon}`,
    });
    assert.equal(named.ok, true);
    const one = parsePveConfig({
      hosts: "https://node1.example:8006, https://node2.example:8006",
      tokenId: "id",
      tokenSecret: secret,
      fingerprints: colon,
    });
    assert.equal(one.ok && one.hosts.length, 1);
    const bad = parsePveConfig({
      hosts: "https://node1.example:8006",
      tokenId: "id",
      tokenSecret: secret,
      fingerprints: "not-a-pin",
    });
    assert.equal(bad.ok, false);
    assert.equal(JSON.stringify(bad).includes(secret), false);
    const http = parsePveConfig({
      hosts: "http://node1.example:8006",
      tokenId: "id",
      tokenSecret: secret,
      fingerprints: hex,
    });
    assert.equal(http.ok, false);
  });

  it("rejects a mismatched certificate before the token is sent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "crok-pin-"));
    const key = join(dir, "key.pem");
    const certPath = join(dir, "cert.pem");
    const made = spawnSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-keyout",
        key,
        "-out",
        certPath,
        "-days",
        "1",
        "-nodes",
        "-subj",
        "/CN=localhost",
      ],
      { encoding: "utf8" },
    );
    assert.equal(made.status, 0, made.stderr);
    const cert = readFileSync(certPath);
    const fingerprint = new X509Certificate(cert).fingerprint256;
    let hits = 0;
    const server = https.createServer({ key: readFileSync(key), cert }, (_req, res) => {
      hits += 1;
      res.writeHead(200);
      res.end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;
    try {
      const ok = await pinnedRequest(
        `https://127.0.0.1:${port}/metrics`,
        fingerprint.replace(/:/g, ""),
      );
      assert.equal(ok.status, 200);
      await assert.rejects(
        () => pinnedRequest(`https://127.0.0.1:${port}/metrics`, "cd".repeat(32)),
        (err: NodeJS.ErrnoException) =>
          err.code === "FINGERPRINT_MISMATCH" && /TLS fingerprint mismatch/.test(err.message),
      );
      assert.equal(hits, 1);
      assert.equal(process.env.NODE_TLS_REJECT_UNAUTHORIZED, undefined);
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
    const tls = read("src/lib/pipeline-tls.ts");
    assert.doesNotMatch(tls, /NODE_TLS_REJECT_UNAUTHORIZED/);
    assert.doesNotMatch(tls, /globalAgent\.options\.rejectUnauthorized\s*=(?!=)/);
  });
});

describe("who can open Pipeline", () => {
  it("is 401 signed out, 403 for everyone else, and 200 for owner and admin", () => {
    assert.equal(pipelineAccessStatus({ signedIn: false, installOps: true }), 401);
    const viewer = canSeeInstallOps({
      email: "view@crok.test",
      ownerEmails: ["owner@crok.test"],
      seats: [{ role: "viewer", installShop: true, active: true }],
    });
    const outside = canSeeInstallOps({
      email: "out@crok.test",
      ownerEmails: ["owner@crok.test"],
      seats: [{ role: "admin", installShop: false, active: true }],
    });
    assert.equal(pipelineAccessStatus({ signedIn: true, installOps: viewer }), 403);
    assert.equal(pipelineAccessStatus({ signedIn: true, installOps: outside }), 403);
    const owner = canSeeInstallOps({ email: "owner@crok.test", ownerEmails: ["owner@crok.test"] });
    const admin = canSeeInstallOps({
      email: "admin@crok.test",
      ownerEmails: ["owner@crok.test"],
      seats: [{ role: "admin", installShop: true, active: true }],
    });
    assert.equal(pipelineAccessStatus({ signedIn: true, installOps: owner }), 200);
    assert.equal(pipelineAccessStatus({ signedIn: true, installOps: admin }), 200);
    assert.equal(new PipelineForbiddenError().status, 403);
    const src = read("src/lib/pipeline.ts");
    assert.match(src, /authMiddleware/);
    assert.match(src, /PipelineForbiddenError/);
    assert.match(src, /install-ops\.server/);
    assert.ok(src.indexOf("await assertOps(") < src.indexOf("pipeline.server"));
  });
});

describe("default CI pool and labels", () => {
  it("is 40 cores and 44 GiB, and hides the files container until a saved row says otherwise", () => {
    const pool = defaultCiPool();
    assert.equal(pool.cores, 40);
    assert.equal(pool.memMib, 45056);
    assert.equal(pool.memGib, 44);
    const hidden = presentContainer({ node: "node2", vmid: 811, pveName: "files", saved: null });
    assert.equal(hidden.hidden, true);
    assert.equal(hidden.role, "other");
    const saved = presentContainer({
      node: "node2",
      vmid: 811,
      pveName: "files",
      saved: { node: "node2", vmid: 811, displayName: "Files box", role: "egress", hidden: false },
    });
    assert.equal(saved.displayName, "Files box");
    assert.equal(saved.role, "egress");
    assert.equal(saved.hidden, false);
  });
});

describe("host failover", () => {
  it("uses the next host, and stops when the token is refused", async () => {
    let calls = 0;
    const ready = await firstReadyHost(
      ["https://node1.example:8006", "https://node2.example:8006"],
      async (host) => {
        calls += 1;
        if (host.includes("node1")) throw new Error("down");
        return { ok: true, status: 200, body: { data: [] } };
      },
    );
    assert.equal("host" in ready && ready.host.includes("node2"), true);
    assert.equal(calls, 2);
    let refusedCalls = 0;
    const refused = await firstReadyHost(
      ["https://node1.example:8006", "https://node2.example:8006"],
      async () => {
        refusedCalls += 1;
        return { ok: false, status: 401, error: "no" };
      },
    );
    assert.equal("error" in refused && refused.error, "Proxmox refused the token.");
    assert.equal(refusedCalls, 1);
  });
});

describe("hourly snapshots", () => {
  it("upserts, updates, and prunes rows older than the cutoff", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const mig = read("migrations/0152_lxc_metric_hours.sql");
    await db.exec(mig);
    await db.exec(mig);
    const query = async <T>(text: string, params?: unknown[]) =>
      (await db.query<T>(text, params)).rows;
    const now = Date.parse("2026-06-01T00:00:00.000Z");
    const cutoff = now - 90 * 24 * 60 * 60 * 1000;
    const old = new Date(cutoff - 3_600_000).toISOString();
    const keep = new Date(cutoff).toISOString();
    await upsertSnapshots(query, [
      { ts: old, node: "node1", vmid: 871, cpuAvg: 1, cpuMax: 2, memAvg: 3, memMax: 4, maxmem: 5 },
      { ts: keep, node: "node1", vmid: 871, cpuAvg: 1, cpuMax: 2, memAvg: 3, memMax: 4, maxmem: 5 },
    ]);
    await upsertSnapshots(query, [
      { ts: keep, node: "node1", vmid: 871, cpuAvg: 9, cpuMax: 9, memAvg: 3, memMax: 4, maxmem: 5 },
    ]);
    const updated = await db.query<{ cpu_avg: number }>(
      `select cpu_avg from lxc_metric_hours where ts = $1`,
      [keep],
    );
    assert.equal(Number(updated.rows[0]?.cpu_avg), 9);
    const removed = await pruneSnapshots(query, now);
    assert.equal(removed, 1);
    const left = await db.query<{ n: number }>(`select count(*)::int as n from lxc_metric_hours`);
    assert.equal(Number(left.rows[0]?.n), 1);
    await assert.rejects(
      db.query(`insert into lxc_labels (node, vmid, role) values ('node2', 811, 'nope')`),
    );
  });
});

describe("the screen stays on the server", () => {
  it("does not call GitHub or print a zone from the browser", () => {
    const panel =
      read("src/components/pipeline-panel.tsx") + read("src/components/pipeline-timeline.tsx");
    assert.doesNotMatch(panel, /api\.github\.com/);
    assert.doesNotMatch(panel, /toLocaleString\(/);
    assert.doesNotMatch(panel, /UTC/);
    assert.doesNotMatch(panel, /pipeline\.server/);
    assert.doesNotMatch(panel, /#ececea/);
    assert.doesNotMatch(panel, /#8b9198/);
    assert.match(panel, /var\(--color-fg\)/);
    assert.match(panel, /var\(--color-muted\)/);
    assert.match(panel, /textAnchor=\{anchor\}/);
    assert.match(read("src/components/deploys-page.tsx"), /Pipeline/);
  });
});

describe("stage duration and contrast", () => {
  it("formats a span with spaces", () => {
    const start = `${day}T16:00:00.000Z`;
    assert.equal(formatStageSpan(start, `${day}T16:00:42.000Z`), "42 s");
    assert.equal(formatStageSpan(start, `${day}T16:03:10.000Z`), "3 m 10 s");
  });

  it("keeps body text and bar ink at AA on every built-in theme", () => {
    for (const palette of Object.values(PALETTES)) {
      assert.ok(contrastRatio(palette.fg, palette.surface) >= 4.5, palette.fg);
      assert.ok(contrastRatio(palette.fg, palette.bg) >= 4.5, palette.fg);
      assert.ok(contrastRatio(palette.muted, palette.surface) >= 4.5, palette.muted);
      assert.ok(contrastRatio(palette.muted, palette.bg) >= 4.5, palette.muted);
    }
    for (const fill of Object.values(BAR_FILL)) {
      assert.ok(contrastRatio(inkOn(fill), fill) >= 4.5, fill);
    }
  });
});

describe("Forgejo timings", () => {
  const prBody = {
    number: 58,
    title: "Diagnostics audit",
    created_at: "2026-12-07T21:20:31-05:00",
    merged_at: "2026-12-07T22:44:07-05:00",
    merge_commit_sha: "6B52E6070A6DF19C8E8694A10B336BEC64E570B6",
    head: { sha: "a4a1de393af131785db7e041236b307849ccb72e" },
  };
  const merged = "6b52e6070a6df19c8e8694a10b336bec64e570b6";
  const settings = {
    forgejoReadToken: "tok-secret-value",
    forgejoUrl: "",
    forgejoRepo: "",
    forgejoTlsFingerprint: "",
  };

  it("takes PR opened and Merge from the pull request Forgejo merged as that commit", () => {
    const pulls = pullsFromPayload([prBody]);
    assert.equal(pulls[0]?.mergeCommitSha, merged);
    const built = buildTimeline({
      sha: merged,
      pulls,
      jobs: [],
      deploys: [],
      dumps: [],
      forgejoConfigured: true,
    });
    const pr = built.bars.find((bar) => bar.lane === "pr");
    assert.equal(pr?.label, "PR #58");
    assert.equal(pr?.start, "2026-12-07T21:20:31-05:00");
    assert.equal(
      built.bars.find((bar) => bar.lane === "merge")?.start,
      "2026-12-07T22:44:07-05:00",
    );
  });

  it("turns Actions runs into CI bars and ignores unset Forgejo times", () => {
    const jobs = jobsFromForgejoRuns({
      workflow_runs: [
        {
          id: 375,
          workflow_id: "ci.yml",
          commit_sha: merged.toUpperCase(),
          event: "push",
          status: "success",
          started: "2026-12-07T22:44:08-05:00",
          stopped: "2026-12-07T22:53:20-05:00",
          created: "2026-12-07T22:44:07-05:00",
        },
        {
          id: 376,
          workflow_id: "security.yml",
          commit_sha: merged,
          event: "push",
          status: "running",
          started: "2026-12-07T22:52:50-05:00",
          stopped: "0001-01-01T00:00:00Z",
          created: "2026-12-07T22:44:07-05:00",
        },
        {
          id: 377,
          workflow_id: "ci.yml",
          status: "waiting",
          started: "0001-01-01T00:00:00Z",
          created: "0001-01-01T00:00:00Z",
        },
        { workflow_id: "ci.yml" },
      ],
    });
    assert.equal(jobs.length, 2);
    assert.equal(jobs[0]?.name, "CI");
    assert.equal(jobs[0]?.sha, merged);
    assert.equal(jobs[0]?.conclusion, "success");
    assert.equal(jobs[0]?.completedAt, "2026-12-08T03:53:20.000Z");
    assert.equal(jobs[1]?.name, "Security scan");
    assert.equal(jobs[1]?.completedAt, null);
    const built = buildTimeline({
      sha: merged,
      pulls: [],
      jobs,
      deploys: [],
      dumps: [],
      forgejoConfigured: true,
    });
    const ci = built.bars.filter((bar) => bar.lane === "main-ci");
    assert.deepEqual(
      ci.map((bar) => [bar.label, bar.status]),
      [
        ["CI", "ok"],
        ["Security scan", "running"],
      ],
    );
    assert.match(ci[0]?.detail ?? "", /after merge, on main/);
  });

  it("measures lead time from PR opened to the end of the production install", () => {
    const built = buildTimeline({
      sha: merged,
      pulls: pullsFromPayload([prBody]),
      jobs: [],
      deploys: [
        deploy({
          id: "232",
          sha: merged,
          environment: "production",
          result: "ok",
          startedAt: "2026-12-08T04:00:29.000Z",
          finishedAt: "2026-12-08T04:00:44.000Z",
          steps: [
            step("backup", "ok", "2026-12-08T04:00:29.000Z", "2026-12-08T04:00:29.000Z"),
            step("install", "ok", "2026-12-08T04:00:29.600Z", "2026-12-08T04:00:41.000Z"),
          ],
        }),
      ],
      dumps: [],
      forgejoConfigured: true,
    });
    // 21:20:31 EST to 23:00:41 EST is 100 minutes (the install, not the later health check).
    assert.equal(built.leadMinutes, 100);
    assert.equal(formatLead(built.leadMinutes), "1h 40m");
  });

  it("shows the Deb build from the package build time stored with the deploy", () => {
    const row = (id: string, env: string, buildTime: string | null) =>
      deploy({ id, sha: merged, environment: env, result: "ok", buildTime, steps: [] });
    assert.equal(
      debBuiltAt([
        row("1", "production", "2026-12-08T03:50:35.335Z"),
        row("2", "staging", "2026-12-08T03:49:00.000Z"),
        row("3", "staging", null),
        row("4", "staging", "1970-01-01T00:00:00.000Z"),
      ]),
      "2026-12-08T03:49:00.000Z",
    );
    const built = buildTimeline({
      sha: merged,
      pulls: [],
      jobs: [],
      deploys: [row("1", "production", "2026-12-08T03:50:35.335Z")],
      dumps: [],
      forgejoConfigured: true,
    });
    const deb = built.bars.filter((bar) => bar.lane === "deb");
    assert.equal(deb.length, 1);
    assert.equal(deb[0]?.label, "Deb built");
    assert.equal(deb[0]?.start, "2026-12-08T03:50:35.335Z");
    const none = buildTimeline({
      sha: merged,
      pulls: [],
      jobs: [],
      deploys: [row("1", "production", null)],
      dumps: [],
      forgejoConfigured: true,
    });
    assert.equal(
      none.bars.some((bar) => bar.lane === "deb"),
      false,
    );
  });

  it("reads only the configured Forgejo origin with a header token and a fixed path", async () => {
    resetForgejoCache();
    const seen: { url: string; auth: string }[] = [];
    const request = async (url: string, init: { headers: Record<string, string> }) => {
      seen.push({ url, auth: init.headers.authorization ?? "" });
      return { status: 200, body: JSON.stringify(prBody) };
    };
    const path = forgejoPath("pull", merged);
    assert.equal(path, `/commits/${merged}/pull`);
    const read = await forgejoGet(path!, settings, { request });
    assert.equal(read.ok, true);
    assert.equal(
      seen[0]?.url,
      `https://192.0.2.27/api/v1/repos/crok/CROK/commits/${merged}/pull`,
    );
    assert.equal(seen[0]?.auth, "token tok-secret-value");
    await forgejoGet(path!, settings, { request });
    assert.equal(seen.length, 1, "second read is cached");
    assert.equal(forgejoPath("pull", "../../admin"), null);
    assert.equal(forgejoPath("runs", "zz"), null);
    assert.equal(forgejoPath("runs", merged), `/actions/runs?head_sha=${merged}&limit=50`);
  });

  it("answers refused, unreachable, missing token and a bad target without leaking the token", async () => {
    resetForgejoCache();
    const reply = (status: number) => async () => ({ status, body: "{}" });
    const path = "/actions/runs?limit=50&page=1";
    const refused = await forgejoGet(path, settings, { request: reply(403) });
    assert.deepEqual(refused, { ok: false, reason: "refused" });
    resetForgejoCache();
    const down = await forgejoGet(path, settings, { request: reply(502) });
    assert.deepEqual(down, { ok: false, reason: "unreachable" });
    resetForgejoCache();
    const threw = await forgejoGet(path, settings, {
      request: async () => {
        throw new Error("connect ECONNREFUSED tok-secret-value");
      },
    });
    assert.deepEqual(threw, { ok: false, reason: "unreachable" });
    resetForgejoCache();
    const missing = await forgejoGet(
      path,
      { ...settings, forgejoReadToken: "" },
      { request: reply(200) },
    );
    assert.deepEqual(missing, { ok: false, reason: "no-token" });
    const bad = await forgejoGet(
      path,
      { ...settings, forgejoUrl: "https://evil.example" },
      { request: reply(200) },
    );
    assert.deepEqual(bad, { ok: false, reason: "bad-target" });
    resetForgejoCache();
    const none = await forgejoGet(path, settings, { request: reply(404) });
    assert.deepEqual(none, { ok: true, status: 404, body: null });
    for (const reason of ["no-token", "bad-target", "unreachable", "refused"] as const) {
      assert.doesNotMatch(forgejoNote(reason), /tok-secret|GitHub/);
    }
  });

  it("reads the organization runner list with CROK_FORGEJO_RUNNER_TOKEN when it is set", async () => {
    resetForgejoCache();
    const withToken = { ...settings, forgejoRunnerToken: "run-secret-value" };
    const seen: { url: string; auth: string; timeoutMs: number; fingerprint: string }[] = [];
    const body = {
      runners: [{ id: 1, name: "crok-ci-fj", status: "idle", busy: false, version: "v6" }],
    };
    const request = async (
      url: string,
      init: { headers: Record<string, string>; timeoutMs: number; fingerprint: string },
    ) => {
      seen.push({
        url,
        auth: init.headers.authorization ?? "",
        timeoutMs: init.timeoutMs,
        fingerprint: init.fingerprint,
      });
      return { status: 200, body: JSON.stringify(body) };
    };
    const read = await forgejoRunnersRead(
      { ...withToken, forgejoTlsFingerprint: "AB:CD" },
      { request },
    );
    assert.deepEqual(read, { ok: true, status: 200, body });
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.url, "https://192.0.2.27" + "/api/v1/orgs/crok/actions/runners");
    assert.equal(seen[0]?.auth, "token run-secret-value", "the runner token, not the read token");
    assert.equal(seen[0]?.timeoutMs, 8000, "same timeout as every other read");
    assert.equal(seen[0]?.fingerprint, "AB:CD", "same TLS pin as every other read");
    await forgejoRunnersRead({ ...withToken, forgejoTlsFingerprint: "AB:CD" }, { request });
    assert.equal(seen.length, 1, "cached like every other read");
  });

  it("takes the organization from the configured repository owner and keeps to the configured origin", async () => {
    resetForgejoCache();
    const urls: string[] = [];
    const request = async (url: string) => {
      urls.push(url);
      return { status: 200, body: "[]" };
    };
    const other = {
      ...settings,
      forgejoRunnerToken: "run-secret-value",
      forgejoRepo: "acme/Widgets",
    };
    await forgejoOrgRunnersGet(other, { request });
    assert.equal(urls[0], "https://192.0.2.27" + "/api/v1/orgs/acme/actions/runners");
    resetForgejoCache();
    const bad = await forgejoOrgRunnersGet(
      { ...other, forgejoUrl: "https://evil.example" },
      { request },
    );
    assert.deepEqual(bad, { ok: false, reason: "bad-target" });
    const badRepo = await forgejoOrgRunnersGet({ ...other, forgejoRepo: "../admin" }, { request });
    assert.deepEqual(badRepo, { ok: false, reason: "bad-target" });
    assert.equal(urls.length, 1, "nothing was sent for a bad target");
  });

  it("keeps reading the repository runner list with the read token when no runner token is set", async () => {
    resetForgejoCache();
    const seen: { url: string; auth: string }[] = [];
    const request = async (url: string, init: { headers: Record<string, string> }) => {
      seen.push({ url, auth: init.headers.authorization ?? "" });
      return { status: 403, body: "{}" };
    };
    for (const env of [settings, { ...settings, forgejoRunnerToken: "" }]) {
      resetForgejoCache();
      const read = await forgejoRunnersRead(env, { request });
      assert.deepEqual(read, { ok: false, reason: "refused" });
    }
    assert.equal(seen.length, 2);
    for (const s of seen) {
      assert.equal(s.url, "https://192.0.2.27" + "/api/v1/repos/crok/CROK/actions/runners");
      assert.equal(s.auth, "token tok-secret-value");
    }
  });

  it("answers refused, unreachable, missing token without leaking the runner token", async () => {
    const withToken = { ...settings, forgejoRunnerToken: "run-secret-value" };
    const reply = (status: number) => async () => ({ status, body: "{}" });
    resetForgejoCache();
    assert.deepEqual(await forgejoOrgRunnersGet(withToken, { request: reply(403) }), {
      ok: false,
      reason: "refused",
    });
    resetForgejoCache();
    assert.deepEqual(await forgejoOrgRunnersGet(withToken, { request: reply(502) }), {
      ok: false,
      reason: "unreachable",
    });
    resetForgejoCache();
    const threw = await forgejoOrgRunnersGet(withToken, {
      request: async () => {
        throw new Error("connect ECONNREFUSED run-secret-value");
      },
    });
    assert.deepEqual(threw, { ok: false, reason: "unreachable" });
    assert.doesNotMatch(JSON.stringify(threw), /run-secret/);
    resetForgejoCache();
    assert.deepEqual(await forgejoOrgRunnersGet(settings, { request: reply(200) }), {
      ok: false,
      reason: "no-token",
    });
    resetForgejoCache();
    assert.deepEqual(await forgejoOrgRunnersGet(withToken, { request: reply(404) }), {
      ok: true,
      status: 404,
      body: null,
    });
  });

  it("has no GitHub wording or call left in the Pipeline reader", () => {
    for (const file of [
      "src/lib/pipeline-core.ts",
      "src/lib/pipeline.server.ts",
      "src/lib/pipeline-forgejo.ts",
      "src/components/pipeline-panel.tsx",
      "src/components/pipeline-timeline.tsx",
      "src/lib/pipeline-history-core.ts",
    ]) {
      assert.doesNotMatch(
        read(file),
        /api\.github\.com|GitHub timings|CROK_GITHUB_ACTIONS_TOKEN/,
        file,
      );
    }
  });
});

describe("an expired sign-in check is never a dead end", () => {
  it("recognizes the server's MFA required error and nothing else", () => {
    assert.equal(isMfaRequired(new Error("MFA required")), true);
    assert.equal(isMfaRequired(new Error("forbidden")), false);
    assert.equal(isMfaRequired("MFA required"), false);
    assert.equal(isMfaRequired(null), false);
  });

  it("Timeline, Hosts and Names offer the passkey step instead of the raw text", () => {
    const panel = read("src/components/pipeline-panel.tsx");
    assert.equal((panel.match(/isMfaRequired\(error\)\) return <MfaRecover \/>/g) ?? []).length, 2);
    const timeline = read("src/components/pipeline-timeline.tsx");
    assert.equal(
      (timeline.match(/isMfaRequired\(error\)\) return <MfaRecover \/>/g) ?? []).length,
      1,
    );
    const recover = read("src/components/mfa-recover.tsx");
    assert.match(recover, /mfaBeginPasskey/);
    assert.match(recover, /mfaHrefFor/);
    const live = read("src/components/pipeline-live.tsx");
    assert.match(live, /pipeline-live-signin/);
  });
});

describe("post-deploy dump selection", () => {
  const install = `${day}T16:56:00.000Z`;

  it("uses the filename instant, skips pre-update, and falls back to mtime", () => {
    const stamped = postDeployDumps(
      [
        { name: "crok-20260301-170500-pre-update.dump", at: `${day}T18:00:00.000Z` },
        { name: "crok-20260301-171000.dump", at: `${day}T18:30:00.000Z` },
        { name: "crok-20260301-170000.dump", at: `${day}T19:00:00.000Z` },
      ],
      install,
    );
    assert.equal(stamped[0]?.name, "crok-20260301-170000.dump");
    assert.equal(stamped[0]?.at, `${day}T17:00:00.000Z`);
    assert.deepEqual(
      postDeployDumps([{ name: "nightly.dump", at: `${day}T16:00:00.000Z` }], install),
      [],
    );
    assert.equal(
      postDeployDumps([{ name: "nightly.dump", at: `${day}T17:10:00.000Z` }], install)[0]?.at,
      `${day}T17:10:00.000Z`,
    );
  });
});

describe("pipeline peer", () => {
  const secret = "peer-secret-value";
  const row = {
    sha,
    stage: "backup",
    start: `${day}T15:12:00.000Z`,
    end: `${day}T15:14:00.000Z`,
    rc: "ok",
    dump: "/var/lib/crok/backups/nightly.dump",
    secret,
    log: `token ${secret}`,
  };

  it("is 404 when disabled, 401 when the bearer is wrong, and 200 with no secrets", async () => {
    const disabled = await handlePipelinePeer(
      new Request("https://staging.example/api/pipeline-peer", {
        headers: { authorization: `Bearer ${secret}` },
      }),
      "",
      async () => {
        throw new Error("should not load");
      },
    );
    assert.equal(disabled.status, 404);
    assert.deepEqual(await disabled.json(), { error: "not found" });

    const denied = await handlePipelinePeer(
      new Request("https://staging.example/api/pipeline-peer", {
        headers: { authorization: "Bearer nope" },
      }),
      secret,
      async () => {
        throw new Error("should not load");
      },
    );
    assert.equal(denied.status, 401);
    assert.deepEqual(await denied.json(), { error: "unauthorized" });
    assert.equal(peerTokenOk("Bearer short", secret), false);
    assert.equal(peerTokenOk(`Bearer ${secret}`, secret), true);

    const ok = await handlePipelinePeer(
      new Request("https://staging.example/api/pipeline-peer", {
        headers: { authorization: `Bearer ${secret}` },
      }),
      secret,
      async () => [
        row,
        { sha: "nope", stage: "migrate", start: row.start, end: null, rc: "ok", dump: "" },
      ],
    );
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { rows: Record<string, unknown>[] };
    assert.deepEqual(Object.keys(body).sort(), ["rows"]);
    assert.equal(body.rows.length, 1);
    assert.deepEqual(Object.keys(body.rows[0]!).sort(), [
      "dump",
      "end",
      "rc",
      "sha",
      "stage",
      "start",
    ]);
    assert.equal(body.rows[0]?.dump, "nightly.dump");
    const encoded = JSON.stringify(body);
    assert.equal(encoded.includes(secret), false);
    assert.equal(encoded.includes("/var/lib"), false);
    assert.equal(encoded.includes("migrate"), false);
    const peer = read("src/lib/pipeline-peer.ts");
    assert.match(peer, /timingSafeEqual/);
    assert.match(peer, /sha256/);
    assert.doesNotMatch(peer, /a\.length !== b\.length/);
  });

  it("turns peer rows into staging deploys and refuses a cleartext host", async () => {
    const deploys = deploysFromPeerRows([
      {
        sha,
        stage: "install",
        start: `${day}T15:14:00.000Z`,
        end: `${day}T15:20:00.000Z`,
        rc: "ok",
        dump: "",
      },
    ]);
    assert.equal(deploys[0]?.environment, "staging");
    const built = buildTimeline({
      sha,
      pulls: [],
      jobs: [],
      deploys,
      dumps: [],
      forgejoConfigured: false,
    });
    assert.equal(
      built.bars.some((bar) => bar.lane === "staging-install"),
      true,
    );
    let calls = 0;
    const down = await readPeerRows(
      { url: "http://staging.example", token: secret, fingerprint: "" },
      async () => {
        calls += 1;
        return { status: 200, body: "{}" };
      },
    );
    assert.equal(down.ok, false);
    assert.equal(calls, 0);
    const pinned = await readPeerRows(
      { url: "https://staging.example", token: secret, fingerprint: "abc" },
      async () => {
        calls += 1;
        return { status: 200, body: "{}" };
      },
    );
    assert.equal(pinned.ok, false);
    assert.equal(calls, 0);
  });
});

describe("timeline shows work as bars and leaves idle time blank", () => {
  const sha = "c7679073aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const t = (hhmmss: string) => `2026-12-14T${hhmmss}.000Z`;
  const now = Date.parse(t("21:00:00"));
  const ev = (
    stage: StageEvent["stage"],
    phase: StageEvent["phase"],
    at: string,
    extra: Partial<StageEvent> = {},
  ): StageEvent => ({
    sha,
    stage,
    phase,
    status: "ok",
    run: "",
    at: t(at),
    actor: "",
    note: "",
    ...extra,
  });
  const job = (
    id: number,
    workflow: string,
    startedAt: string,
    completedAt: string | null,
    conclusion: string,
    over: Partial<CiJob> = {},
  ): CiJob => ({
    id,
    name: workflow,
    workflow,
    runnerName: "Forgejo Actions",
    runnerGroup: "",
    startedAt: t(startedAt),
    completedAt: completedAt ? t(completedAt) : null,
    conclusion,
    sha,
    event: "pull_request",
    ...over,
  });
  const pull = {
    number: 114,
    title: "batch",
    createdAt: t("19:50:00"),
    mergedAt: t("20:34:00"),
    mergeCommitSha: sha,
    headSha: "headheadheadheadheadheadheadheadheadhead",
  };
  const build = (over: Partial<Parameters<typeof buildTimeline>[0]> = {}) =>
    buildTimeline({
      sha,
      pulls: [pull],
      jobs: [],
      deploys: [],
      dumps: [],
      forgejoConfigured: true,
      nowMs: now,
      ...over,
    });
  const lane = (bars: ReturnType<typeof buildTimeline>["bars"], id: string) =>
    bars.filter((bar) => bar.lane === id);

  it("pairs a start and an end into one duration bar, and keeps runs apart", () => {
    const bars = stageEventBars(
      [
        ev("deb", "start", "20:40:00"),
        ev("deb", "end", "20:46:30"),
        ev("deb", "start", "20:50:00", { run: "2" }),
        ev("deb", "end", "20:52:00", { run: "2", status: "failed" }),
        { ...ev("deb", "start", "20:00:00"), sha: "ffffffffffff" },
      ],
      sha,
      now,
    );
    assert.equal(bars.length, 2);
    assert.deepEqual(
      bars.map((bar) => [bar.lane, bar.start, bar.end, bar.status]),
      [
        ["deb", t("20:40:00"), t("20:46:30"), "ok"],
        ["deb", t("20:50:00"), t("20:52:00"), "failed"],
      ],
    );
    assert.equal(pairStageEvents([ev("deb", "start", "20:40:00")], "ffffffff").length, 0);
  });

  it("draws a start with no end as running up to now, and nothing is done before its end arrives", () => {
    const [open] = stageEventBars([ev("staging-checks", "start", "20:55:00")], sha, now);
    assert.equal(open?.end, null);
    assert.equal(open?.status, "running");
    assert.equal(open?.lane, "staging-checks");
    const stale = stageEventBars(
      [ev("staging-checks", "start", "20:55:00")],
      sha,
      Date.parse(t("20:55:00")) + OPEN_STAGE_STALE_MS + 1,
    )[0];
    assert.equal(stale?.status, "unknown");
    assert.equal(stale?.end, stale?.start);
    assert.match(stale?.hint ?? "", /No end event/);
  });

  it("reads an end with no start as a mark, never a guessed duration", () => {
    const [mark] = stageEventBars([ev("deb", "end", "20:46:30")], sha, now);
    assert.equal(mark?.start, mark?.end);
    assert.match(mark?.hint ?? "", /Start not recorded/);
  });

  it("maps the logged-in checks and the banner onto their own lanes", () => {
    const bars = stageEventBars(
      [
        ev("staging-login-check", "start", "20:50:00"),
        ev("staging-login-check", "end", "20:51:00"),
        ev("prod-login-check", "start", "20:58:00"),
        ev("prod-login-check", "end", "20:58:40"),
        ev("banner-on", "start", "20:49:00"),
        ev("banner-on", "end", "20:49:05"),
        ev("banner-off", "start", "20:59:00"),
        ev("banner-off", "end", "20:59:03"),
      ],
      sha,
      now,
    );
    assert.deepEqual(bars.map((bar) => [bar.lane, bar.label]).sort(), [
      ["banner", "Banner off"],
      ["banner", "Banner on"],
      ["prod-checks", "Prod logged-in check"],
      ["staging-checks", "Staging logged-in check"],
    ]);
  });

  it("reported deb start and end replace the Forgejo deb job and the build-time mark", () => {
    const deb = job(9, "deploy-self-host.yml", "20:41:00", "20:45:00", "success", {
      name: "Build and sign deb",
      workflow: "Deploy self-hosted",
      event: "push",
    });
    const before = build({ jobs: [deb] });
    assert.equal(lane(before.bars, "deb").length, 1);
    const after = build({
      jobs: [deb],
      events: [ev("deb", "start", "20:40:00"), ev("deb", "end", "20:46:30")],
      deploys: [
        {
          id: "1",
          environment: "production",
          sha,
          shortSha: "c767907",
          startedAt: t("20:50:00"),
          finishedAt: t("20:56:00"),
          result: "ok",
          buildTime: t("20:46:30"),
          steps: [],
        },
      ],
    });
    const debs = lane(after.bars, "deb") as { start: string; end: string }[];
    assert.equal(debs.length, 1);
    assert.equal(debs[0]?.start, t("20:40:00"));
    assert.equal(debs[0]?.end, t("20:46:30"));
  });

  it("puts CI after the merge on Main CI and CI on the pull request on PR CI", () => {
    const built = build({
      jobs: [
        job(1, "ci.yml", "19:51:00", "19:59:00", "success"),
        job(2, "ci.yml", "20:35:00", "20:43:00", "success", { event: "push" }),
      ],
    });
    assert.equal(lane(built.bars, "ci").length, 1);
    assert.equal(lane(built.bars, "main-ci").length, 1);
  });

  it("draws only the wait for the merge word as idle, between real PR CI and merge times", () => {
    const built = build({ jobs: [job(1, "ci.yml", "19:51:00", "19:59:00", "success")] });
    const idle = lane(built.bars, "wait-merge") as {
      kind?: string;
      start: string;
      end: string;
      label: string;
    }[];
    assert.equal(idle.length, 1);
    assert.equal(idle[0]?.kind, "idle");
    assert.equal(idle[0]?.start, t("19:59:00"));
    assert.equal(idle[0]?.end, t("20:34:00"));
    assert.match(idle[0]?.label ?? "", /Idle: waiting for merge OK/);
    // Nothing else is marked idle, and no derived work bar fills the other gaps.
    assert.equal(built.bars.filter((bar) => bar.kind === "idle").length, 1);
  });

  it("draws no idle bar while PR CI is red, still running, or was never read", () => {
    const failed = build({ jobs: [job(1, "ci.yml", "19:51:00", "19:59:00", "failure")] });
    assert.equal(lane(failed.bars, "wait-merge").length, 0);
    const running = build({ jobs: [job(1, "ci.yml", "19:51:00", null, "")] });
    assert.equal(lane(running.bars, "wait-merge").length, 0);
    assert.equal(lane(build().bars, "wait-merge").length, 0);
  });

  it("uses the latest run of a workflow, so a red run that was re-run green still counts", () => {
    const onMain = (item: CiJob) => item.event === "push";
    const jobs = [
      job(1, "ci.yml", "19:51:00", "19:55:00", "failure"),
      job(2, "ci.yml", "19:56:00", "20:03:00", "success"),
      job(3, "security.yml", "19:51:00", "19:52:00", "success"),
      job(4, "ci.yml", "20:00:00", "20:01:00", "skipped"),
    ];
    assert.equal(prCiGreenAt(jobs, onMain), t("20:03:00"));
    assert.equal(prCiGreenAt([], onMain), null);
  });

  it("leaves the staging-to-prod gap blank when no checks were reported", () => {
    const step = (name: string, a: string, b: string) => ({
      name,
      status: "ok",
      startedAt: t(a),
      finishedAt: t(b),
      log: "",
    });
    const built = build({
      deploys: [
        {
          id: "1",
          environment: "staging",
          sha,
          shortSha: "c767907",
          startedAt: t("20:47:00"),
          finishedAt: t("20:49:00"),
          result: "ok",
          steps: [step("backup", "20:47:00", "20:47:30"), step("install", "20:48:00", "20:49:00")],
        },
        {
          id: "2",
          environment: "production",
          sha,
          shortSha: "c767907",
          startedAt: t("20:56:00"),
          finishedAt: t("20:58:00"),
          result: "ok",
          steps: [step("backup", "20:56:00", "20:56:40"), step("install", "20:57:00", "20:58:00")],
        },
      ],
    });
    assert.equal(lane(built.bars, "staging-checks").length, 0);
    assert.equal(lane(built.bars, "prod-checks").length, 0);
    const dump = lane(built.bars, "prod-dump")[0] as { start: string; end: string };
    assert.equal(dump.start, t("20:56:00"));
    assert.equal(dump.end, t("20:56:40"));
  });

  it("keeps an old step recorded as one moment as a mark, and caps an unclosed step when the deploy is over", () => {
    const base = {
      id: "1",
      environment: "production",
      sha,
      shortSha: "c767907",
      startedAt: t("20:56:00"),
    };
    const old = build({
      deploys: [
        {
          ...base,
          finishedAt: t("20:58:00"),
          result: "ok",
          steps: [
            {
              name: "backup",
              status: "ok",
              startedAt: t("20:57:00"),
              finishedAt: t("20:57:00"),
              log: "",
            },
          ],
        },
      ],
    });
    const mark = lane(old.bars, "prod-dump")[0] as { start: string; end: string; hint: string };
    assert.equal(mark.start, mark.end);
    assert.match(mark.hint, /start time was not captured/);
    const stuck = build({
      deploys: [
        {
          ...base,
          finishedAt: t("20:58:00"),
          result: "failed",
          steps: [
            {
              name: "install",
              status: "running",
              startedAt: t("20:57:00"),
              finishedAt: null,
              log: "",
            },
          ],
        },
      ],
    });
    const bar = lane(stuck.bars, "prod-install")[0] as { end: string | null; status: string };
    assert.equal(bar.end, t("20:58:00"));
    assert.equal(bar.status, "unknown");
    const live = build({
      deploys: [
        {
          ...base,
          finishedAt: null,
          result: "running",
          steps: [
            {
              name: "install",
              status: "running",
              startedAt: t("20:57:00"),
              finishedAt: null,
              log: "",
            },
          ],
        },
      ],
    });
    const running = lane(live.bars, "prod-install")[0] as { end: string | null; status: string };
    assert.equal(running.end, null);
    assert.equal(running.status, "running");
  });
});

describe("POST /api/deploy-events", () => {
  const nowMs = Date.parse("2026-12-14T21:00:00.000Z");
  const body = { sha: "C7679073AAAA", stage: "deb", phase: "start", at: "2026-12-14T20:40:00Z" };
  const call = (
    init: { token?: string; payload?: unknown; raw?: string; method?: string },
    secret = "s3cret",
  ) => {
    const stored: unknown[] = [];
    const request = new Request("https://crok.example/api/deploy-events", {
      method: init.method ?? "POST",
      headers: {
        "content-type": "application/json",
        ...(init.token === undefined ? {} : { authorization: `Bearer ${init.token}` }),
      },
      body: init.method === "GET" ? undefined : (init.raw ?? JSON.stringify(init.payload ?? body)),
    });
    return {
      stored,
      done: handleStageEvent(
        request,
        secret,
        async (event) => {
          stored.push(event);
          return "stored";
        },
        nowMs,
      ),
    };
  };

  it("is off (404) while the token is unset, and checks the bearer before reading the body", async () => {
    const off = call({ token: "x" }, "");
    assert.equal((await off.done).status, 404);
    assert.equal(off.stored.length, 0);
    assert.equal((await call({}).done).status, 401);
    assert.equal((await call({ token: "wrong" }).done).status, 401);
    assert.equal(stageEventTokenOk("Bearer s3cret", "s3cret"), true);
    assert.equal(stageEventTokenOk("Bearer s3cret ", "s3cret"), true);
    assert.equal(stageEventTokenOk(null, "s3cret"), false);
    assert.equal((await call({ token: "s3cret", method: "GET" }).done).status, 405);
  });

  it("stores a valid event and answers with what it stored, never the token", async () => {
    const ok = call({ token: "s3cret" });
    const res = await ok.done;
    assert.equal(res.status, 200);
    const json = (await res.json()) as Record<string, unknown>;
    assert.equal(json.ok, true);
    assert.equal(json.stored, true);
    assert.equal(json.sha, "c7679073aaaa");
    assert.equal(JSON.stringify(json).includes("s3cret"), false);
    assert.equal(ok.stored.length, 1);
  });

  it("refuses bad bodies without storing them", async () => {
    for (const [payload, status] of [
      [{ ...body, stage: "dump" }, 422],
      [{ ...body, phase: "middle" }, 422],
      [{ ...body, sha: "xyz" }, 422],
      [{ ...body, at: "yesterday" }, 422],
      [{ ...body, at: "2026-12-14T22:00:00Z" }, 422],
      [{ ...body, at: "2026-10-01T00:00:00Z" }, 422],
      [{ ...body, status: "maybe" }, 422],
      [{ ...body, run: "a b" }, 422],
      [[1, 2], 422],
    ] as const) {
      const bad = call({ token: "s3cret", payload });
      assert.equal((await bad.done).status, status, JSON.stringify(payload));
      assert.equal(bad.stored.length, 0);
    }
    assert.equal((await call({ token: "s3cret", raw: "{nope" }).done).status, 400);
    assert.equal(
      (await call({ token: "s3cret", raw: JSON.stringify({ note: "x".repeat(5000) }) }).done)
        .status,
      413,
    );
  });

  it("takes every stage, defaults at to now, and ignores a status sent with a start", () => {
    for (const stage of [
      "deb",
      "staging-checks",
      "staging-login-check",
      "prod-login-check",
      "banner-on",
      "banner-off",
    ]) {
      assert.equal(
        parseStageEvent({ sha: "c7679073", stage, phase: "end" }, nowMs).ok,
        true,
        stage,
      );
    }
    const parsed = parseStageEvent(
      { sha: "c7679073", stage: "deb", phase: "start", status: "failed" },
      nowMs,
    );
    assert.ok(parsed.ok);
    if (parsed.ok) {
      assert.equal(parsed.event.status, "ok");
      assert.equal(parsed.event.at, "2026-12-14T21:00:00.000Z");
    }
    const failed = parseStageEvent(
      { sha: "c7679073", stage: "deb", phase: "end", status: "failed" },
      nowMs,
    );
    assert.ok(failed.ok && failed.event.status === "failed");
  });

  it("answers 503 with a plain message when migration 0278 is not applied", async () => {
    const request = new Request("https://crok.example/api/deploy-events", {
      method: "POST",
      headers: { authorization: "Bearer s3cret" },
      body: JSON.stringify(body),
    });
    const res = await handleStageEvent(
      request,
      "s3cret",
      async () => {
        throw Object.assign(new Error("relation does not exist"), { code: "42P01" });
      },
      nowMs,
    );
    assert.equal(res.status, 503);
    assert.match(((await res.json()) as { error: string }).error, /0278/);
  });
});

describe("Pipeline queries never return undefined", () => {
  it("turns a missing host answer into an empty one with a friendly note", () => {
    for (const frame of ["hour", "day", "week"] as const) {
      for (const missing of [undefined, null, "", 0, []]) {
        const hosts = ensureHosts(missing, frame);
        assert.notEqual(hosts, undefined);
        assert.equal(hosts.timeframe, frame);
        assert.equal(hosts.note, HOSTS_EMPTY_NOTE);
        assert.deepEqual(hosts.containers, []);
        assert.deepEqual(hosts.nodes, []);
        assert.deepEqual(hosts.markers, []);
      }
      assert.equal(ensureTimeline(undefined, frame).timeframe, frame);
      assert.deepEqual(ensureTimeline(undefined, frame).bars, []);
    }
  });

  it("keeps a real answer and fills only what is missing", () => {
    const real = {
      ...emptyHosts("day", "Some containers are using saved hourly samples."),
      source: "mixed" as const,
    };
    const kept = ensureHosts(real, "day");
    assert.equal(kept.note, "Some containers are using saved hourly samples.");
    assert.equal(kept.source, "mixed");
    const partial = ensureHosts(
      { timeframe: "day", configured: true, reachable: true, containers: [{ vmid: 1 }] },
      "day",
    );
    assert.equal(partial.containers.length, 1);
    assert.deepEqual(partial.nodes, []);
    assert.equal(partial.note, null);
  });

  it("shows a readable message and never the raw query key", () => {
    const raw = new Error(
      'Query data cannot be undefined. Please make sure to return a value other than undefined from your query function. Affected query key: ["pipeline-hosts","day",false]',
    );
    const text = queryErrorMessage(raw);
    assert.equal(text.includes("pipeline-hosts"), false);
    assert.equal(text.includes("undefined"), false);
    assert.match(text, /Try again/);
    assert.match(
      queryErrorMessage(new Error('["pipeline-hosts","day",false] data is undefined')),
      /Try again/,
    );
    assert.match(queryErrorMessage(new Error("forbidden")), /install owner/);
    assert.equal(
      queryErrorMessage(new Error("Forgejo did not answer.")),
      "Forgejo did not answer.",
    );
    assert.match(queryErrorMessage(undefined), /could not be read/);
  });

  it("wraps every Pipeline query and server function", () => {
    const panel = read("src/components/pipeline-panel.tsx");
    assert.match(panel, /ensureHosts\(/);
    assert.match(panel, /queryErrorMessage\(error\)/);
    const timeline = read("src/components/pipeline-timeline.tsx");
    assert.match(timeline, /ensureHistory\(/);
    assert.match(timeline, /queryErrorMessage\(error\)/);
    assert.match(read("src/lib/pipeline.ts"), /ensureHistory\(\s*await loadHistory/);
    const fns = read("src/lib/pipeline.ts");
    assert.match(fns, /ensureHosts\(hosts, data\.timeframe\)/);
    assert.match(fns, /ensureTimeline\(/);
  });
});

describe("post-deploy backup status and stage axis", () => {
  const prodDeploy = deploy({
    id: "p1",
    environment: "production",
    result: "ok",
    startedAt: day + "T16:20:00.000Z",
    finishedAt: day + "T16:56:00.000Z",
    steps: [
      step(
        "backup",
        "ok",
        day + "T16:20:00.000Z",
        day + "T16:30:00.000Z",
        "backup pre-update.dump",
      ),
      step("install", "ok", day + "T16:30:00.000Z", day + "T16:56:00.000Z"),
    ],
  });
  const base = { sha, pulls: [pull], jobs: [], deploys: [prodDeploy], forgejoConfigured: true };

  it("says nothing about the backup until prod is installed", () => {
    const built = buildTimeline({ ...base, deploys: [], dumps: [] });
    assert.deepEqual(built.backup, { state: "none", installedAt: null, at: null });
    const stagingOnly = buildTimeline({
      ...base,
      deploys: [deploy({ id: "s1", environment: "staging", result: "ok" })],
      dumps: [{ name: "nightly.dump", at: day + "T23:00:00.000Z" }],
    });
    assert.equal(stagingOnly.backup.state, "none");
  });

  it("reads Not backed up after the prod install until a dump exists", () => {
    const built = buildTimeline({
      ...base,
      dumps: [{ name: "crok-pre-update-20260301.dump", at: day + "T17:05:00.000Z" }],
    });
    assert.deepEqual(built.backup, {
      state: "not-backed-up",
      installedAt: day + "T16:56:00.000Z",
      at: null,
    });
  });

  it("reads Backed up with the dump time once the first post-install dump exists", () => {
    const built = buildTimeline({
      ...base,
      dumps: [
        { name: "nightly-later.dump", at: day + "T23:30:00.000Z" },
        { name: "nightly.dump", at: day + "T22:30:00.000Z" },
      ],
    });
    assert.deepEqual(built.backup, {
      state: "backed-up",
      installedAt: day + "T16:56:00.000Z",
      at: day + "T22:30:00.000Z",
    });
  });

  it("never reports a backup from a dump taken before the install finished", () => {
    assert.equal(
      postDeployBackupStatus(day + "T16:56:00.000Z", [
        { name: "earlier.dump", at: day + "T16:00:00.000Z" },
      ]).state,
      "not-backed-up",
    );
    assert.equal(postDeployBackupStatus(null, []).state, "none");
  });

  it("leaves the post-deploy backup out of the axis range", () => {
    const built = buildTimeline({
      ...base,
      dumps: [{ name: "nightly.dump", at: "2026-03-02T07:30:00.000Z" }],
    });
    assert.ok(built.bars.some((bar) => bar.lane === "post-backup"));
    const range = stageAxisRange(built.bars);
    assert.ok(range);
    assert.equal(range.min, Date.parse(day + "T14:00:00.000Z"));
    assert.equal(range.max, Date.parse(day + "T16:56:00.000Z"));
    const withoutDump = stageAxisRange(buildTimeline({ ...base, dumps: [] }).bars);
    assert.deepEqual(withoutDump, range);
  });

  it("extends the axis to a stage that is still running", () => {
    const bars = buildTimeline({ ...base, dumps: [] }).bars;
    const open = {
      ...bars[0]!,
      lane: "prod-checks" as const,
      key: "open",
      start: day + "T16:57:00.000Z",
      end: null,
      status: "running" as const,
    };
    const now = day + "T17:02:00.000Z";
    const range = stageAxisRange([...bars, open], (bar) => bar.end ?? now);
    assert.equal(range?.max, Date.parse(now));
  });

  it("labels the axis left to right in time order (Hour, Day and Week use the same ticks)", () => {
    const built = buildTimeline({
      ...base,
      dumps: [{ name: "nightly.dump", at: "2026-03-02T07:30:00.000Z" }],
    });
    const range = stageAxisRange(built.bars)!;
    for (const span of [range.span, 3_600_000, 86_400_000, 7 * 86_400_000]) {
      const ticks = stageAxisTicks(range.min, span);
      assert.deepEqual(
        ticks.map((tick) => tick.anchor),
        ["start", "middle", "end"],
      );
      assert.deepEqual(
        ticks.map((tick) => tick.part),
        [0, 0.5, 1],
      );
      for (let i = 1; i < ticks.length; i++) {
        assert.ok(ticks[i]!.t > ticks[i - 1]!.t, "tick times increase left to right");
        assert.ok(ticks[i]!.part > ticks[i - 1]!.part, "tick positions move left to right");
      }
      // The middle label is the midpoint of the first and last.
      assert.equal(ticks[1]!.t - ticks[0]!.t, ticks[2]!.t - ticks[1]!.t);
    }
    const panel = read("src/components/pipeline-timeline.tsx");
    assert.match(panel, /windowTicks\(win\.start, win\.end, 5\)/);
    assert.doesNotMatch(panel, /part === 1 \? labelW \+ plot \/ 2/);
  });

  it("always marks a finished backup with a right-edge arrow whose hover gives its time and delay", () => {
    const panel = read("src/components/pipeline-timeline.tsx");
    assert.match(panel, /data-testid="pipeline-backup-later"/);
    assert.match(panel, /after prod install/);
    // 10:09 PM ET prod install, 2:30 AM ET nightly backup.
    assert.equal(
      formatStageSpan("2026-12-15T03:09:00.000Z", "2026-12-15T07:30:00.000Z"),
      "4 h 21 m",
    );
  });

  it("keeps lead time from PR opened to prod live, backup not counted", () => {
    const withDump = buildTimeline({
      ...base,
      dumps: [{ name: "nightly.dump", at: "2026-03-02T07:30:00.000Z" }],
    });
    const without = buildTimeline({ ...base, dumps: [] });
    assert.equal(withDump.leadMinutes, without.leadMinutes);
    assert.equal(withDump.leadMinutes, 176);
  });
});
