/**
 * Diagnostics > Alerts. Read for anyone who can open Diagnostics; rules,
 * acknowledge, and "check now" need Diagnostics write (the same seats that can
 * change anything else on the desk). See alerts-core.ts.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { ALERT_RULES, validateAlertRules, type AlertRule, type AlertSeverity } from "./alerts-core.ts";

export type AlertRow = {
  id: number;
  key: string;
  severity: AlertSeverity;
  message: string;
  value: number | null;
  threshold: number | null;
  raisedAt: string;
  lastSeenAt: string;
  clearedAt: string | null;
  clearedWhy: string | null;
  ackedAt: string | null;
};

export type AlertsView = {
  canWrite: boolean;
  rules: AlertRule[];
  specs: typeof ALERT_RULES;
  open: AlertRow[];
  history: AlertRow[];
  lastCheck: { checked: boolean; at: string; raised: number; cleared: number; open: number } | null;
  installed: boolean;
};

type Raw = {
  id: number | string;
  rule_key: string;
  severity: string;
  message: string;
  value: number | string | null;
  threshold: number | string | null;
  raised_at: string | Date;
  last_seen_at: string | Date;
  cleared_at: string | Date | null;
  cleared_why: string | null;
  acked_at: string | Date | null;
};

const iso = (v: string | Date | null) => (v ? new Date(v).toISOString() : null);
const num = (v: number | string | null) => (v == null ? null : Number(v));

function rowOf(r: Raw): AlertRow {
  return {
    id: Number(r.id),
    key: r.rule_key,
    severity: r.severity === "critical" ? "critical" : "warn",
    message: r.message,
    value: num(r.value),
    threshold: num(r.threshold),
    raisedAt: iso(r.raised_at) ?? "",
    lastSeenAt: iso(r.last_seen_at) ?? "",
    clearedAt: iso(r.cleared_at),
    clearedWhy: r.cleared_why,
    ackedAt: iso(r.acked_at),
  };
}

const COLS = "id, rule_key, severity, message, value, threshold, raised_at, last_seen_at, cleared_at, cleared_why, acked_at";

export const getAlerts = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<AlertsView> => {
    const { assertDiagnosticsRead } = await import("@/lib/install-ops.server");
    const { diagnosticsAccess } = await import("@/lib/install-ops");
    const seat = await assertDiagnosticsRead(context.userId);
    const canWrite = diagnosticsAccess(seat) === "write";
    const { withInstallScope } = await import("./shop-scope.ts");
    const { loadAlertRules, lastAlertCheck } = await import("./alerts.server.ts");
    try {
      return await withInstallScope(async (tx) => {
        const rules = await loadAlertRules(tx);
        const open = await tx.query<Raw>("select " + COLS + " from crok_alert where cleared_at is null order by id desc", []);
        const history = await tx.query<Raw>("select " + COLS + " from crok_alert where cleared_at is not null order by id desc limit 50", []);
        return { canWrite, rules, specs: ALERT_RULES, open: open.map(rowOf), history: history.map(rowOf), lastCheck: lastAlertCheck(), installed: true };
      });
    } catch {
      // Before 0284 the tables are missing: show the rules as off.
      const { mergeAlertRules } = await import("./alerts-core.ts");
      return { canWrite: false, rules: mergeAlertRules([]), specs: ALERT_RULES, open: [], history: [], lastCheck: null, installed: false };
    }
  });

const ruleInput = z.object({
  key: z.string().max(40),
  enabled: z.boolean(),
  threshold: z.number().finite(),
  email: z.boolean(),
});

export const saveAlertRules = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ rules: z.array(ruleInput).max(20) }).parse(input))
  .handler(async ({ context, data }) => {
    const { assertDiagnosticsWrite } = await import("@/lib/install-ops.server");
    await assertDiagnosticsWrite(context.userId);
    const checked = validateAlertRules(data.rules);
    if (!checked.ok) throw new Error(checked.message);
    const { withInstallScope } = await import("./shop-scope.ts");
    await withInstallScope(async (tx) => {
      for (const r of checked.rules) {
        await tx.query(
          "insert into crok_alert_rule (rule_key, enabled, threshold, email, updated_at, updated_by) values ($1, $2, $3, $4, now(), $5) " +
            "on conflict (rule_key) do update set enabled = excluded.enabled, threshold = excluded.threshold, email = excluded.email, updated_at = now(), updated_by = excluded.updated_by",
          [r.key, r.enabled, r.threshold, r.email, context.userId],
        );
      }
    });
    const on = checked.rules.filter((r) => r.enabled).length;
    await noteChange(context.userId, "diagnostics", "{who} saved alert rules (" + on + " on).");
    return { ok: true as const };
  });

export const acknowledgeAlert = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const { assertDiagnosticsWrite } = await import("@/lib/install-ops.server");
    await assertDiagnosticsWrite(context.userId);
    const { withInstallScope } = await import("./shop-scope.ts");
    await withInstallScope((tx) =>
      tx.query("update crok_alert set acked_at = now(), acked_by = $2 where id = $1 and acked_at is null", [data.id, context.userId]),
    );
    return { ok: true as const };
  });

export const checkAlertsNow = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { assertDiagnosticsWrite } = await import("@/lib/install-ops.server");
    await assertDiagnosticsWrite(context.userId);
    const { runAlertCheck } = await import("./alerts.server.ts");
    return runAlertCheck();
  });
