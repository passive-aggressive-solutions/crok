import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { canSeeDeploys } from "./deploys-core.ts";
import {
  buildLiveBoard,
  classifyCodingSource,
  clientRateKey,
  connectorKind,
  draftsFromCoderJob,
  encodeSse,
  eventsFromWebhook,
  formatCiMedian,
  livePipelineAccessStatus,
  openLiveStream,
  parseSseBuffer,
  sampleLiveBoard,
  stageForCheckName,
  stageTitle,
  CLOSED_DETAIL,
  makeLiveDraft,
  type CoderJobLive,
  type LiveDraft,
  type LiveStageId,
  statusShape,
  takeRate,
  webhookDeliveryId,
  webhookEventName,
  webhookForge,
  type LiveBoard,
} from "./pipeline-live-core.ts";
import { forgejoWebhookOk } from "./pipeline-live-webhook.ts";

const SECRET = "forgejo-webhook-test-secret";
const NOW = "2026-11-28T15:40:00.000Z";

function sign(body: string, secret = SECRET): string {
  return createHmac("sha256", secret).update(body, "utf8").digest("hex");
}

function headers(init: Record<string, string>): { get(name: string): string | null } {
  const map = new Map(Object.entries(init).map(([key, value]) => [key.toLowerCase(), value]));
  return { get: (name) => map.get(name.toLowerCase()) ?? null };
}

describe("coding source", () => {
  it("reads a Developer desk job as Local coder, including the coder branch", () => {
    assert.deepEqual(classifyCodingSource({ coderJobId: "job-1", branch: "feature/x" }), {
      source: "local-coder",
      label: "Local coder",
    });
    assert.equal(classifyCodingSource({ branch: "coder/330c0cdf" }).source, "local-coder");
    assert.equal(classifyCodingSource({ coderJobId: "job-1", branch: "cursor/vault" }).source, "local-coder");
  });

  it("reads sbot and cursor branches, and a recorded agent id, as Cloud agent", () => {
    assert.equal(classifyCodingSource({ branch: "sbot/live-pipeline" }).label, "Cloud agent");
    assert.equal(classifyCodingSource({ branch: "cursor/vault-legend" }).source, "cloud-agent");
    assert.equal(classifyCodingSource({ branch: "feature/plain", agentId: "bc7f3a" }).source, "cloud-agent");
  });

  it("reads everything else as Manual", () => {
    assert.equal(classifyCodingSource({}).label, "Manual");
    assert.equal(classifyCodingSource({ branch: "feature/label-align" }).source, "manual");
    assert.equal(classifyCodingSource({ branch: "coder/not-hex" }).source, "manual");
    assert.equal(classifyCodingSource({ agentId: "  " }).source, "manual");
  });
});

