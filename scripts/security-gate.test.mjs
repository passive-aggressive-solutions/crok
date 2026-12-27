import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { join } from "node:path";
import {
  FAIL_SEVERITIES,
  SCAN_DIRS,
  SEMGREP_CONFIGS,
  decide,
  gitLogOpts,
  isFailSeverity,
  loadBaseline,
  osvFindings,
  repoRelative,
  semgrepFindings,
  semgrepTargets,
  MAX_CHANGED_SEMGREP_FILES,
  unexpectedHigh,
} from "./security-gate.mjs";

const root = join(import.meta.dirname, "..");

test("only high and critical severities fail the gate", () => {
  assert.equal(isFailSeverity("HIGH"), true);
  assert.equal(isFailSeverity("critical"), true);
  assert.equal(isFailSeverity("ERROR"), true);
  assert.equal(isFailSeverity("WARNING"), false);
  assert.equal(isFailSeverity("MODERATE"), false);
  assert.equal(isFailSeverity("LOW"), false);
  assert.deepEqual([...FAIL_SEVERITIES].sort(), ["CRITICAL", "ERROR", "HIGH"]);
});

test("a baselined semgrep finding does not fail, and a new one does", () => {
  const baseline = {
    semgrep: [{ tool: "semgrep", severity: "ERROR", rule: "rule.a", path: "src/a.ts", line: 4 }],
    osv: [],
  };
  const held = decide(
    {
      semgrep: { results: [{ check_id: "rule.a", path: "src/a.ts", start: { line: 9 }, extra: { severity: "ERROR" } }] },
      osv: { results: [] },
      gitleaks: [],
    },
    baseline,
  );
  assert.equal(held.fail, false);
  const added = decide(
    {
      semgrep: {
        results: [
          { check_id: "rule.a", path: "src/a.ts", start: { line: 4 }, extra: { severity: "ERROR" } },
          { check_id: "rule.b", path: "src/b.ts", start: { line: 1 }, extra: { severity: "ERROR" } },
        ],
      },
      osv: { results: [] },
      gitleaks: [],
    },
    baseline,
  );
  assert.equal(added.fail, true);
  assert.equal(added.fresh.length, 1);
  assert.match(added.fresh[0].key, /rule\.b/);
});

test("a second hit of a baselined rule in the same file fails", () => {
  const current = semgrepFindings({
    results: [
      { check_id: "rule.a", path: "src/a.ts", start: { line: 1 }, extra: { severity: "ERROR" } },
      { check_id: "rule.a", path: "src/a.ts", start: { line: 2 }, extra: { severity: "ERROR" } },
    ],
  });
  const fresh = unexpectedHigh(current, [
    { tool: "semgrep", severity: "ERROR", rule: "rule.a", path: "src/a.ts" },
  ]);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].count, 2);
  assert.equal(fresh[0].allowed, 1);
});

test("medium semgrep and moderate osv results do not fail", () => {
  const decision = decide(
    {
      semgrep: { results: [{ check_id: "rule.warn", path: "src/a.ts", start: { line: 1 }, extra: { severity: "WARNING" } }] },
      osv: {
        results: [
          {
            source: { path: join(root, "package-lock.json") },
            packages: [
              {
                package: { name: "leftpad", version: "1.0.0" },
                groups: [{ ids: ["GHSA-moderate"], max_severity: 5.3 }],
                vulnerabilities: [{ id: "GHSA-moderate", database_specific: { severity: "MODERATE" }, summary: "moderate" }],
              },
            ],
          },
        ],
      },
      gitleaks: [],
    },
    { semgrep: [], osv: [] },
  );
  assert.equal(decision.fail, false);
  assert.equal(decision.osv[0].path, "package-lock.json");
  assert.equal(osvFindings({ results: [] }).length, 0);
});

