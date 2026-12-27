/**
 * Desk and sign-in remote gate.
 * Report mode allows the request and records a would-refuse row.
 * Enforce mode answers a plain page. Off skips the check.
 * The stored Developer flag is the only person check. Email lists are not.
 */
import type { JWTVerifyGetKey } from "jose";
import {
  accessCertsUrl,
  accessIssuer,
  accessKeyResolver,
  fetchAccessJwks,
  verifyAccessJwt,
  ACCESS_JWT_HEADER,
  type AccessJwksFetch,
} from "./access-jwt.ts";
import { isLocalProxyPeer } from "./client-ip.ts";
import { decideRemoteGate, isRemoteGateExempt, readIngressView, type GateDecision } from "./ingress-core.ts";

export const REFUSAL_MESSAGE = "This desk is not open from this network.";

/** One warning per key, then again after an hour. Not once per request. */
const WARN_AGAIN_MS = 60 * 60 * 1000;
const warnedAt = new Map<string, number>();

export function resetRemoteGateWarnings(): void {
  warnedAt.clear();
}

export type GateSession = { userId: string; email: string };

export type AuditRow = {
  userId: string;
  ingress: string;
  reason: string;
  trustedIp: string;
  path: string;
  action: "would_refuse" | "refuse";
};

export type AuditWrite = { inserted: boolean };

export type RecentRefusal = {
  userId: string;
  email: string;
  ingress: string;
  reason: string;
  trustedIp: string;
  hits: number;
  at: string;
};

export type GateDeps = {
  env: Record<string, string | undefined>;
  readSession: (headers: Headers) => Promise<GateSession | null>;
  developerFlag: (userId: string) => Promise<boolean>;
  audit: (row: AuditRow) => Promise<void | AuditWrite>;
  log: (line: string) => void;
  warn: (line: string) => void;
  /** When set, the hourly warning clock stays on this map instead of the process map. */
  warnedAt?: Map<string, number>;
  /** Clock for the hourly warning. Tests pass a fixed time. */
  now?: () => number;
  getKey?: JWTVerifyGetKey;
  fetchJwks?: AccessJwksFetch;
};

export type GateInput = {
  url: URL;
  headers: Headers;
  socketAddress: string;
};

export function hasSessionCookie(cookie: string | null | undefined): boolean {
  return /(?:^|;\s*)__Host-grok-auth\.session_token=/.test(cookie ?? "");
}

function oneLine(value: string, max: number): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
}

