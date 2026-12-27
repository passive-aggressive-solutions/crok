import type { FetchLike } from "./jmap";

/**
 * Cloudflare Email Routing rules for CROK-hosted mailboxes.
 *
 * Catch-all rules do not apply to subdomains (e.g. lab.crok.us.com), so every
 * hosted mailbox needs its own literal rule: to == <address> -> Worker
 * crok-mail-inbound. The token only needs Zone > Email Routing Rules > Edit on
 * crok.us.com. This module never touches DNS (apex MX/SPF/DMARC stay Proton's).
 *
 * Everything here is best effort: a missing config or a Cloudflare error logs a
 * warning and returns; it never throws, so provisioning is never broken by it.
 */

export const DEFAULT_ROUTING_WORKER = "crok-mail-inbound";

export type RoutingConfig = { token: string; zoneId: string; worker: string; fetch?: FetchLike; apiBase?: string };
export type Logger = { warn: (msg: string) => void };

export function readRoutingConfig(env: Record<string, string | undefined>): RoutingConfig | null {
  // Demo instance never touches Cloudflare Email Routing, even if a token leaks into its env.
  if ((env.CROK_DEMO_MODE ?? "").trim() === "1") return null;
  const token = (env.MAIL_CF_API_TOKEN ?? "").trim();
  const zoneId = (env.MAIL_CF_ZONE_ID ?? "").trim();
  if (!token || !zoneId) return null;
  return { token, zoneId, worker: DEFAULT_ROUTING_WORKER };
}

type Rule = {
  id: string;
  matchers?: { type?: string; field?: string; value?: string }[];
  actions?: { type?: string; value?: string[] }[];
};

function req(cfg: RoutingConfig, path: string, init: RequestInit = {}) {
  const f = cfg.fetch ?? ((i: string, x?: RequestInit) => fetch(i, x));
  const base = (cfg.apiBase ?? "https://api.cloudflare.com/client/v4").replace(/\/$/, "");
  return f(`${base}/zones/${encodeURIComponent(cfg.zoneId)}/email/routing/rules${path}`, {
    ...init,
    redirect: "manual",
    headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
  });
}

const isFor = (r: Rule, address: string) =>
  (r.matchers ?? []).some((m) => m.type === "literal" && m.field === "to" && (m.value ?? "").toLowerCase() === address);

async function listRules(cfg: RoutingConfig): Promise<Rule[]> {
  const out: Rule[] = [];
  for (let page = 1; page <= 50; page++) {
    const res = await req(cfg, `?page=${page}&per_page=50`);
    if (!res.ok) throw new Error(`list rules failed (${res.status})`);
    const body = (await res.json()) as { result?: Rule[]; result_info?: { total_pages?: number } };
    out.push(...(body.result ?? []));
    if (page >= (body.result_info?.total_pages ?? 1) || !(body.result ?? []).length) break;
  }
  return out;
}

const warnMissing = (log: Logger, what: string, address: string) =>
  log.warn(`[mail] MAIL_CF_API_TOKEN / MAIL_CF_ZONE_ID not set: skipped ${what} Cloudflare Email Routing rule for ${address}. Inbound mail to it will bounce until a literal rule -> ${DEFAULT_ROUTING_WORKER} exists.`);

/** Make sure `address` routes to the inbound Worker. Idempotent. Returns what happened; never throws. */
export async function ensureRoutingRule(
  cfg: RoutingConfig | null,
  rawAddress: string,
  log: Logger = console,
): Promise<"created" | "exists" | "skipped" | "failed"> {
  const address = rawAddress.trim().toLowerCase();
  if (!cfg) return warnMissing(log, "creating", address), "skipped";
  try {
    if ((await listRules(cfg)).some((r) => isFor(r, address))) return "exists";
    const res = await req(cfg, "", {
      method: "POST",
      body: JSON.stringify({
        name: `CROK mailbox ${address}`,
        enabled: true,
        matchers: [{ type: "literal", field: "to", value: address }],
        actions: [{ type: "worker", value: [cfg.worker] }],
      }),
    });
    if (!res.ok) throw new Error(`create rule failed (${res.status})`);
    return "created";
  } catch (e) {
    log.warn(`[mail] Could not create Cloudflare Email Routing rule for ${address}: ${(e as Error).message}`);
    return "failed";
  }
}

/** Remove every literal rule for `address`. Never throws. */
export async function deleteRoutingRule(
  cfg: RoutingConfig | null,
  rawAddress: string,
  log: Logger = console,
): Promise<"deleted" | "missing" | "skipped" | "failed"> {
  const address = rawAddress.trim().toLowerCase();
  if (!cfg) return warnMissing(log, "deleting", address), "skipped";
  try {
    const hits = (await listRules(cfg)).filter((r) => isFor(r, address));
    if (!hits.length) return "missing";
    for (const r of hits) {
      const res = await req(cfg, `/${encodeURIComponent(r.id)}`, { method: "DELETE" });
      if (!res.ok && res.status !== 404) throw new Error(`delete rule failed (${res.status})`);
    }
    return "deleted";
  } catch (e) {
    log.warn(`[mail] Could not delete Cloudflare Email Routing rule for ${address}: ${(e as Error).message}`);
    return "failed";
  }
}
