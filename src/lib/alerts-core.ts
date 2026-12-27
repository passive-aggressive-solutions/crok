/**
 * Health and deploy alerts. Pure: no Node imports, so node --test and the
 * browser bundle can load it.
 *
 * A rule watches one number CROK already measures (Diagnostics > System and
 * the Deploys log) and fires when the number reaches its threshold. Every rule
 * is off until someone with Diagnostics write turns it on. Email is a second,
 * separate switch per rule.
 *
 * An alert stays open while its rule keeps firing, and closes on the first
 * check where it does not. Closed alerts are kept as history: nothing here
 * removes a row, and there is no time-based cleanup.
 */

export type AlertSeverity = "warn" | "critical";

export type AlertRuleKey = "health_check" | "job_failures" | "disk_used" | "backup_age" | "deploy_failed";

export type AlertRuleSpec = {
  key: AlertRuleKey;
  label: string;
  /** Shown after the threshold box. */
  unit: string;
  severity: AlertSeverity;
  defaultThreshold: number;
  min: number;
  max: number;
  /** False when the threshold is fixed (the rule is on or off only). */
  editable: boolean;
  help: string;
};

export const ALERT_RULES: readonly AlertRuleSpec[] = [
  {
    key: "health_check",
    label: "Health checks failing",
    unit: "checks",
    severity: "critical",
    defaultThreshold: 1,
    min: 1,
    max: 10,
    editable: true,
    help: "Database and file scan health checks. Fires when this many are failing at once.",
  },
  {
    key: "job_failures",
    label: "Background jobs failed in the last hour",
    unit: "jobs",
    severity: "warn",
    defaultThreshold: 5,
    min: 1,
    max: 10_000,
    editable: true,
    help: "Jobs that used every retry and stopped.",
  },
  {
    key: "disk_used",
    label: "Data disk used",
    unit: "%",
    severity: "critical",
    defaultThreshold: 90,
    min: 50,
    max: 99,
    editable: true,
    help: "The CROK data folder's disk.",
  },
  {
    key: "backup_age",
    label: "Newest backup older than",
    unit: "hours",
    severity: "critical",
    defaultThreshold: 30,
    min: 1,
    max: 24 * 30,
    editable: true,
    help: "Only checked when a backup folder is set. No backup at all counts as too old.",
  },
  {
    key: "deploy_failed",
    label: "Last deploy failed",
    unit: "",
    severity: "critical",
    defaultThreshold: 1,
    min: 1,
    max: 1,
    editable: false,
    help: "Fires when the newest finished deploy did not finish ok. Closes when a later deploy finishes ok.",
  },
] as const;

export const ALERT_RULE_KEYS = ALERT_RULES.map((r) => r.key) as readonly AlertRuleKey[];

export function alertRuleSpec(key: string): AlertRuleSpec | null {
  return ALERT_RULES.find((r) => r.key === key) ?? null;
}

export type AlertRule = { key: AlertRuleKey; enabled: boolean; threshold: number; email: boolean };

export type AlertRuleRow = { rule_key: string; enabled: boolean | null; threshold: number | string | null; email: boolean | null };

/** Every rule in catalog order. A rule with no saved row is off, with its default threshold and no email. */
export function mergeAlertRules(rows: readonly AlertRuleRow[]): AlertRule[] {
  const byKey = new Map(rows.map((r) => [r.rule_key, r]));
  return ALERT_RULES.map((spec) => {
    const row = byKey.get(spec.key);
    const t = row?.threshold == null ? NaN : Number(row.threshold);
    return {
      key: spec.key,
      enabled: Boolean(row?.enabled),
      threshold: spec.editable && Number.isFinite(t) ? clampThreshold(spec, t) : spec.defaultThreshold,
      email: Boolean(row?.email),
    };
  });
}

export function clampThreshold(spec: AlertRuleSpec, value: number): number {
  if (!Number.isFinite(value)) return spec.defaultThreshold;
  return Math.min(spec.max, Math.max(spec.min, value));
}

/** A save is refused when a key is unknown or a threshold is outside its range. */
export function validateAlertRules(input: readonly { key: string; enabled: boolean; threshold: number; email: boolean }[]):
  | { ok: true; rules: AlertRule[] }
  | { ok: false; message: string } {
  const out: AlertRule[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    const spec = alertRuleSpec(item.key);
    if (!spec) return { ok: false, message: "Unknown alert rule." };
    if (seen.has(spec.key)) return { ok: false, message: "Each rule once." };
    seen.add(spec.key);
    const threshold = spec.editable ? Number(item.threshold) : spec.defaultThreshold;
    if (!Number.isFinite(threshold) || threshold < spec.min || threshold > spec.max) {
      return { ok: false, message: spec.label + ": use " + spec.min + " to " + spec.max + (spec.unit ? " " + spec.unit : "") + "." };
    }
    out.push({ key: spec.key, enabled: Boolean(item.enabled), threshold, email: Boolean(item.email) });
  }
  return { ok: true, rules: out };
}

