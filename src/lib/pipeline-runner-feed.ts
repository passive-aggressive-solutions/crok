/**
 * Runner status feed. A small script on the Forgejo container reads runner state with its own
 * read-only admin token and POSTs only the result here, signed. CROK never holds a Forgejo
 * admin token. Server-only: node:crypto must not load in the browser.
 *
 * Request: POST /api/pipeline-runner-status
 *   X-Crok-Signature: sha256=<hex HMAC-SHA256 of the raw body, key CROK_RUNNER_STATUS_SECRET>
 *   {"v":1,"ts":<unix seconds>,"runners":[{"name","status","busy","last_online"}]}
 * The timestamp is inside the signed body. A body is refused when ts is more than 60 s from
 * the server clock, and when ts is not newer than the last snapshot taken (replay).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { FeedRunner, RunnerFeed } from "./pipeline-runners.ts";

export const RUNNER_FEED_MAX_BODY = 16 * 1024;
export const RUNNER_FEED_MAX_AGE_SEC = 60;
export const RUNNER_FEED_MAX_RUNNERS = 32;
export const RUNNER_FEED_SIGNATURE_HEADER = "x-crok-signature";

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const STATUSES = new Set(["online", "offline", "idle", "active"]);

/** The feed is on only when the secret is set. Empty and CHANGE_ME count as unset. */
export function runnerFeedSecret(value: string | undefined): string {
  const v = (value ?? "").trim();
  return !v || v.toUpperCase() === "CHANGE_ME" ? "" : v;
}

export function runnerFeedSignature(secret: string, body: string): string {
  return createHmac("sha256", secret).update(body, "utf8").digest("hex");
}

/** Constant-time check of "sha256=<hex>". A missing or malformed header is false. */
export function runnerFeedSignatureOk(secret: string, body: string, header: string | null | undefined): boolean {
  const match = /^sha256=([0-9a-f]{64})$/i.exec((header ?? "").trim());
  if (!secret || !match?.[1]) return false;
  const expected = Buffer.from(runnerFeedSignature(secret, body), "hex");
  const presented = Buffer.from(match[1].toLowerCase(), "hex");
  return expected.length === presented.length && timingSafeEqual(expected, presented);
}

function lastOnline(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : null;
}

export type RunnerFeedBody =
  | { ok: true; ts: number; runners: FeedRunner[] }
  | { ok: false; error: string };

/** Schema check. Unknown fields are dropped. Never throws. */
export function parseRunnerFeedBody(text: string): RunnerFeedBody {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: "invalid json" };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, error: "invalid body" };
  const o = data as Record<string, unknown>;
  if (o.v !== 1) return { ok: false, error: "unsupported version" };
  if (typeof o.ts !== "number" || !Number.isSafeInteger(o.ts) || o.ts <= 0) return { ok: false, error: "invalid ts" };
  if (!Array.isArray(o.runners) || o.runners.length > RUNNER_FEED_MAX_RUNNERS) return { ok: false, error: "invalid runners" };
  const runners: FeedRunner[] = [];
  const seen = new Set<string>();
  for (const row of o.runners) {
    if (!row || typeof row !== "object" || Array.isArray(row)) return { ok: false, error: "invalid runner" };
    const r = row as Record<string, unknown>;
    if (typeof r.name !== "string" || !NAME.test(r.name)) return { ok: false, error: "invalid runner name" };
    if (typeof r.status !== "string" || !STATUSES.has(r.status)) return { ok: false, error: "invalid runner status" };
    if (typeof r.busy !== "boolean") return { ok: false, error: "invalid runner busy" };
    if (r.last_online != null && typeof r.last_online !== "string") return { ok: false, error: "invalid last_online" };
    if (seen.has(r.name)) return { ok: false, error: "duplicate runner" };
    seen.add(r.name);
    runners.push({
      name: r.name,
      status: r.status as FeedRunner["status"],
      busy: r.busy,
      lastOnline: lastOnline(r.last_online),
    });
  }
  return { ok: true, ts: o.ts, runners };
}

export type RunnerFeedResult =
  | { status: 200; feed: RunnerFeed; ts: number }
  | { status: 401 | 404 | 409 | 413 | 400 | 422; error: string };

/**
 * Everything the endpoint decides, in order, with no I/O:
 * 404 when no secret is set, 413 over the size cap, 401 for a missing or bad signature,
 * 400 for bad JSON, 422 for a bad schema, 401 when ts is more than 60 s from now,
 * 409 when ts is not newer than the last accepted snapshot.
 * The signature is checked before the body is parsed, so an unsigned caller learns nothing.
 */
export function acceptRunnerFeed(input: {
  secret: string | undefined;
  contentLength?: number;
  body: string;
  signature: string | null | undefined;
  nowMs: number;
  lastTs: number;
}): RunnerFeedResult {
  const secret = runnerFeedSecret(input.secret);
  if (!secret) return { status: 404, error: "not found" };
  if (
    (Number.isFinite(input.contentLength) && (input.contentLength ?? 0) > RUNNER_FEED_MAX_BODY) ||
    Buffer.byteLength(input.body, "utf8") > RUNNER_FEED_MAX_BODY
  ) {
    return { status: 413, error: "too large" };
  }
  if (!runnerFeedSignatureOk(secret, input.body, input.signature)) return { status: 401, error: "unauthorized" };
  const parsed = parseRunnerFeedBody(input.body);
  if (!parsed.ok) return { status: parsed.error === "invalid json" ? 400 : 422, error: parsed.error };
  if (Math.abs(input.nowMs / 1000 - parsed.ts) > RUNNER_FEED_MAX_AGE_SEC) return { status: 401, error: "expired" };
  if (parsed.ts <= input.lastTs) return { status: 409, error: "replay" };
  return {
    status: 200,
    ts: parsed.ts,
    feed: {
      receivedAt: new Date(input.nowMs).toISOString(),
      snapshotAt: new Date(parsed.ts * 1000).toISOString(),
      runners: parsed.runners,
    },
  };
}