export function refusalPage(): Response {
  const body = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CROK</title>
<body style="margin:2rem;font-family:sans-serif;background:#1c1f22;color:#e8e6e3">
<p>${REFUSAL_MESSAGE}</p>
</body>
</html>
`;
  return new Response(body, {
    status: 403,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex",
    },
  });
}

function warnHourly(deps: GateDeps, key: string, line: string): void {
  const seen = deps.warnedAt ?? warnedAt;
  const now = deps.now ? deps.now() : Date.now();
  const prev = seen.get(key);
  if (prev !== undefined && now - prev < WARN_AGAIN_MS) return;
  seen.set(key, now);
  deps.warn(line);
}

/**
 * A direct loopback peer with no Cloudflare headers is this machine
 * (crok status, doctor, and other local checks). A tunnel that dials
 * loopback still sends Cloudflare headers and stays remote.
 */
export function machineLoopback(socketAddress: string, headers: Headers): boolean {
  if (!isLocalProxyPeer(socketAddress)) return false;
  const cloudflare = Boolean(headers.get("cf-ray")?.trim() || headers.get("cf-connecting-ip")?.trim());
  return !cloudflare;
}

export function gateLogLine(row: AuditRow): string {
  const who = oneLine(row.userId, 80) || "-";
  return `remote-gate ${row.action} ingress=${oneLine(row.ingress, 16)} reason=${oneLine(row.reason, 40)} ip=${oneLine(row.trustedIp, 64)} path=${oneLine(row.path, 200)} user=${who}`;
}

export async function handleRemoteGate(input: GateInput, deps: GateDeps): Promise<Response | null> {
  if (machineLoopback(input.socketAddress, input.headers)) return null;
  const path = input.url.pathname || "/";
  // Host only. X-Forwarded-Host is not a way onto the desk: the careers
  // middleware already answers that host and does not call through.
  if (isRemoteGateExempt(path, [input.headers.get("host")], deps.env)) return null;

  const view = readIngressView(input.headers, input.socketAddress, deps.env);
  if (view.invalidMode) {
    warnHourly(
      deps,
      "mode",
      "remote-gate: CROK_REMOTE_GATE is not off, report, or enforce. Using report, which allows the request and records would-refuse.",
    );
  }
  if (view.mode === "off" || view.place === "office") return null;

  const issuer = accessIssuer(view.teamDomain);
  const configReady = Boolean(issuer && view.audience && accessCertsUrl(view.teamDomain));
  if (!configReady) {
    warnHourly(
      deps,
      view.mode === "enforce" ? "config-enforce" : "config-report",
      view.mode === "enforce"
        ? "remote-gate: CROK_ACCESS_TEAM_DOMAIN or CROK_ACCESS_AUD is unset. Enforce mode refuses remote desk requests."
        : "remote-gate: CROK_ACCESS_TEAM_DOMAIN or CROK_ACCESS_AUD is unset. Report mode allows remote desk requests and records would-refuse. Set both before CROK_REMOTE_GATE=enforce.",
    );
  }

  let jwt: "ok" | "missing" | "invalid" = "missing";
  if (configReady) {
    const token = input.headers.get(ACCESS_JWT_HEADER)?.trim() ?? "";
    if (!token) jwt = "missing";
    else {
      const getKey =
        deps.getKey ??
        accessKeyResolver(accessCertsUrl(view.teamDomain), deps.fetchJwks ?? fetchAccessJwks);
      jwt = await verifyAccessJwt(token, { issuer, audience: view.audience, getKey });
    }
  }

  let signedIn = false;
  let developerFlag = false;
  let lookupError = false;
  let userId = "";
  if (hasSessionCookie(input.headers.get("cookie"))) {
    try {
      const session = await deps.readSession(input.headers);
      if (session?.userId) {
        signedIn = true;
        userId = session.userId;
        try {
          developerFlag = await deps.developerFlag(session.userId);
        } catch {
          developerFlag = false;
        }
      }
    } catch {
      lookupError = true;
    }
  }

  const decision: GateDecision = decideRemoteGate({
    mode: view.mode,
    place: view.place,
    ingress: view.ingress,
    configReady,
    jwt,
    signedIn,
    developerFlag,
    lookupError,
  });
  if (decision.action === "allow") return null;

  const row: AuditRow = {
    userId: oneLine(userId, 80),
    ingress: decision.ingress,
    reason: oneLine(decision.reason, 40),
    trustedIp: oneLine(view.trustedIp, 64),
    path: oneLine(path.split("?")[0] ?? "/", 200),
    action: decision.action,
  };
  let inserted = true;
  try {
    const wrote = await deps.audit(row);
    if (wrote && wrote.inserted === false) inserted = false;
  } catch {
    deps.warn("remote-gate: audit write failed");
  }
  if (inserted) deps.log(gateLogLine(row));
  return decision.action === "refuse" ? refusalPage() : null;
}

type Query = (text: string, params?: unknown[]) => Promise<Array<Record<string, unknown>>>;

/**
 * Unset means 90 days. Empty or 0 leaves the rows in place.
 * A non-integer or a value outside 1–3650 also means 90 days.
 */
export function remoteGateKeepDays(raw: string | undefined): number | null {
  if (raw == null) return 90;
  const text = String(raw).trim();
  if (text === "" || text === "0") return null;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1 || n > 3650) return 90;
  return n;
}

/** Same person, address, ingress class, and reason share one row for 10 minutes. */
export async function writeGateAudit(q: Query, row: AuditRow): Promise<AuditWrite> {
  const rows = await q(
    `with hit as (
       update remote_gate_audit
          set hit_count = hit_count + 1,
              last_at = now(),
              path = $6
        where id = (
          select id from remote_gate_audit
           where user_id = $1 and trusted_ip = $2 and ingress = $3 and reason = $4 and action = $5
             and at > now() - interval '10 minutes'
           order by at desc
           limit 1
        )
       returning id
     ),
     ins as (
       insert into remote_gate_audit (user_id, email, ingress, reason, trusted_ip, path, action, hit_count, last_at)
       select $1, '', $3, $4, $2, $6, $5, 1, now()
        where not exists (select 1 from hit)
       returning id
     )
     select (select count(*)::int from ins) as inserted`,
    [row.userId, row.trustedIp, row.ingress, row.reason, row.action, row.path],
  );
  return { inserted: Number(rows[0]?.inserted ?? 0) > 0 };
}

export async function wouldRefuseCount(q: Query): Promise<number | null> {
  try {
    const rows = await q(
      `select coalesce(sum(hit_count), 0)::int as n from remote_gate_audit
        where action = 'would_refuse' and at > now() - interval '24 hours'`,
    );
    const n = Number(rows[0]?.n ?? 0);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/** Email comes from the person record, not from the audit row. */
export async function recentWouldRefuse(q: Query): Promise<RecentRefusal[]> {
  try {
    const rows = await q(
      `select a.user_id, coalesce(nullif(btrim(u.email), ''), '') as email,
              a.ingress, a.reason, a.trusted_ip, a.hit_count, a.at
         from remote_gate_audit a
         left join "user" u on u.id = a.user_id and a.user_id <> ''
        where a.action = 'would_refuse' and a.at > now() - interval '24 hours'
        order by a.at desc
        limit 8`,
    );
    return rows.map((row) => ({
      userId: String(row.user_id ?? ""),
      email: String(row.email ?? ""),
      ingress: String(row.ingress ?? ""),
      reason: String(row.reason ?? ""),
      trustedIp: String(row.trusted_ip ?? ""),
      hits: Number(row.hit_count ?? 1),
      at: row.at instanceof Date ? row.at.toISOString() : String(row.at ?? ""),
    }));
  } catch {
    return [];
  }
}

export async function purgeRemoteGateAudit(q: Query, rawDays: string | undefined): Promise<number> {
  const days = remoteGateKeepDays(rawDays);
  if (days == null) return 0;
  const rows = await q(
    `delete from remote_gate_audit
      where last_at < now() - ($1::int * interval '1 day')
      returning 1 as n`,
    [days],
  );
  return rows.length;
}
