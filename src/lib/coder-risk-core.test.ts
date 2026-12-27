import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { checkCoderPrBody, classifyCoderRisk, coderRiskSection, isCoderBranch } from "./coder-risk-core.ts";

describe("coder risk and rollback", () => {
  it("classifies by the riskiest path", () => {
    assert.equal(classifyCoderRisk(["src/components/x.tsx", "docs/a.md"]).level, "LOW");
    assert.equal(classifyCoderRisk(["src/lib/a.test.ts"]).level, "LOW");
    assert.equal(classifyCoderRisk(["src/components/x.tsx", "src/lib/estimate.ts"]).level, "MEDIUM");
    assert.equal(classifyCoderRisk(["src/lib/estimate.ts", "migrations/0300_x.sql"]).level, "HIGH");
    assert.equal(classifyCoderRisk(["src/lib/auth/step-up.ts"]).level, "HIGH");
    assert.equal(classifyCoderRisk(["package-lock.json"]).level, "HIGH");
    assert.equal(classifyCoderRisk([".forgejo/workflows/ci.yml"]).level, "HIGH");
    assert.equal(classifyCoderRisk(["src/routes/api/coder-runner.ts"]).level, "HIGH");
    assert.equal(classifyCoderRisk([]).level, "LOW");
    assert.deepEqual(classifyCoderRisk(["migrations/1.sql", "packaging/x.sh"]).reasons, ["database migration", "installer or package"]);
  });

  it("writes a section the CI check accepts, for every level", () => {
    for (const paths of [["docs/a.md"], ["src/lib/x.ts"], ["migrations/9.sql"]]) {
      const section = coderRiskSection(paths);
      const check = checkCoderPrBody(`${section}\n\nQueued from the Developer tab.`);
      assert.equal(check.ok, true, section);
      assert.equal(check.level, classifyCoderRisk(paths).level);
    }
    assert.match(coderRiskSection(["migrations/9.sql"]), /pre-deploy database dump/);
    assert.doesNotMatch(coderRiskSection(["docs/a.md"]), /pre-deploy database dump/);
    assert.ok(coderRiskSection(["migrations/9.sql", "packaging/a", "src/lib/auth/x.ts"]).length < 900);
  });

  it("fails a body with no risk level or no rollback steps", () => {
    assert.deepEqual(checkCoderPrBody("Queued from the Developer tab.").missing, ["risk", "rollback"]);
    assert.deepEqual(checkCoderPrBody("Risk: HIGH\n\nRollback:\n").missing, ["rollback"]);
    assert.deepEqual(checkCoderPrBody("Risk: SOME\nRollback:\n- revert").missing, ["risk"]);
    assert.deepEqual(checkCoderPrBody(null).missing, ["risk", "rollback"]);
    assert.equal(checkCoderPrBody("Risk: LOW\r\nRollback:\r\n- close it").ok, true);
  });

  it("only coder branches are checked", () => {
    assert.equal(isCoderBranch("coder/abc123"), true);
    assert.equal(isCoderBranch("sbot/patent-gaps-b1"), false);
    assert.equal(isCoderBranch("coder/../main"), false);
    assert.equal(isCoderBranch(undefined), false);
  });

  it("the runner writes the section first and CI runs the check", () => {
    const root = join(import.meta.dirname, "..", "..");
    const runner = readFileSync(join(root, "scripts/coder-runner.mjs"), "utf8");
    const publish = runner.slice(runner.indexOf("async function publish(job"));
    assert.match(publish, /const resolvedModel = jobModelId\(job\)/);
    assert.match(publish, /const body = \[\s*coderRiskSection\(files, \{ model: resolvedModel, labGpu: typeof job\?\.labGpu === "boolean" \? job\.labGpu : undefined \}\)/);
    const ci = readFileSync(join(root, ".forgejo/workflows/ci.yml"), "utf8");
    assert.match(ci, /scripts\/coder-pr-check\.mjs/);
  });

  it("keeps the one-argument section unchanged", () => {
    const section = coderRiskSection(["docs/a.md"]);
    assert.equal(
      section,
      [
        "Risk: LOW",
        "Risk reasons: screens, docs or tests only.",
        "",
        "Rollback:",
        "- Before merge: close this pull request. Nothing reached main.",
        "- After merge: revert the squash commit on main in a new pull request (git revert <merge sha>).",
        "- After deploy: run crok update rollback --yes on that server, which reinstalls the previous package kept in /var/lib/crok/releases.",
      ].join("\n"),
    );
    assert.doesNotMatch(section, /^Model:/m);
    assert.doesNotMatch(section, /^Lab GPU:/m);
  });

  it("adds Model and Lab GPU lines directly below the Risk line", () => {
    const section = coderRiskSection(["src/lib/x.ts"], { model: "qwen3-coder:30b", labGpu: true });
    const lines = section.split("\n");
    assert.equal(lines[0], "Risk: MEDIUM");
    assert.equal(lines[1], "Model: qwen3-coder:30b");
    assert.equal(lines[2], "Lab GPU: on");
    assert.equal(lines[3], "Risk reasons: server logic.");
    assert.ok(section.includes("\nRollback:\n"));
    const off = coderRiskSection(["src/lib/x.ts"], { model: "qwen3-coder:30b", labGpu: false });
    assert.equal(off.split("\n")[2], "Lab GPU: off");
  });

  it("adds only the lines it is given and skips a blank model", () => {
    const modelOnly = coderRiskSection(["docs/a.md"], { model: "qwen3-coder:30b" });
    assert.match(modelOnly, /^Model: qwen3-coder:30b$/m);
    assert.doesNotMatch(modelOnly, /^Lab GPU:/m);

    const gpuOnly = coderRiskSection(["docs/a.md"], { labGpu: true });
    assert.doesNotMatch(gpuOnly, /^Model:/m);
    assert.match(gpuOnly, /^Lab GPU: on$/m);

    const blank = coderRiskSection(["docs/a.md"], { model: "   " });
    assert.equal(blank, coderRiskSection(["docs/a.md"]));
    const empty = coderRiskSection(["docs/a.md"], {});
    assert.equal(empty, coderRiskSection(["docs/a.md"]));
  });

  it("the extended header still passes the CI body check", () => {
    const extras = [
      { model: "qwen3-coder:30b", labGpu: true },
      { model: "qwen3-coder:30b", labGpu: false },
      { model: "glm-4.5-air-q4" },
      { labGpu: true },
      {},
    ];
    for (const extra of extras) {
      for (const paths of [["docs/a.md"], ["src/lib/x.ts"], ["migrations/9.sql"]]) {
        const section = coderRiskSection(paths, extra);
        const check = checkCoderPrBody(`${section}\n\nQueued from the Developer tab.`);
        assert.equal(check.ok, true, section);
        assert.equal(check.level, classifyCoderRisk(paths).level);
      }
    }
  });
});
