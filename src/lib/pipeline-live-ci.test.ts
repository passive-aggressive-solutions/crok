import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildLiveBoard, stageForCheckName } from "./pipeline-live-core.ts";
import {
  READ_FAILED_NOTE,
  RUN_ONLY_NOTE,
  commitStatusUrl,
  draftsFromActionRun,
  draftsFromCommitStatus,
  forgejoTarget,
  isActionRunEvent,
  parseActionRun,
} from "./pipeline-live-ci.ts";
import { readCommitChecks } from "./pipeline-live-ci.server.ts";
import { readMetricsEnv } from "./pipeline-env.ts";
import { forgejoWebhookOk } from "./pipeline-live-webhook.ts";

const SECRET = "forgejo-webhook-test-secret";
const NOW = "2026-11-29T12:00:00.000Z";
const SHA = "c044e72e943dc3e9ba1a583e8665aa489df83259";

/** Shaped like Forgejo 15.0.12 api.ActionPayload (modules/structs/hook.go, action.go). */
function runPayload(over: { action?: string; status?: string; workflow?: string; pr?: boolean } = {}) {
  const pr = over.pr ?? true;
  return {
    action: over.action ?? "success",
    prior_status: "running",
    run: {
      id: 9041,
      title: "Live CI",
      repository: { id: 1, full_name: "crok/CROK" },
      workflow_id: over.workflow ?? "ci.yml",
      index_in_repo: 412,
      trigger_user: { login: "sbot" },
      ScheduleID: 0,
      prettyref: pr ? "#18" : "sbot/live-ci",
      is_ref_deleted: false,
      commit_sha: SHA,
      is_fork_pull_request: false,
      need_approval: false,
      approved_by: 0,
      event: pr ? "pull_request" : "push",
      event_payload: pr
        ? JSON.stringify({ action: "opened", number: 18, pull_request: { number: 18, head: { ref: "sbot/live-ci", sha: SHA } } })
        : JSON.stringify({ ref: "refs/heads/sbot/live-ci", after: SHA }),
      trigger_event: pr ? "pull_request" : "push",
      status: over.status ?? "success",
      started: "2026-11-29T11:40:00Z",
      stopped: "2026-11-29T11:52:30Z",
      created: "2026-11-29T11:39:00Z",
      updated: "2026-11-29T11:52:30Z",
      duration: 750000000000,
      html_url: "https://forge.example/crok/CROK/actions/runs/412",
    },
    last_run: null,
  };
}

function statusRow(context: string, status: string, description: string) {
  return {
    id: 1,
    status,
    target_url: "",
    description,
    url: "",
    context,
    creator: null,
    created_at: "2026-11-29T11:40:00Z",
    updated_at: "2026-11-29T11:45:00Z",
  };
}

const COMBINED = {
  state: "pending",
  sha: SHA,
  total_count: 8,
  statuses: [
    statusRow("CI / Schema drift (pull_request)", "success", "Successful in 1m2s"),
    statusRow("CI / Typecheck (pull_request)", "success", "Successful in 2m"),
    statusRow("CI / Tests (1/3) (pull_request)", "failure", "Failing after 3m"),
    statusRow("CI / Tests (2/3) (pull_request)", "pending", "Has started running"),
    statusRow("CI / Tests (3/3) (pull_request)", "pending", "Waiting to run"),
    statusRow("CI / Production build (pull_request)", "success", "Successful in 4m"),
    statusRow("CI / typecheck · test · build (pull_request)", "pending", "Blocked by required conditions"),
    statusRow("Security / Security scan (pull_request)", "error", "Has been cancelled"),
    statusRow("Other / Lint (push)", "success", "Successful in 1s"),
  ],
};

