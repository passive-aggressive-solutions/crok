/**
 * Server side of health and deploy alerts (alerts-core.ts).
 *
 * One check reads numbers CROK already measures, compares them with the saved
 * rules, and opens, refreshes, or closes rows in crok_alert (0284). A check
 * with every rule off reads nothing and writes nothing. The production server
 * runs a check every five minutes (server/plugins/crok-alerts.ts);
 * Diagnostics > Alerts can also run one on demand.
 *
 * Email goes through the existing system mail path, only for a rule whose
 * email switch is on, to the install owners. A rule never deletes a row.
 */
import { withInstallScope } from "./shop-scope.ts";
import {
  ALERT_CHECK_MS,
  alertMail,
  alertRuleSpec,
  evaluateAlerts,
  mergeAlertRules,
  planAlertChanges,
  type AlertRule,
  type AlertRuleRow,
  type AlertSnapshot,
} from "./alerts-core.ts";

type Env = Record<string, string | undefined>;
type Tx = { query: <T>(text: string, params: unknown[]) => Promise<T[]> };

export async function loadAlertRules(tx?: Tx): Promise<AlertRule[]> {
  const read = async (t: Tx) => mergeAlertRules(await t.query<AlertRuleRow>("select rule_key, enabled, threshold, email from crok_alert_rule", []));
  return tx ? read(tx) : withInstallScope((t) => read(t as Tx));
}

/** Measure what the enabled rules need. A measurement that fails is null (not measured). */
export async function collectAlertSnapshot(rules: readonly AlertRule[], env: Env = process.env, now = Date.now()): Promise<AlertSnapshot> {
  const want = new Set(rules.filter((r) => r.enabled).map((r) => r.key));
  const { getSql } = await import("./db.ts");
  const snap: AlertSnapshot = {
    at: new Date(now).toISOString(),
    failingChecks: null,
    failedJobsLastHour: null,
    diskUsedPct: null,
    backupAgeHours: null,
    lastDeploy: null,
  };
  if (want.has("health_check")) {
    const failing: string[] = [];
    try {
      const sql = await getSql();
      await sql.query("select 1 as ok");
    } catch {
      failing.push("database");
    }
    try {
      const { clamavPreflight } = await import("../../scripts/config-registry.mjs");
      const { probeScanner } = await import("../../scripts/scan-gateway.mjs");
      const refusal = clamavPreflight(env);
      const probe = refusal ? { ok: false } : await probeScanner(env, 2000);
      if (!probe.ok) failing.push("file scan");
    } catch {
      failing.push("file scan");
    }
    snap.failingChecks = failing;
  }
  if (want.has("job_failures")) {
    try {
      const sql = await getSql();
      const rows = await sql.query<{ n: number }>(
        "select count(*)::int as n from graphile_worker.jobs where attempts >= max_attempts and updated_at > now() - interval '1 hour'",
      );
      snap.failedJobsLastHour = Number(rows[0]?.n ?? 0);
    } catch {
      snap.failedJobsLastHour = null;
    }
  }
  if (want.has("disk_used")) {
    try {
      const { statfs } = await import("node:fs/promises");
      const { diskState } = await import("./diagnostics-core.ts");
      const dir = env.CROK_DATA_DIR?.trim() || "/var/lib/crok";
      const f = await statfs(dir);
      const d = diskState({ totalBytes: f.blocks * f.bsize, freeBytes: f.bavail * f.bsize }, dir);
      snap.diskUsedPct = d.available ? d.usedPct : null;
    } catch {
      snap.diskUsedPct = null;
    }
  }
  if (want.has("backup_age")) {
    const dir = env.CROK_BACKUP_DIR?.trim() || "";
    if (dir) {
      try {
        const { readdir, stat } = await import("node:fs/promises");
        let newest: number | null = null;
        for (const name of await readdir(dir)) {
          const m = (await stat(dir + "/" + name)).mtimeMs;
          if (newest == null || m > newest) newest = m;
        }
        snap.backupAgeHours = newest == null ? "none" : Math.round(((now - newest) / 3_600_000) * 10) / 10;
      } catch {
        snap.backupAgeHours = null;
      }
    }
  }
  if (want.has("deploy_failed")) {
    try {
      const sql = await getSql();
      const rows = await sql.query<{ result: string | null; sha: string | null; finished_at: string | Date | null }>(
        "select result, sha, finished_at from deploys where finished_at is not null order by started_at desc limit 1",
      );
      const row = rows[0];
      snap.lastDeploy = row
        ? { result: String(row.result ?? ""), sha: String(row.sha ?? ""), finishedAt: row.finished_at ? new Date(row.finished_at).toISOString() : null }
        : null;
    } catch {
      snap.lastDeploy = null;
    }
  }
  return snap;
}

export type AlertCheckResult = {
  checked: boolean;
  at: string;
  raised: number;
  cleared: number;
  open: number;
};