test("a new high osv advisory fails and a baselined one does not", () => {
  const report = {
    results: [
      {
        source: { path: "package-lock.json" },
        packages: [
          {
            package: { name: "leftpad", version: "1.2.3" },
            groups: [{ ids: ["GHSA-new"], max_severity: 8.1 }],
            vulnerabilities: [
              { id: "GHSA-new", database_specific: { severity: "LOW" }, summary: "score wins" },
              { id: "GHSA-new", database_specific: { severity: "LOW" }, summary: "duplicate" },
            ],
          },
        ],
      },
    ],
  };
  const found = osvFindings(report);
  assert.equal(found.length, 1);
  assert.equal(found[0].severity, "HIGH");
  const open = decide({ semgrep: { results: [] }, osv: report, gitleaks: [] }, { semgrep: [], osv: [] });
  assert.equal(open.fail, true);
  const closed = decide(
    { semgrep: { results: [] }, osv: report, gitleaks: [] },
    { semgrep: [], osv: [{ tool: "osv", severity: "HIGH", id: "GHSA-new", package: "leftpad", version: "1.2.3" }] },
  );
  assert.equal(closed.fail, false);
});

test("any gitleaks result fails even when the baseline lists old lines", () => {
  const decision = decide(
    {
      semgrep: { results: [] },
      osv: { results: [] },
      gitleaks: [{ RuleID: "generic-api-key", File: "src/new.ts", StartLine: 3 }],
    },
    { semgrep: [], osv: [] },
  );
  assert.equal(decision.fail, true);
  assert.equal(decision.leaks[0].path, "src/new.ts");
  assert.equal(repoRelative(join(root, "src/new.ts")), "src/new.ts");
});

test("git ranges stay inside the pull request or the push", () => {
  const base = "a".repeat(40);
  const before = "b".repeat(40);
  assert.equal(gitLogOpts({ event: "pull_request", base, before: "" }), `${base}..HEAD`);
  assert.equal(gitLogOpts({ event: "push", base: "", before }), `${before}..HEAD`);
  assert.equal(gitLogOpts({ event: "push", base: "", before: "0".repeat(40) }), "-1");
  assert.equal(gitLogOpts({ event: "workflow_dispatch", base: "", before: "" }), "-1");
  assert.throws(() => gitLogOpts({ event: "pull_request", base: "HEAD;touch /tmp/x", before: "" }));
  assert.throws(() => gitLogOpts({ event: "push", base: "", before: "main" }));
});

test("the committed baseline matches the first-run triage", () => {
  const baseline = loadBaseline();
  assert.equal(baseline.semgrep.length, 13);
  assert.equal(baseline.osv.length, 3);
  assert.equal(baseline.gitleaks.length, 11);
  const osvIds = new Set(baseline.osv.map((item) => item.id));
  assert.equal(osvIds.has("GHSA-965c-763c-88jm"), false);
  assert.equal(osvIds.has("GHSA-r4xp-prcw-77qf"), false);
  assert.equal(osvIds.has("GHSA-q84f-53jg-9ppm"), false);
  assert.equal(osvIds.has("GHSA-587h-7wmj-h5pm"), false);
  assert.equal(osvIds.has("GHSA-mrhx-c7xc-m3w5"), false);
  assert.equal(osvIds.has("GHSA-6j4f-fj2g-mc7p"), false);
  assert.equal(osvIds.has("GHSA-qhr7-859c-m2p7"), false);
  assert.equal(osvIds.has("GHSA-fc5q-39xc-vjpf"), true);
  assert.ok(baseline.semgrep.every((item) => isFailSeverity(item.severity)));
  assert.ok(baseline.osv.every((item) => isFailSeverity(item.severity)));
  const tools = readFileSync(join(root, "scripts/security-tools.sh"), "utf8");
  for (const version of ["8.30.1", "2.7.1", "1.185.0", "0.13.8"]) {
    assert.match(tools, new RegExp(version.replaceAll(".", "\\.")));
  }
  for (const sum of tools.match(/[0-9a-f]{64}/g) || []) assert.equal(sum.length, 64);
  const toml = readFileSync(join(root, ".gitleaks.toml"), "utf8");
  assert.match(toml, /crok-test-secret-key-0123456789/);
  assert.match(toml, /crok-verify=x/);
  assert.match(toml, /nav-pins/);
  assert.match(toml, /src\/lib\/auth\/preview/);
  assert.match(toml, /ops\/mail\/RUNBOOK/);
  const ignore = readFileSync(join(root, ".gitleaksignore"), "utf8");
  assert.match(ignore, /src\/lib\/api\/module-api\.test\.ts:generic-api-key:22/);
});