describe("Forgejo action_run webhooks", () => {
  it("only the three Forgejo 15 run events are run events", () => {
    assert.equal(isActionRunEvent("action_run_success"), true);
    assert.equal(isActionRunEvent("action_run_failure"), true);
    assert.equal(isActionRunEvent("ACTION_RUN_RECOVER"), true);
    assert.equal(isActionRunEvent("workflow_job"), false);
    assert.equal(isActionRunEvent("status"), false);
  });

  it("the run body is accepted only with a matching signature", () => {
    const body = JSON.stringify(runPayload());
    const hex = createHmac("sha256", SECRET).update(body, "utf8").digest("hex");
    const ok = new Map([["x-forgejo-signature", hex], ["x-forgejo-event", "action_run_success"]]);
    const bad = new Map([["x-forgejo-signature", "0".repeat(64)], ["x-forgejo-event", "action_run_success"]]);
    assert.equal(forgejoWebhookOk(SECRET, body, { get: (n) => ok.get(n.toLowerCase()) ?? null }), true);
    assert.equal(forgejoWebhookOk(SECRET, body, { get: (n) => bad.get(n.toLowerCase()) ?? null }), false);
    assert.equal(forgejoWebhookOk(SECRET, body, { get: () => null }), false);
  });

  it("action_run_success maps to the pull request head, branch, and every CI check passed", () => {
    const info = parseActionRun("action_run_success", runPayload());
    assert.ok(info);
    assert.equal(info.sha, SHA);
    assert.equal(info.branch, "sbot/live-ci");
    assert.equal(info.prNumber, 18);
    assert.equal(info.workflow, "ci");
    assert.equal(info.repo, "crok/CROK");
    assert.equal(info.startedAt, "2026-11-29T11:40:00.000Z");
    const drafts = draftsFromActionRun(info, { recordedAt: NOW, perCheck: false });
    assert.deepEqual(
      drafts.map((row) => row.stage),
      ["ci-schema", "ci-typecheck", "ci-tests-1", "ci-tests-2", "ci-tests-3", "ci-build", "ci-gate"],
    );
    for (const row of drafts) {
      assert.equal(row.status, "passed");
      assert.equal(row.origin, "forgejo-actions");
      assert.equal(row.source, "cloud-agent");
      assert.equal(row.id, `run:9041:${row.stage}`);
      assert.equal(row.title, "");
      assert.match(row.detail, /^CI run 412 passed \| /);
      assert.ok(row.detail.endsWith(RUN_ONLY_NOTE));
    }
  });

  it("a push run uses prettyref as the branch and no pull request", () => {
    const info = parseActionRun("action_run_success", runPayload({ pr: false }));
    assert.equal(info?.branch, "sbot/live-ci");
    assert.equal(info?.prNumber, null);
  });

  it("action_run_failure marks only the summary check failed, and cancelled says so", () => {
    const info = parseActionRun("action_run_failure", runPayload({ action: "failure", status: "failure" }));
    assert.ok(info);
    const drafts = draftsFromActionRun(info, { recordedAt: NOW, perCheck: true });
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0]?.stage, "ci-gate");
    assert.equal(drafts[0]?.status, "failed");
    assert.equal(drafts[0]?.detail, "CI run 412 failed");
    const sec = parseActionRun("action_run_failure", runPayload({ action: "failure", status: "cancelled", workflow: "security.yml" }));
    const secDrafts = draftsFromActionRun(sec!, { recordedAt: NOW, perCheck: true });
    assert.equal(secDrafts[0]?.stage, "ci-security");
    assert.equal(secDrafts[0]?.detail, "Security run 412 cancelled");
  });

  it("action_run_recover is a pass on the same rows as the success delivery", () => {
    const info = parseActionRun("action_run_recover", runPayload({ action: "recover" }));
    const drafts = draftsFromActionRun(info!, { recordedAt: NOW, perCheck: true });
    assert.equal(drafts.length, 7);
    assert.ok(drafts.every((row) => row.status === "passed" && row.id.startsWith("run:9041:")));
    assert.match(drafts[0]!.detail, /passed after the last run failed/);
  });

  it("an unknown workflow, a missing run, or a bad SHA adds nothing", () => {
    const other = parseActionRun("action_run_success", runPayload({ workflow: "release.yml" }));
    assert.deepEqual(draftsFromActionRun(other!, { recordedAt: NOW, perCheck: true }), []);
    assert.equal(parseActionRun("action_run_success", { action: "success" }), null);
    assert.equal(parseActionRun("push", runPayload()), null);
    const bad = runPayload({ pr: false });
    bad.run.commit_sha = "not-a-sha";
    bad.run.prettyref = "../../etc";
    assert.equal(parseActionRun("action_run_success", bad), null);
  });

  it("the board shows the run row and the run-only note", () => {
    const info = parseActionRun("action_run_success", runPayload());
    const board = buildLiveBoard({ drafts: draftsFromActionRun(info!, { recordedAt: NOW, perCheck: false }), now: NOW });
    const change = board.changes[0]!;
    assert.equal(change.prNumber, 18);
    assert.equal(change.ciRuns.length, 1);
    assert.equal(change.ciRuns[0]?.label, "CI run 412 passed");
    assert.equal(change.ciRuns[0]?.statusLabel, "Passed");
    assert.equal(change.ciRuns[0]?.note, RUN_ONLY_NOTE);
    assert.equal(change.stages.find((row) => row.id === "ci-security")?.status, "waiting");
    assert.notEqual(change.title, "");
  });
});

