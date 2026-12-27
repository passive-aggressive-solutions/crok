import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  SOAK_TASKS,
  classifySoak,
  fillTask,
  parseList,
  parseSoakLines,
  pickSoakRun,
  soakBranch,
  soakLine,
  soakPathsSafe,
  soakPrompt,
  soakRunId,
  soakSummaryText,
  summarizeSoak,
  type SoakOutcome,
  type SoakRecord,
} from "./coder-soak-core.ts";
import { aiderMessage, argsStayNarrow } from "./coder-desk-core.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const base: SoakOutcome = {
  exitCode: 0,
  signal: null,
  timedOut: false,
  yielded: false,
  changedFiles: ["docs/ui-reuse.md"],
  allowedFiles: ["docs/ui-reuse.md"],
  expectOk: true,
  checkOk: true,
  log: "",
};

describe("coder soak tasks", () => {
  it("alternates Fast and Heavy, then rotates engines and tasks", () => {
    const picks = Array.from({ length: 8 }, (_, n) => pickSoakRun(n, ["fast", "heavy"], ["aider", "opencode"]));
    assert.deepEqual(
      picks.map((p) => p.tier),
      ["fast", "heavy", "fast", "heavy", "fast", "heavy", "fast", "heavy"],
    );
    assert.deepEqual(
      picks.map((p) => p.engine),
      ["aider", "aider", "opencode", "opencode", "aider", "aider", "opencode", "opencode"],
    );
    assert.equal(picks[0]!.task.slug, SOAK_TASKS[0]!.slug);
    assert.equal(picks[4]!.task.slug, SOAK_TASKS[1]!.slug);
    assert.throws(() => pickSoakRun(0, [], ["aider"]));
  });

  it("fills the run id, uses a local soak branch, and never main or a desk branch", () => {
    const id = soakRunId(() => 0.5);
    assert.match(id, /^[0-9a-f]{8}$/);
    assert.equal(soakBranch(id), `soak/${id}`);
    assert.equal(soakBranch("main"), null);
    assert.equal(soakBranch("coder/aaaaaaaa"), null);
    const task = fillTask(SOAK_TASKS.find((t) => t.slug === "new-helper")!, "0badc0de");
    assert.deepEqual(task.files, ["src/lib/soak/soak-0badc0de.ts", "src/lib/soak/soak-0badc0de.test.ts"]);
    assert.equal(task.text.includes("{id}"), false);
    assert.throws(() => fillTask(SOAK_TASKS[0]!, "../x"));
    for (const t of SOAK_TASKS) {
      assert.ok(t.files.length >= 1 && t.files.length <= 3, t.slug);
      assert.equal(soakPathsSafe(fillTask(t, "0badc0de").files), true, t.slug);
      assert.ok(t.expect.length >= 1, t.slug);
    }
    assert.equal(soakPathsSafe(["migrations/0999.sql"]), false);
    assert.equal(soakPathsSafe([".github/workflows/ci.yml"]), false);
  });

  it("puts the soak branch into the runner's own prompt text", () => {
    const message = aiderMessage({ id: "0badc0de-0000-4000-8000-000000000000", task: "Do it.", skills: [] });
    const prompt = soakPrompt(message, "soak/0badc0de");
    assert.match(prompt, /^You are already on branch soak\/0badc0de\. Stay on that branch\./);
    assert.doesNotMatch(prompt, /coder\/0badc0d/);
  });

  it("the checked patterns match a correct edit and miss a wrong one", () => {
    const doc = fillTask(SOAK_TASKS[0]!, "0badc0de");
    assert.match("line\n\n<!-- soak 0badc0de -->\n", new RegExp(doc.expect[0]!.pattern));
    assert.doesNotMatch("<!-- soak 0badc0de -->\nline\n", new RegExp(doc.expect[0]!.pattern));
    const js = fillTask(SOAK_TASKS[1]!, "0badc0de");
    assert.match("x\n/** Soak marker 0badc0de. */\nexport function cleanTier(", new RegExp(js.expect[0]!.pattern));
    assert.match(read("src/lib/coder-tier.ts"), /^export function cleanTier/m);
    assert.match(read("src/lib/coder-skills.ts"), /\S/);
  });

  it("parses list settings and falls back on junk", () => {
    assert.deepEqual(parseList("heavy, fast,heavy", ["fast", "heavy", "big"], ["fast"]), ["heavy", "fast"]);
    assert.deepEqual(parseList("nope", ["fast", "heavy"], ["fast", "heavy"]), ["fast", "heavy"]);
    assert.deepEqual(parseList(undefined, ["aider", "opencode"], ["aider"]), ["aider"]);
  });
});

