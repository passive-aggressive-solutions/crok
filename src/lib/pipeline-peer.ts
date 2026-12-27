/**
 * Read-only deploy peer for Pipeline.
 * Staging keeps its own database, so production asks this route for that
 * server's recent deploy rows. No session, no secrets, no other tables.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { normalizeFingerprint, type HistoryDeploy } from "./pipeline-core.ts";
import { bearerValue } from "./route-guards.ts";

export const PEER_STAGES = ["backup", "install", "rollback"] as const;
export type PeerStage = (typeof PEER_STAGES)[number];

export type PeerRow = {
  sha: string;
  stage: PeerStage;
  start: string;
  end: string | null;
  rc: string;
  dump: string;
};

export type PeerRead =
  | { ok: true; rows: PeerRow[] }
  | { ok: false; reason: "missing" | "down" };

const STAGE_SET = new Set<string>(PEER_STAGES);

/** SHA-256 both sides, then a constant-time compare. Length is not a signal. */
export function peerTokenOk(authorization: string | null | undefined, secret: string): boolean {
  const got = bearerValue(authorization) ?? "";
  const a = createHash("sha256").update(got).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
}

export function sanitizePeerRows(value: unknown): PeerRow[] {
  if (!Array.isArray(value)) return [];
  const out: PeerRow[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const sha = typeof rec.sha === "string" ? rec.sha.trim().toLowerCase() : "";
    if (!/^[0-9a-f]{7,40}$/.test(sha)) continue;
    const stage = typeof rec.stage === "string" ? rec.stage : "";
    if (!STAGE_SET.has(stage)) continue;
    const start = typeof rec.start === "string" ? rec.start : "";
    if (!start) continue;
    const end = typeof rec.end === "string" && rec.end ? rec.end : null;
    const rc = typeof rec.rc === "string" ? rec.rc.slice(0, 32) : "";
    out.push({
      sha,
      stage: stage as PeerStage,
      start,
      end,
      rc,
      dump: cleanDump(rec.dump),
    });
    if (out.length >= 80) break;
  }
  return out;
}

export function peerRowsFromDeploys(deploys: readonly HistoryDeploy[]): PeerRow[] {
  const out: PeerRow[] = [];
  for (const deploy of deploys.slice(0, 40)) {
    for (const step of deploy.steps) {
      if (step.name !== "backup" && step.name !== "install" && step.name !== "rollback") continue;
      out.push({
        sha: deploy.sha.trim().toLowerCase(),
        stage: step.name,
        start: step.startedAt || deploy.startedAt,
        end: step.finishedAt,
        rc: step.status,
        dump: step.name === "backup" ? cleanDump(dumpFromLog(step.log)) : "",
      });
      if (out.length >= 80) return sanitizePeerRows(out);
    }
  }
  return sanitizePeerRows(out);
}

export function deploysFromPeerRows(rows: readonly PeerRow[]): HistoryDeploy[] {
  const groups = new Map<string, HistoryDeploy>();
  for (const row of sanitizePeerRows(rows)) {
    let deploy = groups.get(row.sha);
    if (!deploy) {
      deploy = {
        id: `peer-${row.sha}`,
        environment: "staging",
        sha: row.sha,
        shortSha: row.sha.slice(0, 7),
        startedAt: row.start,
        finishedAt: row.end,
        result: "ok",
        steps: [],
      };
      groups.set(row.sha, deploy);
    }
    deploy.steps.push({
      name: row.stage,
      status: row.rc || "ok",
      startedAt: row.start,
      finishedAt: row.end,
      log: row.stage === "backup" && row.dump ? `backup ${row.dump}` : "",
    });
    if (Date.parse(row.start) < Date.parse(deploy.startedAt)) deploy.startedAt = row.start;
    if (row.end && Date.parse(row.end) > Date.parse(deploy.finishedAt || ""))
      deploy.finishedAt = row.end;
    if (row.stage === "rollback") deploy.result = "rolled_back";
    else if (row.rc === "failed" && deploy.result !== "rolled_back") deploy.result = "failed";
  }
  return [...groups.values()];
}

/**
 * GET /api/pipeline-peer.
 * Unset token is 404, before any compare. A bad bearer is 401. The body is
 * only sha, stage, start, end, rc, and dump.
 */
export async function handlePipelinePeer(
  request: Request,
  token: string,
  load: () => Promise<unknown>,
): Promise<Response> {
  const secret = token.trim();
  if (!secret) return peerJson({ error: "not found" }, 404);
  if (!peerTokenOk(request.headers.get("authorization"), secret)) {
    return peerJson({ error: "unauthorized" }, 401);
  }
  try {
    return peerJson({ rows: sanitizePeerRows(await load()) }, 200);
  } catch {
    return peerJson({ error: "unavailable" }, 503);
  }
}

export async function readPeerRows(
  input: { url: string; token: string; fingerprint: string },
  request: (
    url: string,
    init: { headers: Record<string, string> },
  ) => Promise<{ status: number; body: string }>,
): Promise<PeerRead> {
  const token = input.token.trim();
  const base = input.url.trim().replace(/\/+$/, "");
  if (!token || !base) return { ok: false, reason: "missing" };
  if (!base.startsWith("https://")) return { ok: false, reason: "down" };
  const pin = input.fingerprint.trim();
  if (pin && normalizeFingerprint(pin).length !== 64) return { ok: false, reason: "down" };
  const target = base.endsWith("/api/pipeline-peer") ? base : `${base}/api/pipeline-peer`;
  try {
    const res = await request(target, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    });
    if (res.status !== 200) return { ok: false, reason: "down" };
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(res.body);
    } catch {
      return { ok: false, reason: "down" };
    }
    const rows =
      parsed && typeof parsed === "object" ? (parsed as { rows?: unknown }).rows : undefined;
    return { ok: true, rows: sanitizePeerRows(rows) };
  } catch {
    return { ok: false, reason: "down" };
  }
}

function dumpFromLog(log: string): string {
  return (
    log
      .split(";")[0]
      ?.replace(/^backup\s+/i, "")
      .trim() ?? ""
  );
}

function cleanDump(value: unknown): string {
  if (typeof value !== "string") return "";
  const base = value.split(/[/\\]/).pop() ?? "";
  if (!base.endsWith(".dump") || base.length > 180 || base.includes("..")) return "";
  return /^[\w.-]+$/.test(base) ? base : "";
}

function peerJson(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}