describe("coder job drafts", () => {
  function job(over: Partial<CoderJobLive> & Pick<CoderJobLive, "id">): CoderJobLive {
    return {
      status: "queued",
      branch: "",
      prUrl: "",
      createdAt: "2026-11-28T15:00:00.000Z",
      startedAt: null,
      finishedAt: null,
      ...over,
    };
  }

  it("shows a running job as a Coder run stage before any branch or pull request exists", () => {
    const drafts = draftsFromCoderJob(
      job({ id: "job-1", status: "running", branch: "coder/330c0cdf", startedAt: "2026-11-28T15:10:00.000Z" }),
      NOW,
    );
    assert.equal(drafts.length, 1);
    const run = drafts[0]!;
    assert.equal(run.id, "coder:job-1:run");
    assert.equal(run.stage, "coder");
    assert.equal(run.status, "running");
    assert.equal(run.branch, "coder/330c0cdf");
    assert.equal(run.source, "local-coder");
    assert.equal(run.origin, "crok");
    assert.equal(run.coderJobId, "job-1");
    assert.equal(run.occurredAt, "2026-11-28T15:10:00.000Z");
    assert.equal(run.finishedAt, null);
  });

  it("closes the stage when the job finishes and fails a cancelled job", () => {
    const done = draftsFromCoderJob(
      job({
        id: "job-2",
        status: "succeeded",
        branch: "coder/330c0cdf",
        startedAt: "2026-11-28T15:10:00.000Z",
        finishedAt: "2026-11-28T15:30:00.000Z",
      }),
      NOW,
    );
    assert.equal(done[0]!.stage, "coder");
    assert.equal(done[0]!.status, "passed");
    assert.equal(done[0]!.finishedAt, "2026-11-28T15:30:00.000Z");
    const cancelled = draftsFromCoderJob(
      job({
        id: "job-3",
        status: "cancelled",
        startedAt: "2026-11-28T15:10:00.000Z",
        finishedAt: "2026-11-28T15:20:00.000Z",
      }),
      NOW,
    );
    assert.equal(cancelled[0]!.status, "failed");
    assert.equal(cancelled[0]!.finishedAt, "2026-11-28T15:20:00.000Z");
  });

  it("keeps the branch and pull request drafts when the job has a Forgejo pull request", () => {
    const drafts = draftsFromCoderJob(
      job({
        id: "job-4",
        status: "succeeded",
        branch: "coder/330c0cdf",
        prUrl: "https://git.example.com/crok/CROK/pulls/42",
        startedAt: "2026-11-28T15:10:00.000Z",
        finishedAt: "2026-11-28T15:30:00.000Z",
      }),
      NOW,
    );
    assert.deepEqual(
      drafts.map((row) => row.stage),
      ["coder", "intake", "forgejo-pr"],
    );
  });

  it("stays off the board for a queued job that has not started", () => {
    assert.equal(draftsFromCoderJob(job({ id: "job-5" }), NOW).length, 0);
  });

  it("shows the run even when the pull request is not on Forgejo", () => {
    const drafts = draftsFromCoderJob(
      job({
        id: "job-6",
        status: "running",
        branch: "coder/330c0cdf",
        prUrl: "https://github.com/passive-aggressive-solutions/crok/pull/1",
        startedAt: "2026-11-28T15:10:00.000Z",
      }),
      NOW,
    );
    assert.deepEqual(
      drafts.map((row) => row.stage),
      ["coder"],
    );
  });

  it("puts a running coder job on the board as an active change", () => {
    const drafts = draftsFromCoderJob(
      job({ id: "job-7", status: "running", branch: "coder/330c0cdf", startedAt: "2026-11-28T15:30:00.000Z" }),
      NOW,
    );
    const board = buildLiveBoard({ drafts, now: NOW });
    assert.equal(board.changes.length, 1);
    const change = board.changes[0]!;
    const coder = change.stages.find((row) => row.id === "coder");
    assert.equal(coder?.status, "running");
    assert.equal(coder?.statusLabel, "Running");
    assert.equal(change.stateWord, "Running");
    assert.equal(change.active, true);
    assert.equal(board.counters.activeChanges, 1);
    assert.equal(board.counters.checksRunning, 0);
  });
});

describe("webhook signature", () => {
  const body = JSON.stringify({ ref: "refs/heads/cursor/vault-legend" });

  it("accepts a Forgejo signature and a GitHub sha256 prefix", () => {
    const hex = sign(body);
    assert.equal(forgejoWebhookOk(SECRET, body, headers({ "X-Forgejo-Signature": hex })), true);
    assert.equal(forgejoWebhookOk(SECRET, body, headers({ "X-Gitea-Signature": hex.toUpperCase() })), true);
    assert.equal(
      forgejoWebhookOk(SECRET, body, headers({ "X-Hub-Signature-256": `sha256=${hex}` })),
      true,
    );
    assert.equal(
      forgejoWebhookOk(SECRET, body, headers({ "X-Forgejo-Signature": hex, "X-Gitea-Signature": hex })),
      true,
    );
  });

  it("rejects a bad signature, a missing signature, a short secret, and CHANGE_ME", () => {
    const hex = sign(body);
    assert.equal(forgejoWebhookOk(SECRET, body, headers({ "X-Forgejo-Signature": sign(body, "other") })), false);
    assert.equal(forgejoWebhookOk(SECRET, body + " ", headers({ "X-Forgejo-Signature": hex })), false);
    assert.equal(forgejoWebhookOk(SECRET, body, headers({})), false);
    assert.equal(forgejoWebhookOk(SECRET, body, headers({ "X-Hub-Signature-256": "sha256=abcd" })), false);
    assert.equal(forgejoWebhookOk(SECRET, body, headers({ "X-Forgejo-Signature": hex, "X-Gitea-Signature": "00" })), false);
    assert.equal(forgejoWebhookOk("", body, headers({ "X-Forgejo-Signature": sign(body, "") })), false);
    assert.equal(forgejoWebhookOk("  ", body, headers({ "X-Forgejo-Signature": hex })), false);
    assert.equal(forgejoWebhookOk("CHANGE_ME", body, headers({ "X-Forgejo-Signature": sign(body, "CHANGE_ME") })), false);
    assert.equal(forgejoWebhookOk(undefined, body, headers({ "X-Forgejo-Signature": hex })), false);
  });
});

