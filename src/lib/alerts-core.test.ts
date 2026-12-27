import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  ALERT_RULES,
  alertMail,
  deployFailed,
  evaluateAlerts,
  mergeAlertRules,
  planAlertChanges,
  validateAlertRules,
  type AlertRule,
  type AlertSnapshot,
} from "./alerts-core.ts";

const snap = (over: Partial<AlertSnapshot> = {}): AlertSnapshot => ({
  at: "2026-01-02T03:04:05.000Z",
  failingChecks: [],
  failedJobsLastHour: 0,
  diskUsedPct: 40,
  backupAgeHours: 3,
  lastDeploy: { result: "ok", sha: "abcdef1234", finishedAt: null },
  ...over,
});

const allOn = (): AlertRule[] => mergeAlertRules([]).map((r) => ({ ...r, enabled: true }));

describe("alert rules", () => {
  it("are all off by default with no email", () => {
    const rules = mergeAlertRules([]);
    assert.equal(rules.length, ALERT_RULES.length);
    assert.equal(rules.some((r) => r.enabled || r.email), false);
    assert.deepEqual(evaluateAlerts(snap({ diskUsedPct: 99, failingChecks: ["database"] }), rules), []);
  });
  it("keep saved values, clamp out-of-range ones, and ignore unknown keys", () => {
    const rules = mergeAlertRules([
      { rule_key: "disk_used", enabled: true, threshold: "80", email: true },
      { rule_key: "backup_age", enabled: true, threshold: 99999, email: false },
      { rule_key: "deploy_failed", enabled: true, threshold: 7, email: false },
      { rule_key: "mystery", enabled: true, threshold: 1, email: true },
    ]);
    const by = Object.fromEntries(rules.map((r) => [r.key, r]));
    assert.deepEqual(by.disk_used, { key: "disk_used", enabled: true, threshold: 80, email: true });
    assert.equal(by.backup_age!.threshold, 24 * 30);
    assert.equal(by.deploy_failed!.threshold, 1);
    assert.equal(rules.length, ALERT_RULES.length);
  });
  it("refuse a bad save", () => {
    assert.equal(validateAlertRules([{ key: "disk_used", enabled: true, threshold: 10, email: false }]).ok, false);
    assert.equal(validateAlertRules([{ key: "nope", enabled: true, threshold: 1, email: false }]).ok, false);
    assert.equal(
      validateAlertRules([
        { key: "disk_used", enabled: true, threshold: 90, email: false },
        { key: "disk_used", enabled: false, threshold: 90, email: false },
      ]).ok,
      false,
    );
    const ok = validateAlertRules([{ key: "deploy_failed", enabled: true, threshold: 1, email: true }]);
    assert.equal(ok.ok, true);
  });
});

describe("alert evaluation", () => {
  it("stays quiet on a healthy snapshot", () => {
    assert.equal(evaluateAlerts(snap(), allOn()).filter((f) => f.firing).length, 0);
  });
  it("fires each rule at its threshold", () => {
    const f = evaluateAlerts(
      snap({ failingChecks: ["database"], failedJobsLastHour: 5, diskUsedPct: 90, backupAgeHours: 30, lastDeploy: { result: "failed", sha: "0123456789", finishedAt: null } }),
      allOn(),
    );
    assert.deepEqual(f.filter((x) => x.firing).map((x) => x.key).sort(), ["backup_age", "deploy_failed", "disk_used", "health_check", "job_failures"]);
    assert.match(f.find((x) => x.key === "deploy_failed")!.message, /01234567/);
  });
  it("treats an empty backup folder as too old and skips what was not measured", () => {
    const f = evaluateAlerts(snap({ backupAgeHours: "none", diskUsedPct: null, failedJobsLastHour: null, lastDeploy: null, failingChecks: null }), allOn());
    assert.deepEqual(f.map((x) => [x.key, x.firing]), [["backup_age", true]]);
  });
  it("counts failed and rolled-back deploys, not running or ok ones", () => {
    for (const r of ["failed", "rolled_back", "error"]) assert.equal(deployFailed(r), true, r);
    for (const r of ["ok", "running", "", null]) assert.equal(deployFailed(r), false, String(r));
  });
});

describe("alert plan", () => {
  it("raises, refreshes, and clears", () => {
    const rules = allOn();
    const findings = evaluateAlerts(snap({ diskUsedPct: 95, failedJobsLastHour: 9 }), rules);
    const plan = planAlertChanges(
      [
        { id: 1, key: "disk_used" },
        { id: 2, key: "health_check" },
      ],
      findings,
      rules,
    );
    assert.deepEqual(plan.raise.map((f) => f.key), ["job_failures"]);
    assert.deepEqual(plan.refresh.map((r) => r.id), [1]);
    assert.deepEqual(plan.clear, [{ id: 2, key: "health_check", why: "recovered" }]);
  });
  it("closes an open alert when its rule is turned off, and leaves one that was not measured", () => {
    const rules = mergeAlertRules([{ rule_key: "disk_used", enabled: true, threshold: 90, email: false }]);
    const plan = planAlertChanges(
      [
        { id: 5, key: "backup_age" },
        { id: 6, key: "disk_used" },
      ],
      [],
      rules,
    );
    assert.deepEqual(plan.clear, [{ id: 5, key: "backup_age", why: "rule off" }]);
  });
  it("writes a plain email", () => {
    const m = alertMail("raised", "disk_used", "Data disk is 95% used.", "now");
    assert.match(m.subject, /^CROK alert: /);
    assert.match(m.text, /95% used/);
    assert.match(alertMail("recovered", "disk_used", "", "now").subject, /cleared/);
  });
});

describe("alerts: wiring", () => {
  const root = join(import.meta.dirname, "..", "..");
  const read = (rel: string) => readFileSync(join(root, rel), "utf8");
  it("never deletes alert rows and has no time-based cleanup", () => {
    for (const rel of ["src/lib/alerts.server.ts", "src/lib/alerts.ts", "migrations/0284_alerts_and_lan_only.sql"]) {
      const src = read(rel);
      assert.doesNotMatch(src, /delete\s+from\s+crok_alert/i, rel);
      assert.doesNotMatch(src, /\bttl\b|expires_at/i, rel);
    }
  });
  it("rule changes and checks need Diagnostics write", () => {
    const src = read("src/lib/alerts.ts");
    for (const name of ["saveAlertRules", "acknowledgeAlert", "checkAlertsNow"]) {
      const at = src.indexOf("export const " + name);
      assert.ok(at > 0, name);
      assert.match(src.slice(at, at + 600), /assertDiagnosticsWrite/, name);
    }
  });
});