describe("commit status read", () => {
  it("Forgejo contexts map onto the eight checks", () => {
    assert.equal(stageForCheckName("CI / Typecheck (pull_request)"), "ci-typecheck");
    assert.equal(stageForCheckName("CI / Tests (3/3) (push)"), "ci-tests-3");
    assert.equal(stageForCheckName("CI / typecheck · test · build (pull_request)"), "ci-gate");
    assert.equal(stageForCheckName("Security / Security scan (pull_request)"), "ci-security");
    assert.equal(stageForCheckName("Other / Lint (push)"), null);
  });

  it("parses each status into a word state and keeps unknown contexts off", () => {
    const read = draftsFromCommitStatus(COMBINED, { sha: SHA, branch: "sbot/live-ci", prNumber: 18, recordedAt: NOW });
    const by = new Map(read.drafts.map((row) => [row.stage, row]));
    assert.equal(read.seen, 8);
    assert.equal(read.pending, true);
    assert.equal(by.get("ci-schema")?.status, "passed");
    assert.equal(by.get("ci-schema")?.detail, "Successful in 1m2s");
    assert.equal(by.get("ci-schema")?.finishedAt, "2026-11-29T11:45:00.000Z");
    assert.equal(by.get("ci-tests-1")?.status, "failed");
    assert.equal(by.get("ci-tests-2")?.status, "running");
    assert.equal(by.get("ci-tests-2")?.finishedAt, null);
    assert.equal(by.get("ci-tests-3")?.status, "waiting");
    assert.equal(by.get("ci-gate")?.status, "waiting");
    assert.equal(by.get("ci-security")?.status, "failed");
    assert.equal(by.get("ci-typecheck")?.id, `chk:${SHA}:ci-typecheck`);
    assert.ok(read.drafts.every((row) => row.prNumber === 18 && row.title === ""));
  });

  it("all finished is not pending, and an empty list is still pending", () => {
    const done = draftsFromCommitStatus(
      { state: "success", statuses: [statusRow("CI / Typecheck (pull_request)", "success", "Successful in 2m")] },
      { sha: SHA, branch: "", prNumber: null, recordedAt: NOW },
    );
    assert.equal(done.pending, false);
    const none = draftsFromCommitStatus({ state: "", statuses: [] }, { sha: SHA, branch: "", prNumber: null, recordedAt: NOW });
    assert.equal(none.pending, true);
    assert.equal(draftsFromCommitStatus("nonsense", { sha: SHA, branch: "", prNumber: null, recordedAt: NOW }).seen, 0);
  });

  it("the newest report wins over an older failure on the board", () => {
    const first = draftsFromCommitStatus(
      { statuses: [statusRow("CI / Typecheck (pull_request)", "failure", "Failing after 1m")] },
      { sha: SHA, branch: "sbot/live-ci", prNumber: 18, recordedAt: "2026-11-29T11:50:00.000Z" },
    ).drafts;
    const newer = "d".repeat(40);
    const second = draftsFromCommitStatus(
      { statuses: [statusRow("CI / Typecheck (pull_request)", "pending", "Has started running")] },
      { sha: newer, branch: "sbot/live-ci", prNumber: 18, recordedAt: "2026-11-29T11:55:00.000Z" },
    ).drafts;
    const board = buildLiveBoard({ drafts: [...first, ...second], now: NOW });
    assert.equal(board.changes[0]?.stages.find((row) => row.id === "ci-typecheck")?.status, "running");
    assert.equal(board.counters.checksRunning, 1);
  });
});