/** What one check measured. Null means "not measured here" and never fires. */
export type AlertSnapshot = {
  at: string;
  /** Names of failing health checks. */
  failingChecks: string[] | null;
  failedJobsLastHour: number | null;
  diskUsedPct: number | null;
  /** Hours since the newest backup; "none" when a backup folder is set but empty; null when no folder is set. */
  backupAgeHours: number | "none" | null;
  /** The newest finished deploy. */
  lastDeploy: { result: string; sha: string; finishedAt: string | null } | null;
};

export type AlertFinding = { key: AlertRuleKey; firing: boolean; value: number | null; threshold: number; message: string };

const FAILED_DEPLOY_OK = new Set(["ok", "success", "succeeded", "passed", "running", ""]);

export function deployFailed(result: string | null | undefined): boolean {
  return !FAILED_DEPLOY_OK.has(String(result ?? "").trim().toLowerCase());
}

/** One finding per enabled rule. */
export function evaluateAlerts(snap: AlertSnapshot, rules: readonly AlertRule[]): AlertFinding[] {
  const out: AlertFinding[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const t = rule.threshold;
    switch (rule.key) {
      case "health_check": {
        if (snap.failingChecks == null) break;
        const n = snap.failingChecks.length;
        out.push({ key: rule.key, firing: n >= t, value: n, threshold: t, message: n ? "Failing: " + snap.failingChecks.join(", ") + "." : "All health checks pass." });
        break;
      }
      case "job_failures": {
        if (snap.failedJobsLastHour == null) break;
        const n = snap.failedJobsLastHour;
        out.push({ key: rule.key, firing: n >= t, value: n, threshold: t, message: n + " background job" + (n === 1 ? "" : "s") + " failed in the last hour." });
        break;
      }
      case "disk_used": {
        if (snap.diskUsedPct == null) break;
        const n = snap.diskUsedPct;
        out.push({ key: rule.key, firing: n >= t, value: n, threshold: t, message: "Data disk is " + n + "% used." });
        break;
      }
      case "backup_age": {
        if (snap.backupAgeHours == null) break;
        if (snap.backupAgeHours === "none") {
          out.push({ key: rule.key, firing: true, value: null, threshold: t, message: "No backup found in the backup folder." });
          break;
        }
        const n = snap.backupAgeHours;
        out.push({ key: rule.key, firing: n >= t, value: n, threshold: t, message: "Newest backup is " + n + " hours old." });
        break;
      }
      case "deploy_failed": {
        if (!snap.lastDeploy) break;
        const failed = deployFailed(snap.lastDeploy.result);
        const sha = snap.lastDeploy.sha.slice(0, 8);
        out.push({
          key: rule.key,
          firing: failed,
          value: failed ? 1 : 0,
          threshold: 1,
          message: failed ? "Deploy " + (sha || "(no commit)") + " ended " + (snap.lastDeploy.result || "unknown") + "." : "Last deploy finished ok.",
        });
        break;
      }
    }
  }
  return out;
}

export type OpenAlert = { id: number; key: string };

/**
 * What to write after a check. Raise a firing rule with no open alert, refresh
 * an open one that is still firing, close one whose rule stopped firing or was
 * turned off. A rule that was not measured this time leaves its alert as it is.
 */
export function planAlertChanges(
  open: readonly OpenAlert[],
  findings: readonly AlertFinding[],
  rules: readonly AlertRule[],
): { raise: AlertFinding[]; refresh: { id: number; finding: AlertFinding }[]; clear: { id: number; key: string; why: "recovered" | "rule off" }[] } {
  const openByKey = new Map(open.map((a) => [a.key, a]));
  const enabled = new Set(rules.filter((r) => r.enabled).map((r) => r.key as string));
  const raise: AlertFinding[] = [];
  const refresh: { id: number; finding: AlertFinding }[] = [];
  const clear: { id: number; key: string; why: "recovered" | "rule off" }[] = [];
  const measured = new Set<string>();
  for (const f of findings) {
    measured.add(f.key);
    const existing = openByKey.get(f.key);
    if (f.firing) {
      if (existing) refresh.push({ id: existing.id, finding: f });
      else raise.push(f);
    } else if (existing) {
      clear.push({ id: existing.id, key: f.key, why: "recovered" });
    }
  }
  for (const a of open) {
    if (!enabled.has(a.key) && !measured.has(a.key)) clear.push({ id: a.id, key: a.key, why: "rule off" });
  }
  return { raise, refresh, clear };
}

/** Plain-text email for a raised or recovered alert. No secrets, no personal data. */
export function alertMail(kind: "raised" | "recovered", key: string, message: string, at: string): { subject: string; text: string } {
  const spec = alertRuleSpec(key);
  const label = spec?.label ?? key;
  if (kind === "raised") {
    return {
      subject: "CROK alert: " + label,
      text: label + "\n\n" + message + "\n\nRaised " + at + ". Open Diagnostics > Alerts for details. This alert closes on its own once the check passes.",
    };
  }
  return { subject: "CROK alert cleared: " + label, text: label + " is back to normal.\n\n" + message + "\n\nCleared " + at + "." };
}

export const ALERT_CHECK_MS = 5 * 60_000;