let lastCheck: AlertCheckResult | null = null;

export function lastAlertCheck(): AlertCheckResult | null {
  return lastCheck;
}

/** One check. With every rule off it returns checked:false and touches nothing. */
export async function runAlertCheck(env: Env = process.env, now = Date.now()): Promise<AlertCheckResult> {
  const at = new Date(now).toISOString();
  const rules = await loadAlertRules();
  const anyOn = rules.some((r) => r.enabled);
  const { rowsOpen } = await withInstallScope(async (tx) => ({
    rowsOpen: await (tx as Tx).query<{ id: number | string; rule_key: string }>("select id, rule_key from crok_alert where cleared_at is null", []),
  }));
  if (!anyOn && rowsOpen.length === 0) {
    lastCheck = { checked: false, at, raised: 0, cleared: 0, open: 0 };
    return lastCheck;
  }
  const snap = anyOn ? await collectAlertSnapshot(rules, env, now) : null;
  const findings = snap ? evaluateAlerts(snap, rules) : [];
  const plan = planAlertChanges(
    rowsOpen.map((r) => ({ id: Number(r.id), key: r.rule_key })),
    findings,
    rules,
  );
  const mail: { kind: "raised" | "recovered"; key: string; message: string }[] = [];
  await withInstallScope(async (raw) => {
    const tx = raw as Tx;
    for (const f of plan.raise) {
      const spec = alertRuleSpec(f.key);
      const inserted = await tx.query<{ id: number }>(
        "insert into crok_alert (rule_key, severity, message, value, threshold) values ($1, $2, $3, $4, $5) on conflict do nothing returning id",
        [f.key, spec?.severity ?? "warn", f.message.slice(0, 500), f.value, f.threshold],
      );
      if (inserted.length) mail.push({ kind: "raised", key: f.key, message: f.message });
    }
    for (const r of plan.refresh) {
      await tx.query("update crok_alert set last_seen_at = now(), message = $2, value = $3 where id = $1 and cleared_at is null", [
        r.id,
        r.finding.message.slice(0, 500),
        r.finding.value,
      ]);
    }
    for (const c of plan.clear) {
      const done = await tx.query<{ id: number; message: string }>(
        "update crok_alert set cleared_at = now(), cleared_why = $2 where id = $1 and cleared_at is null returning id, message",
        [c.id, c.why],
      );
      if (done.length && c.why === "recovered") {
        const f = findings.find((x) => x.key === c.key);
        mail.push({ kind: "recovered", key: c.key, message: f?.message ?? "" });
      }
    }
  });
  const emailOn = new Set(rules.filter((r) => r.email).map((r) => r.key as string));
  const toSend = mail.filter((m) => emailOn.has(m.key));
  if (toSend.length) await mailOwners(toSend, at);
  const open = rowsOpen.length + plan.raise.length - plan.clear.length;
  lastCheck = { checked: true, at, raised: plan.raise.length, cleared: plan.clear.length, open: Math.max(0, open) };
  return lastCheck;
}

async function mailOwners(items: { kind: "raised" | "recovered"; key: string; message: string }[], at: string): Promise<void> {
  try {
    const [{ refreshOwners }, { ownerEmails }, { resolveChannel, sendSystemMail }] = await Promise.all([
      import("./owner-store.ts"),
      import("./shop.ts"),
      import("./system-mail.server.ts"),
    ]);
    const channel = await resolveChannel("system");
    if (channel.mode === "off") return;
    await refreshOwners();
    const to = [...new Set(ownerEmails().map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@")))];
    for (const item of items) {
      const body = alertMail(item.kind, item.key, item.message, at);
      for (const addr of to) {
        await sendSystemMail("system", { to: addr, subject: body.subject, text: body.text }, { logTag: "crok-alert" }).catch(() => "logged" as const);
      }
    }
  } catch (err) {
    console.error("[alerts] mail", err instanceof Error ? err.name : "unknown");
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
let starter: ReturnType<typeof setTimeout> | null = null;
let running = false;

export function alertPollAllowed(env: Env = process.env): boolean {
  if (env.NODE_TEST_CONTEXT) return false;
  if (env.CROK_ALERTS_POLL === "0") return false;
  return true;
}

/** Start the five-minute check. Safe to call twice. */
export function ensureAlertPoll(): void {
  if (!alertPollAllowed() || timer) return;
  const tick = () => {
    if (running) return;
    running = true;
    void runAlertCheck()
      .catch((err) => {
        console.error("[alerts]", err instanceof Error ? err.message.slice(0, 160) : "unknown");
      })
      .finally(() => {
        running = false;
      });
  };
  starter = setTimeout(tick, 30_000);
  starter.unref?.();
  timer = setInterval(tick, ALERT_CHECK_MS);
  timer.unref?.();
}

export function stopAlertPoll(): void {
  if (starter) clearTimeout(starter);
  starter = null;
  if (timer) clearInterval(timer);
  timer = null;
}