test("the security workflow is separate from the seven merge checks", () => {
  const workflow = readFileSync(join(root, ".github/workflows/security.yml"), "utf8");
  const ci = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
  assert.match(workflow, /permissions:\n {2}contents: read/);
  assert.match(ci, /typecheck · test · build/);
  assert.doesNotMatch(ci, /semgrep|osv-scanner|gitleaks/);
  assert.doesNotMatch(workflow, /merge_group/);
  assert.match(workflow, /branches: \[main\]/);
  assert.match(workflow, /pull_request:/);
  const uses = [...workflow.matchAll(/uses:\s*(\S+)/g)].map((match) => match[1]);
  assert.deepEqual(uses, [
    "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
    "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
  ]);
  assert.deepEqual(SEMGREP_CONFIGS, [
    "p/typescript",
    "p/javascript",
    "p/react",
    "p/nodejs",
    "p/secrets",
    "p/owasp-top-ten",
  ]);
  assert.deepEqual(SCAN_DIRS, ["src", "server", "scripts", "packaging", "infra", "ops"]);
  const tools = readFileSync(join(root, "scripts/security-tools.sh"), "utf8");
  assert.match(tools, /venv --python python3/);
  assert.match(tools, /semgrep_venv\}\/bin/);
  assert.doesNotMatch(tools, /--target/);
  const gate = readFileSync(join(root, "scripts/security-gate.mjs"), "utf8");
  assert.match(gate, /--jobs",\s*"1"/);
  assert.match(gate, /--max-memory",\s*"1500"/);
  assert.match(gate, /semgrep scan|\"scan\"/);
  assert.doesNotMatch(gate, /semgrep ci/);
});

test("semgrep scans every directory unless a pull request names its changed files", () => {
  const full = (input) => semgrepTargets(input);
  assert.equal(full({ event: "push", changed: ["src/a.ts"] }).mode, "full");
  assert.deepEqual(full({ event: "push", changed: null }).targets, SCAN_DIRS);
  assert.equal(full({ event: "", changed: null }).mode, "full");
  assert.equal(full({ event: "pull_request", changed: null }).mode, "full");
});

test("a pull request scans only the changed files under the scan directories", () => {
  const out = semgrepTargets({
    event: "pull_request",
    changed: ["src/a.ts", "docs/x.md", "./scripts/y.mjs", "public/z.js", "ops/node_modules/q.js"],
  });
  assert.equal(out.mode, "changed");
  assert.deepEqual(out.targets, ["src/a.ts", "scripts/y.mjs"]);
});

test("a pull request that changes nothing in scope skips semgrep", () => {
  const out = semgrepTargets({ event: "pull_request", changed: ["docs/x.md", "README.md"] });
  assert.equal(out.mode, "none");
  assert.deepEqual(out.targets, []);
  assert.equal(semgrepTargets({ event: "pull_request", changed: [] }).mode, "none");
});

test("changing the scan itself, or a very large change, runs the full scan", () => {
  for (const file of [
    "scripts/security-gate.mjs",
    "scripts/security-tools.sh",
    ".semgrepignore",
    ".github/security/baseline.json",
  ]) {
    assert.equal(semgrepTargets({ event: "pull_request", changed: ["src/a.ts", file] }).mode, "full", file);
  }
  const many = Array.from({ length: MAX_CHANGED_SEMGREP_FILES + 1 }, (_, i) => `src/f${i}.ts`);
  assert.equal(semgrepTargets({ event: "pull_request", changed: many }).mode, "full");
  assert.equal(semgrepTargets({ event: "pull_request", changed: many.slice(1) }).mode, "changed");
});