describe("Forgejo reader", () => {
  const env = (over: Record<string, string> = {}) =>
    readMetricsEnv({ CROK_FORGEJO_READ_TOKEN: "read-token-value-123", ...over } as NodeJS.ProcessEnv);

  it("calls only the configured Forgejo origin with the token header and a timeout", async () => {
    const calls: { url: string; headers: Record<string, string>; timeoutMs: number }[] = [];
    const result = await readCommitChecks(
      { sha: SHA, branch: "sbot/live-ci", prNumber: 18 },
      {
        env: env(),
        now: () => NOW,
        request: async (url, init) => {
          calls.push({ url, headers: init.headers, timeoutMs: init.timeoutMs });
          return { status: 200, body: JSON.stringify(COMBINED) };
        },
      },
    );
    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, `https://192.0.2.27/api/v1/repos/crok/CROK/commits/${SHA}/status?limit=50`);
    assert.equal(calls[0]?.headers.authorization, "token read-token-value-123");
    assert.ok((calls[0]?.timeoutMs ?? 0) > 0 && (calls[0]?.timeoutMs ?? 99999) <= 10000);
  });

  it("missing token falls back to run results without any request", async () => {
    let called = false;
    const result = await readCommitChecks(
      { sha: SHA, branch: "", prNumber: null },
      { env: readMetricsEnv({} as NodeJS.ProcessEnv), request: async () => ((called = true), { status: 200, body: "{}" }) },
    );
    assert.deepEqual(result, { ok: false, reason: "no-token" });
    assert.equal(called, false);
    const blank = await readCommitChecks(
      { sha: SHA, branch: "", prNumber: null },
      { env: readMetricsEnv({ CROK_FORGEJO_READ_TOKEN: "CHANGE_ME" } as NodeJS.ProcessEnv), request: async () => ((called = true), { status: 200, body: "{}" }) },
    );
    assert.deepEqual(blank, { ok: false, reason: "no-token" });
    assert.equal(called, false);
    assert.match(RUN_ONLY_NOTE, /Run result only/);
    assert.match(READ_FAILED_NOTE, /Run result only/);
  });

  it("refuses any other host, a credential in the URL, a path, http, or a bad ref", async () => {
    for (const url of [
      "https://evil.example",
      "http://192.0.2.27",
      "https://user:pw@192.0.2.27",
      "https://192.0.2.27" + "/crok",
      "https://192.0.2.27" + ":8443",
      "https://169.254.169.254",
    ]) {
      assert.equal(forgejoTarget({ url }), null, url);
      let called = false;
      const result = await readCommitChecks(
        { sha: SHA, branch: "", prNumber: null },
        { env: env({ CROK_FORGEJO_URL: url }), request: async () => ((called = true), { status: 200, body: "{}" }) },
      );
      assert.deepEqual(result, { ok: false, reason: "bad-target" }, url);
      assert.equal(called, false, url);
    }
    const target = forgejoTarget({});
    assert.deepEqual(target, { origin: "https://192.0.2.27", repo: "crok/CROK" });
    assert.equal(commitStatusUrl(target!, "main"), null);
    assert.equal(commitStatusUrl(target!, `${SHA}/../../admin`), null);
    assert.equal(commitStatusUrl({ origin: "https://evil.example", repo: "crok/CROK" }, SHA), null);
    assert.equal(commitStatusUrl({ origin: "https://192.0.2.27", repo: "../x" }, SHA), null);
    assert.equal(forgejoTarget({ url: "https://git.example.com", repo: "a/b" })?.origin, "https://git.example.com");
  });

  it("a refused token, a bad answer, or a thrown error is a fallback, and the token is not in the result", async () => {
    const refused = await readCommitChecks({ sha: SHA, branch: "", prNumber: null }, { env: env(), request: async () => ({ status: 401, body: "" }) });
    assert.deepEqual(refused, { ok: false, reason: "refused" });
    const junk = await readCommitChecks({ sha: SHA, branch: "", prNumber: null }, { env: env(), request: async () => ({ status: 200, body: "<html>" }) });
    assert.deepEqual(junk, { ok: false, reason: "unreachable" });
    const thrown = await readCommitChecks(
      { sha: SHA, branch: "", prNumber: null },
      { env: env(), request: async () => { throw new Error("read-token-value-123 timeout"); } },
    );
    assert.deepEqual(thrown, { ok: false, reason: "unreachable" });
    assert.doesNotMatch(JSON.stringify([refused, junk, thrown]), /read-token-value-123/);
  });

  it("the receiver handles the run events and reads checks after the response, and logs no secret", () => {
    const hook = readFileSync(new URL("../routes/api/forgejo-webhook.ts", import.meta.url), "utf8");
    assert.match(hook, /isActionRunEvent\(/);
    assert.match(hook, /parseActionRun\(/);
    assert.match(hook, /void noteCommitChecks\(/);
    assert.doesNotMatch(hook, /console\.(log|info|warn|error)/);
    const server = readFileSync(new URL("./pipeline-live-ci.server.ts", import.meta.url), "utf8");
    assert.match(server, /AbortSignal\.timeout\(/);
    assert.match(server, /redirect: "error"/);
    assert.doesNotMatch(server, /console\.[a-z]+\([^)]*(token|url|body)/i);
  });
});
