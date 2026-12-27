/**
 * Stage events for the Pipeline timeline. Pure: no database, no process.env.
 *
 * Stages that run off this server (the deb build, the staging checks, the logged-in checks, the site
 * banner) post a start event and an end event to POST /api/deploy-events. Dumps and installs are not
 * here: `crok update` writes those as deploy_steps rows, which already carry a start and an end.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { instantIso } from "../../scripts/deploy-record-core.mjs";
import {
  STAGE_EVENT_PHASES,
  STAGE_EVENT_STAGES,
  type StageEvent,
  type StageEventPhase,
  type StageEventStage,
} from "./pipeline-core.ts";
import { bearerValue } from "./route-guards.ts";

export { STAGE_EVENT_PHASES, STAGE_EVENT_STAGES };
export type { StageEvent, StageEventPhase, StageEventStage };

export const STAGE_EVENT_MAX_BODY = 4096;
/** An event stamped further ahead than this is refused: a wrong clock must not draw the future. */
export const STAGE_EVENT_FUTURE_SKEW_MS = 5 * 60_000;
/** An event stamped older than this is refused. */
export const STAGE_EVENT_MAX_AGE_MS = 30 * 24 * 3_600_000;

const STAGE_SET = new Set<string>(STAGE_EVENT_STAGES);
const PHASE_SET = new Set<string>(STAGE_EVENT_PHASES);

export type StageEventParse = { ok: true; event: StageEvent } | { ok: false; error: string };

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** Validate one posted body. Unknown keys are ignored. `at` is optional and defaults to nowMs. */
export function parseStageEvent(body: unknown, nowMs: number): StageEventParse {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "body must be a JSON object" };
  }
  const rec = body as Record<string, unknown>;
  const sha = text(rec.sha, 64).toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(sha)) return { ok: false, error: "sha must be 7 to 40 hex digits" };
  const stage = text(rec.stage, 40);
  if (!STAGE_SET.has(stage)) {
    return { ok: false, error: `stage must be one of ${STAGE_EVENT_STAGES.join(", ")}` };
  }
  const phase = text(rec.phase, 10);
  if (!PHASE_SET.has(phase)) return { ok: false, error: "phase must be start or end" };
  let at = new Date(nowMs).toISOString();
  if (rec.at !== undefined && rec.at !== null && rec.at !== "") {
    const parsed = typeof rec.at === "string" ? instantIso(rec.at) : null;
    if (!parsed)
      return { ok: false, error: "at must be an ISO 8601 time, for example 2026-12-14T20:30:00Z" };
    const ms = Date.parse(parsed);
    if (ms > nowMs + STAGE_EVENT_FUTURE_SKEW_MS) return { ok: false, error: "at is in the future" };
    if (ms < nowMs - STAGE_EVENT_MAX_AGE_MS)
      return { ok: false, error: "at is more than 30 days old" };
    at = parsed;
  }
  const rawStatus = text(rec.status, 10).toLowerCase();
  if (rawStatus && rawStatus !== "ok" && rawStatus !== "failed") {
    return { ok: false, error: "status must be ok or failed" };
  }
  // A start event has no outcome yet. A status sent with it is ignored.
  const status: "ok" | "failed" = phase === "end" && rawStatus === "failed" ? "failed" : "ok";
  const run = text(rec.run, 40);
  if (run && !/^[A-Za-z0-9._-]+$/.test(run)) {
    return { ok: false, error: "run may use letters, digits, dot, dash and underscore only" };
  }
  return {
    ok: true,
    event: {
      sha,
      stage: stage as StageEventStage,
      phase: phase as StageEventPhase,
      status,
      run,
      at,
      actor: text(rec.actor, 64).replace(/[^A-Za-z0-9._@+ -]/g, ""),
      note: text(rec.note, 200).split("").map((ch) => (ch.charCodeAt(0) < 32 ? " " : ch)).join(""),
    },
  };
}

/** SHA-256 both sides, then a constant-time compare. Length is not a signal. */
export function stageEventTokenOk(
  authorization: string | null | undefined,
  secret: string,
): boolean {
  const got = bearerValue(authorization) ?? "";
  const a = createHash("sha256").update(got).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
}

export type StageEventStore = (event: StageEvent) => Promise<"stored" | "duplicate">;

function reply(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store", ...extra } });
}

/**
 * POST /api/deploy-events.
 * Unset token: 404 before anything is compared. Wrong or missing bearer: 401. Body over 4 KB: 413.
 * Not JSON: 400. Bad fields: 422. A repeated (sha, stage, run, phase) is 200 with stored false.
 */
export async function handleStageEvent(
  request: Request,
  token: string,
  store: StageEventStore,
  nowMs: number,
): Promise<Response> {
  const secret = token.trim();
  if (!secret) return reply({ error: "not found" }, 404);
  if (request.method !== "POST")
    return reply({ error: "method not allowed" }, 405, { allow: "POST" });
  if (!stageEventTokenOk(request.headers.get("authorization"), secret)) {
    return reply({ error: "unauthorized" }, 401);
  }
  const declared = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(declared) && declared > STAGE_EVENT_MAX_BODY)
    return reply({ error: "too large" }, 413);
  const raw = await request.text();
  if (raw.length > STAGE_EVENT_MAX_BODY) return reply({ error: "too large" }, 413);
  let body: unknown;
  try {
    body = JSON.parse(raw) as unknown;
  } catch {
    return reply({ error: "invalid json" }, 400);
  }
  const parsed = parseStageEvent(body, nowMs);
  if (!parsed.ok) return reply({ error: parsed.error }, 422);
  try {
    const result = await store(parsed.event);
    return reply(
      {
        ok: true,
        stored: result === "stored",
        sha: parsed.event.sha,
        stage: parsed.event.stage,
        phase: parsed.event.phase,
        at: parsed.event.at,
      },
      200,
    );
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err
        ? String((err as { code: unknown }).code)
        : "";
    if (code === "42P01") return reply({ error: "migration 0278 is not applied yet" }, 503);
    return reply({ error: "unavailable" }, 503);
  }
}