describe("who can open Live", () => {
  it("matches Deploys: 401 signed out, 403 for other roles, 200 for owner, developer, and IT admin", () => {
    assert.equal(livePipelineAccessStatus({ signedIn: false, seat: { role: "owner" } }), 401);
    assert.equal(livePipelineAccessStatus({ signedIn: true, seat: null }), 401);
    const refused = { role: "estimator" };
    const admin = { role: "admin" };
    assert.equal(canSeeDeploys(refused), false);
    assert.equal(canSeeDeploys(admin), false);
    assert.equal(livePipelineAccessStatus({ signedIn: true, seat: refused }), 403);
    assert.equal(livePipelineAccessStatus({ signedIn: true, seat: admin }), 403);
    for (const seat of [
      { role: "owner" },
      { role: "it_admin" },
      { role: "developer" },
      { isOwner: true, role: "viewer" },
      { isDeveloper: true, role: "viewer" },
      { softwareOwner: true, role: "viewer" },
    ]) {
      assert.equal(canSeeDeploys(seat), true);
      assert.equal(livePipelineAccessStatus({ signedIn: true, seat }), 200);
    }
  });

  it("the stream route checks the Deploys seat and the webhook route checks the signature", () => {
    const live = readFileSync(new URL("../routes/api/pipeline-live.ts", import.meta.url), "utf8");
    const hook = readFileSync(new URL("../routes/api/forgejo-webhook.ts", import.meta.url), "utf8");
    assert.match(live, /authorizeRoute\(/);
    assert.match(live, /canSeeDeploys\(/);
    assert.match(live, /text\/event-stream/);
    assert.match(live, /openLiveStream\(/);
    assert.match(hook, /forgejoWebhookOk\(/);
    assert.match(hook, /takeRate\(/);
    assert.doesNotMatch(live, /api\.cursor\.com/);
    assert.doesNotMatch(hook, /api\.cursor\.com/);
    const screen = readFileSync(new URL("../components/pipeline-live.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(screen, /setInterval\(/);
    assert.doesNotMatch(screen, /refetchInterval/);
    assert.doesNotMatch(screen, /api\.cursor\.com/);
    assert.match(screen, /usePipelineLive\(/);
    const stream = readFileSync(new URL("../components/use-pipeline-live.ts", import.meta.url), "utf8");
    assert.match(stream, /text\/event-stream/);
    assert.doesNotMatch(stream, /setInterval\(/);
    const runners = readFileSync(new URL("../components/pipeline-runners.tsx", import.meta.url), "utf8");
    assert.match(runners, /usePipelineLive\(/);
    assert.doesNotMatch(runners, /refetchInterval|fetch\(/);
  });
});

describe("webhook events", () => {
  it("names the event and the forge from the headers", () => {
    assert.equal(webhookEventName(headers({ "X-Forgejo-Event": "push" })), "push");
    assert.equal(webhookForge(headers({ "X-Forgejo-Event": "push", "X-GitHub-Event": "push" })), "forgejo");
    assert.equal(webhookForge(headers({ "X-GitHub-Event": "push" })), "github");
    assert.equal(webhookDeliveryId(headers({ "X-Forgejo-Delivery": "abc-1" })), "abc-1");
  });

  it("does not use a commit timestamp as the push time", () => {
    const github = eventsFromWebhook({
      event: "push",
      forge: "github",
      deliveryId: "gh-1",
      recordedAt: NOW,
      payload: {
        ref: "refs/heads/cursor/vault-legend",
        after: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        commits: [{ message: "Vault\n\nAgent-Id: bc7f3a", timestamp: "2026-11-28T12:00:00.000Z" }],
      },
    });
    assert.deepEqual(github, []);

    const intake = eventsFromWebhook({
      event: "push",
      forge: "forgejo",
      deliveryId: "fj-1",
      recordedAt: NOW,
      payload: {
        ref: "refs/heads/coder/330c0cdf",
        after: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        commits: [{ message: "desk", timestamp: "2026-11-28T12:00:00.000Z" }],
      },
    });
    assert.equal(intake[0]?.stage, "intake");
    assert.equal(intake[0]?.origin, "forgejo-actions");
    assert.equal(intake[0]?.occurredAt, null);
    assert.equal(intake[0]?.source, "local-coder");
    assert.equal(intake.length, 1);
  });

  it("uses pull request times only when Forgejo sent them", () => {
    const opened = eventsFromWebhook({
      event: "pull_request",
      forge: "forgejo",
      deliveryId: "pr-1",
      recordedAt: NOW,
      payload: {
        action: "opened",
        pull_request: {
          number: 41,
          title: "Align",
          created_at: "not a date",
          head: { ref: "feature/label-align", sha: "cccccccccccccccccccccccccccccccccccccccc" },
        },
      },
    });
    assert.equal(opened[0]?.stage, "forgejo-pr");
    assert.equal(opened[0]?.occurredAt, null);
    assert.equal(opened[0]?.source, "manual");
    assert.equal(opened[0]?.prNumber, 41);

    const dated = eventsFromWebhook({
      event: "pull_request",
      forge: "forgejo",
      deliveryId: "pr-2",
      recordedAt: NOW,
      payload: {
        action: "opened",
        pull_request: {
          number: 42,
          title: "Align",
          created_at: "2026-11-28T15:22:00.000Z",
          head: { ref: "sbot/live-pipeline", sha: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" },
        },
      },
    });
    assert.equal(dated[0]?.occurredAt, "2026-11-28T15:22:00.000Z");
    assert.equal(dated[0]?.source, "cloud-agent");

    const merged = eventsFromWebhook({
      event: "pull_request",
      forge: "forgejo",
      deliveryId: "pr-3",
      recordedAt: NOW,
      payload: {
        action: "closed",
        pull_request: {
          number: 42,
          merged: true,
          merged_at: "2026-11-28T16:00:00.000Z",
          head: { ref: "sbot/live-pipeline", sha: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" },
          merge_commit_sha: "ffffffffffffffffffffffffffffffffffffffff",
        },
      },
    });
    assert.equal(merged[0]?.stage, "merge");
    assert.equal(merged[0]?.occurredAt, "2026-11-28T16:00:00.000Z");
    assert.equal(
      eventsFromWebhook({
        event: "pull_request",
        forge: "github",
        deliveryId: "pr-gh",
        recordedAt: NOW,
        payload: {
          action: "opened",
          pull_request: { number: 1, head: { ref: "cursor/x", sha: "abc" } },
        },
      }).length,
      0,
    );
  });

  it("maps each of the eight checks and a deb job", () => {
    const names: [string, string][] = [
      ["Schema drift", "ci-schema"],
      ["Typecheck", "ci-typecheck"],
      ["Tests (1/3)", "ci-tests-1"],
      ["Tests (2/3)", "ci-tests-2"],
      ["Tests (3/3)", "ci-tests-3"],
      ["Production build", "ci-build"],
      ["typecheck · test · build", "ci-gate"],
      ["Security scan", "ci-security"],
      ["Build and sign deb", "deb"],
    ];
    for (const [name, stage] of names) assert.equal(stageForCheckName(name), stage);
    assert.equal(stageForCheckName("Install dependencies"), null);

    const job = eventsFromWebhook({
      event: "workflow_job",
      forge: "forgejo",
      deliveryId: "job-9",
      recordedAt: NOW,
      payload: {
        workflow_job: {
          name: "Tests (2/3)",
          head_branch: "feature/label-align",
          head_sha: "cccccccccccccccccccccccccccccccccccccccc",
          status: "completed",
          conclusion: "success",
          started_at: "2026-11-28T14:07:00.000Z",
          completed_at: "2026-11-28T14:16:00.000Z",
        },
      },
    });
    assert.equal(job[0]?.stage, "ci-tests-2");
    assert.equal(job[0]?.status, "passed");
    assert.equal(job[0]?.origin, "forgejo-actions");
    assert.equal(job[0]?.occurredAt, "2026-11-28T14:07:00.000Z");
    assert.equal(job[0]?.finishedAt, "2026-11-28T14:16:00.000Z");

    const missingClock = eventsFromWebhook({
      event: "status",
      forge: "forgejo",
      deliveryId: "st-1",
      recordedAt: NOW,
      payload: { sha: "cccccccccccccccccccccccccccccccccccccccc", state: "pending", context: "Security scan" },
    });
    assert.equal(missingClock[0]?.status, "running");
    assert.equal(missingClock[0]?.occurredAt, null);
    assert.equal(missingClock[0]?.stage, "ci-security");
  });
});

describe("the live board", () => {
  it("counts the sample, keeps unknown times, and links history only with a sha", () => {
    const board = sampleLiveBoard(NOW);
    assert.equal(board.counters.activeChanges, 3);
    assert.equal(board.counters.checksRunning, 2);
    assert.equal(board.counters.medianCiLabel, "12 m 0 s");
    assert.equal(board.counters.lastDeployAt, "2026-11-28T13:10:00.000Z");
    const local = board.changes.find((row) => row.source === "local-coder");
    const cloud = board.changes.find((row) => row.source === "cloud-agent");
    const manual = board.changes.find((row) => row.branch === "feature/label-align");
    assert.equal(local?.sourceLabel, "Local coder");
    assert.equal(cloud?.sourceLabel, "Cloud agent");
    assert.equal(manual?.sourceLabel, "Manual");
    assert.equal(local?.stages.find((row) => row.id === "intake")?.at, null);
    assert.equal(local?.stages.find((row) => row.id === "intake")?.statusLabel, "Passed");
    assert.equal(cloud?.stages.find((row) => row.id === "intake")?.at, null);
    assert.equal(cloud?.stages.find((row) => row.id === "intake")?.statusLabel, "Passed");
    assert.ok(manual?.origins.includes("Forgejo"));
    assert.equal(
      board.changes.flatMap((row) => row.stages).some((row) => (row.id as string) === "agent" || (row.id as string) === "github-push"),
      false,
    );
    assert.equal(local?.historySha.length, 40);
    assert.equal(statusShape("running"), "square");
    assert.equal(statusShape("passed"), "check");
    assert.equal(statusShape("failed"), "diamond");
    assert.equal(statusShape("waiting"), "circle");
    assert.equal(statusShape("not-reported"), "na");
    assert.equal(connectorKind("running"), "dash-move");
    assert.equal(connectorKind("not-reported"), "dotted");
    const shipped = board.changes.find((row) => row.sha.startsWith("ddddddd"));
    assert.equal(shipped?.active, false);
    assert.equal(shipped?.stages.find((row) => row.id === "post-backup")?.status, "passed");
    assert.ok(board.events.some((row) => row.at == null && row.originLabel === "Forgejo"));
  });

  it("says Not reported when no check has both clocks", () => {
    assert.equal(formatCiMedian(null), "Not reported");
    const board = buildLiveBoard({ drafts: [], now: NOW, webhookConfigured: false });
    assert.equal(board.counters.medianCiLabel, "Not reported");
    assert.equal(board.counters.lastDeployAt, null);
    assert.equal(board.webhookConfigured, false);
    assert.equal(board.changes.length, 0);
  });
});

describe("rate limit", () => {
  it("stops the address after the window fills and names the client", () => {
    const state = new Map<string, number[]>();
    for (let i = 0; i < 3; i += 1) assert.equal(takeRate(state, "10.0.0.8", 1_000 + i, 3, 60_000).ok, true);
    const blocked = takeRate(state, "10.0.0.8", 1_100, 3, 60_000);
    assert.equal(blocked.ok, false);
    assert.ok(blocked.retryAfterSec >= 1);
    assert.equal(takeRate(state, "10.0.0.9", 1_100, 3, 60_000).ok, true);
    assert.equal(clientRateKey(headers({ "CF-Connecting-IP": ["192", "168", "15", "10"].join(".") + ", 10.0.0.1" })), ["192", "168", "15", "10"].join(".") + ", 10.0.0.1".slice(0, 80));
    assert.equal(clientRateKey(headers({ "X-Forwarded-For": "203.0.113.4, 10.1.1.1" })), "203.0.113.4");
    assert.equal(clientRateKey(headers({})), "unknown");
  });
});

describe("SSE stream", () => {
  it("sends a snapshot and then a pushed board", async () => {
    const initial = sampleLiveBoard(NOW);
    let push: (board: LiveBoard) => void = () => {};
    const stream = openLiveStream(
      initial,
      (send) => {
        push = send;
        return () => {};
      },
      { pingMs: 60_000 },
    );
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    const frames: { event: string; data: string }[] = [];
    while (frames.length < 1) {
      const chunk = await reader.read();
      assert.equal(chunk.done, false);
      buf += decoder.decode(chunk.value, { stream: true });
      const parsed = parseSseBuffer(buf);
      buf = parsed.rest;
      frames.push(...parsed.frames);
    }
    assert.equal(frames[0]?.event, "snapshot");
    assert.equal(JSON.parse(frames[0]!.data).counters.activeChanges, 3);
    assert.match(buf.length >= 0 ? encodeSse("board", { ok: true }) : "", /event: board/);
    const next = buildLiveBoard({ drafts: [], now: NOW });
    push(next);
    while (frames.length < 2) {
      const chunk = await reader.read();
      assert.equal(chunk.done, false);
      buf += decoder.decode(chunk.value, { stream: true });
      const parsed = parseSseBuffer(buf);
      buf = parsed.rest;
      frames.push(...parsed.frames);
    }
    assert.equal(frames[1]?.event, "board");
    assert.equal(JSON.parse(frames[1]!.data).counters.activeChanges, 0);
    await reader.cancel();
  });
});

describe("the live board tells idle and finished changes from work in progress", () => {
  const SHA_OLD = "2a8ba5c000000000000000000000000000000000";
  const SHA_NEW = "98af3b6000000000000000000000000000000000";
  const SHA_OPEN = "1111111000000000000000000000000000000000";
  function d(sha: string, stage: LiveStageId, status: LiveDraft["status"], at: string, over: Partial<LiveDraft> = {}): LiveDraft {
    return makeLiveDraft({
      id: `${sha.slice(0, 7)}:${stage}:${status}`,
      stage,
      sha,
      status,
      source: "manual",
      origin: "crok",
      title: sha.slice(0, 7),
      occurredAt: at,
      finishedAt: at,
      recordedAt: at,
      ...over,
    });
  }
  const NOWX = "2026-12-14T23:00:00.000Z";

  it("never shows a later step passed while an earlier one looks pending", () => {
    const board = buildLiveBoard({
      drafts: [
        d(SHA_OLD, "merge", "passed", "2026-12-14T20:00:00.000Z"),
        d(SHA_OLD, "prod-dump", "passed", "2026-12-14T20:10:00.000Z"),
        d(SHA_OLD, "prod-install", "passed", "2026-12-14T20:12:00.000Z"),
        // The deploy rows say staging was skipped. That is not waiting.
        d(SHA_OLD, "staging-install", "waiting", "2026-12-14T20:05:00.000Z", { detail: "skipped" }),
      ],
      now: NOWX,
      webhookConfigured: true,
    });
    const change = board.changes[0]!;
    const sequential = change.stages.filter((row) => row.group !== "CI");
    sequential.forEach((row, i) => {
      if (row.status !== "waiting") return;
      assert.equal(
        sequential.slice(i + 1).some((later) => later.status === "passed"),
        false,
        `${row.label} looks pending while a later step passed`,
      );
    });
    const get = (id: string) => change.stages.find((row) => row.id === id)!;
    assert.equal(get("intake").status, "not-reported");
    assert.equal(get("forgejo-pr").status, "not-reported");
    assert.equal(get("deb").status, "not-reported");
    assert.equal(get("staging-install").status, "not-reported");
    assert.equal(get("staging-install").shape, "na");
    assert.equal(get("ci-gate").status, "not-reported");
    assert.equal(get("post-backup").status, "waiting");
    assert.match(change.summary, /not reported/);
    assert.doesNotMatch(change.summary, /12 waiting/);
  });

  it("labels every dot with its step name and why a step is not reported", () => {
    const board = buildLiveBoard({
      drafts: [d(SHA_OLD, "prod-install", "passed", "2026-12-14T20:12:00.000Z")],
      now: NOWX,
      webhookConfigured: true,
    });
    for (const row of board.changes[0]!.stages) {
      assert.ok(stageTitle(row).startsWith(`${row.label}: ${row.statusLabel}`));
    }
    const pr = board.changes[0]!.stages.find((row) => row.id === "forgejo-pr")!;
    assert.match(stageTitle(pr), /^PR opened: Not reported\. No report was received/);
  });

  it("marks a superseded change done and counts only live work as active", () => {
    const board = buildLiveBoard({
      drafts: [
        d(SHA_OLD, "merge", "passed", "2026-12-14T20:00:00.000Z"),
        d(SHA_OLD, "prod-install", "passed", "2026-12-14T20:12:00.000Z"),
        d(SHA_NEW, "merge", "passed", "2026-12-14T21:00:00.000Z"),
        d(SHA_NEW, "prod-install", "passed", "2026-12-14T21:20:00.000Z"),
        d(SHA_OPEN, "ci-typecheck", "running", "2026-12-14T22:50:00.000Z"),
      ],
      now: NOWX,
      webhookConfigured: true,
    });
    const by = (sha: string) => board.changes.find((row) => row.sha === sha)!;
    assert.equal(by(SHA_OLD).state, "superseded");
    assert.equal(by(SHA_OLD).stateWord, "Superseded");
    assert.match(by(SHA_OLD).stateNote, /Prod now runs 98af3b6/);
    assert.equal(by(SHA_OLD).active, false);
    assert.equal(by(SHA_NEW).state, "deployed");
    assert.equal(by(SHA_NEW).active, false);
    assert.equal(by(SHA_OPEN).state, "running");
    assert.equal(by(SHA_OPEN).active, true);
    assert.equal(board.counters.activeChanges, 1);
    assert.doesNotMatch(by(SHA_OLD).summary, /In progress/);
    assert.match(by(SHA_OLD).summary, /^Superseded/);
  });

  it("shows a change merged but not yet deployed as still in progress", () => {
    const board = buildLiveBoard({
      drafts: [d(SHA_OPEN, "merge", "passed", "2026-12-14T22:40:00.000Z")],
      now: NOWX,
      webhookConfigured: true,
    });
    assert.equal(board.changes[0]!.stateWord, "Merged, deploy pending");
    assert.equal(board.changes[0]!.active, true);
  });

  it("calls a change nobody has reported on for hours Idle, not In progress", () => {
    const board = buildLiveBoard({
      drafts: [d(SHA_OPEN, "forgejo-pr", "passed", "2026-12-14T15:00:00.000Z", { prNumber: 114 })],
      now: NOWX,
      webhookConfigured: true,
    });
    const change = board.changes[0]!;
    assert.equal(change.state, "idle");
    assert.equal(change.stateWord, "Idle");
    assert.match(change.stateNote, /8 hours/);
    assert.equal(change.active, false);
    assert.equal(board.counters.activeChanges, 0);
  });

  it("reads a pull request closed without a merge as Closed", () => {
    const sha = "2222222000000000000000000000000000000000";
    const opened = eventsFromWebhook({
      event: "pull_request",
      forge: "forgejo",
      deliveryId: "open-118",
      recordedAt: "2026-12-14T22:30:00.000Z",
      payload: {
        action: "opened",
        pull_request: { number: 118, title: "Old batch", head: { ref: "sbot/old-batch", sha } },
      },
    });
    const closed = eventsFromWebhook({
      event: "pull_request",
      forge: "forgejo",
      deliveryId: "close-118",
      recordedAt: "2026-12-14T22:45:00.000Z",
      payload: {
        action: "closed",
        pull_request: {
          number: 118,
          merged: false,
          closed_at: "2026-12-14T22:44:00.000Z",
          title: "Old batch",
          head: { ref: "sbot/old-batch", sha },
        },
      },
    });
    assert.equal(closed[0]?.stage, "merge");
    assert.equal(closed[0]?.status, "not-reported");
    assert.equal(closed[0]?.detail, CLOSED_DETAIL);
    const board = buildLiveBoard({ drafts: [...opened, ...closed], now: NOWX, webhookConfigured: true });
    assert.equal(board.changes[0]!.state, "closed");
    assert.equal(board.changes[0]!.stateWord, "Closed");
    assert.equal(board.changes[0]!.active, false);
    assert.equal(board.counters.activeChanges, 0);
  });

  it("treats a skipped deploy step as not reported, not waiting", () => {
    assert.equal(statusShape("not-reported"), "na");
    assert.notEqual(statusShape("not-reported"), statusShape("waiting"));
  });
});