describe("coder soak failure classes", () => {
  it("passes only a clean exit with the right files, content, and checks", () => {
    assert.equal(classifySoak(base), "ok");
    assert.equal(classifySoak({ ...base, checkOk: false }), "check_failed");
    assert.equal(classifySoak({ ...base, expectOk: false }), "check_failed");
    assert.equal(classifySoak({ ...base, changedFiles: ["docs/ui-reuse.md", "src/x.ts"] }), "wrong_files");
    assert.equal(classifySoak({ ...base, changedFiles: [] }), "no_change");
    assert.equal(classifySoak({ ...base, changedFiles: [], log: "The LLM did not conform to the edit format." }), "edit_format");
  });

  it("names the stop, the stream, and the gateway causes", () => {
    assert.equal(classifySoak({ ...base, yielded: true, timedOut: true }), "yielded");
    assert.equal(classifySoak({ ...base, warmError: "The model was not loaded." }), "warm_failed");
    assert.equal(classifySoak({ ...base, warmError: "The gateway certificate was not trusted." }), "tls");
    assert.equal(classifySoak({ ...base, spawnError: "spawn aider ENOENT" }), "spawn_failed");
    assert.equal(classifySoak({ ...base, exitCode: null, signal: "SIGTERM", timedOut: true }), "timeout");
    const crash = { ...base, exitCode: 1 };
    assert.equal(classifySoak({ ...crash, log: "litellm.APIConnectionError: Ollama_chatException - KeyError: 'message'" }), "keepalive_parse");
    assert.equal(classifySoak({ ...crash, log: "request exceeds the available context size (n_ctx)" }), "context_overflow");
    assert.equal(classifySoak({ ...crash, log: "HTTP 429 Too Many Requests" }), "rate_limited");
    assert.equal(classifySoak({ ...crash, log: "src/a.ts:429: error TS2304" }), "engine_error");
    assert.equal(classifySoak({ ...crash, log: "litellm.APIConnectionError: socket hang up" }), "stream_drop");
    assert.equal(classifySoak({ ...crash, log: "[SSL: CERTIFICATE_VERIFY_FAILED]" }), "tls");
    assert.equal(classifySoak(crash), "engine_error");
  });
});

describe("coder soak results", () => {
  const row = (n: number, tier: "fast" | "heavy", ok: boolean, cls: SoakRecord["class"] = ok ? "ok" : "timeout"): SoakRecord => ({
    at: `2026-11-25T18:${String(n).padStart(2, "0")}:00Z`,
    id: n.toString(16).padStart(8, "0"),
    tier,
    model: tier === "fast" ? "qwen3-coder-30b-q4" : "glm-4.5-air-q4",
    engine: "aider",
    task: "doc-line",
    kind: "cosmetic",
    ok,
    class: cls,
    durationSec: 60 * n,
    warmSec: 5,
    exitCode: ok ? 0 : null,
    signal: ok ? null : "SIGTERM",
    changed: [],
    note: ok ? "" : "token=abcdefghijklmnopqrstuvwxyz\nsecond line",
  });

  it("writes one redacted line per run and reads back past a torn line", () => {
    const line = soakLine(row(1, "heavy", false));
    assert.equal(line.endsWith("\n"), true);
    assert.equal(line.trim().includes("\n"), false);
    assert.doesNotMatch(line, /abcdefghijklmnopqrstuvwxyz/);
    const rows = parseSoakLines(`${line}${soakLine(row(2, "fast", true))}{"torn":`);
    assert.equal(rows.length, 2);
  });

  it("reports the rate per tier, the last N, the streak, and the classes; yielded runs do not count", () => {
    const rows = [row(1, "fast", true), row(2, "heavy", false), row(3, "fast", false, "no_change"), row(4, "fast", true), row(5, "heavy", true), row(6, "heavy", false, "yielded")];
    const groups = summarizeSoak(rows, 2);
    const fast = groups.find((g) => g.key === "fast")!;
    assert.equal(fast.runs, 3);
    assert.equal(fast.ok, 2);
    assert.equal(fast.lastN, 2);
    assert.equal(fast.lastOk, 1);
    assert.equal(fast.streak, 1);
    assert.equal(fast.classes.no_change, 1);
    const heavy = groups.find((g) => g.key === "heavy")!;
    assert.equal(heavy.runs, 2);
    assert.equal(heavy.ok, 1);
    assert.equal(heavy.classes.yielded, 1);
    assert.ok(groups.some((g) => g.key === "heavy/aider"));
    const text = soakSummaryText(groups, "now");
    assert.match(text, /^fast: 2\/3 ok \(67%\); last 2: 1 ok \(50%\); streak 1;/m);
    assert.match(soakSummaryText([], "now"), /No runs yet/);
  });
});

describe("coder soak script and units", () => {
  it("never pushes to main, never opens a pull request, and never calls the desk", () => {
    const script = read("scripts/coder-soak.mjs");
    assert.doesNotMatch(script, /pr create|gh"/);
    assert.doesNotMatch(script, /CODER_RUNNER_PATH|\/api\/coder-runner|crok\.us\.com/);
    assert.doesNotMatch(script, /refs\/heads\/main|"--force"|NODE_TLS_REJECT_UNAUTHORIZED/);
    assert.match(script, /refs\/heads\/\$\{branch\}/);
    assert.match(script, /"--delete", branch/);
    assert.match(script, /process\.env\.CROK_SOAK_PUSH === "1"/);
    assert.match(script, /deskJobActive\(\)/);
    assert.match(script, /gpuBusy\(\)/);
    assert.match(script, /coder-soak\.pause/);
    assert.match(script, /withCoderModelReady\(/);
    assert.equal(argsStayNarrow(["push", "origin", "--delete", "soak/0badc0de"]), true);
  });

  it("the unit runs as the coder user with no credential of its own, on a timer", () => {
    const unit = read("ops/coder/crok-coder-soak.service");
    const timer = read("ops/coder/crok-coder-soak.timer");
    assert.match(unit, /^User=opencode$/m);
    assert.match(unit, /^Type=oneshot$/m);
    assert.match(unit, /^EnvironmentFile=\/home\/opencode\/\.config\/opencode\/gateway\.env$/m);
    assert.match(unit, /^EnvironmentFile=-\/etc\/crok\/coder-soak\.env$/m);
    assert.match(unit, /scripts\/coder-soak\.mjs$/m);
    assert.doesNotMatch(unit, /LoadCredential|coder-runner\.token|TOKEN=/);
    assert.match(timer, /^OnUnitInactiveSec=/m);
    assert.match(timer, /^Unit=crok-coder-soak\.service$/m);
    const readme = read("ops/coder/README.md");
    assert.match(readme, /## Soak test/);
    assert.match(readme, /systemctl enable --now crok-coder-soak\.timer/);
  });
});
