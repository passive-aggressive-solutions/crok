/**
 * Expiring read-only share link for the Northline v2 lab site. Server-only (node:crypto).
 *
 *   /share/lab/<token>/…   opens ONLY the concept files, read-only, with no CROK session, nav or app data.
 *
 * The token is 256 random bits (base64url, 43 characters). Only its SHA-256 is stored. Every link has an
 * explicit expiry (default 7 days) and can be revoked at any time. Expired and revoked links answer 410,
 * unknown ones 404. Only the software owner (owner@example.com) may create, list or revoke links.
 * The route is a Nitro middleware (server/middleware/crok-lab-share.ts) that answers before sign-in and the
 * remote gate, so it never reads a cookie or a session.
 */
import { createHash, randomBytes } from "node:crypto";
import { takeRate, type RateState } from "./pipeline-live-core.ts";
import {
  LAB_SITE_HEADERS,
  isLabSitesOwner,
  labFileKey,
  labFileResponse,
  type LabFiles,
} from "./lab-sites-core.ts";

export const LAB_SHARE_PATH = "/share/lab";
/** The one site a link opens. */
export const LAB_SHARE_VARIANT = "concept";
export const LAB_SHARE_DEFAULT_HOURS = 168;
export const LAB_SHARE_MIN_HOURS = 1;
export const LAB_SHARE_MAX_HOURS = 24 * 90;
/** Token lookups allowed per client address per minute. A page is about ten requests. */
export const LAB_SHARE_RATE_LIMIT = 120;
export const LAB_SHARE_RATE_WINDOW_MS = 60_000;

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function newShareToken(): string {
  return randomBytes(32).toString("base64url");
}

export function isShareToken(value: string): boolean {
  return TOKEN_RE.test(value);
}

export function hashShareToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** /share/lab/<token>[/rest] to its parts. Null when the path is not under the share prefix. */
export function parseSharePath(pathname: string): { token: string; rest: string } | null {
  const prefix = LAB_SHARE_PATH + "/";
  if (!pathname.startsWith(prefix)) return null;
  const tail = pathname.slice(prefix.length);
  const slash = tail.indexOf("/");
  const token = slash < 0 ? tail : tail.slice(0, slash);
  const rest = slash < 0 ? "" : tail.slice(slash + 1);
  return { token, rest };
}

export function isSharePath(pathname: string): boolean {
  return pathname === LAB_SHARE_PATH || pathname.startsWith(LAB_SHARE_PATH + "/");
}

/** Expiry from a number of hours. Always explicit: there is no "never". */
export function shareExpiry(
  hours: unknown,
  now: Date,
): { ok: true; expiresAt: Date; hours: number } | { ok: false; error: string } {
  const h = hours === undefined || hours === null || hours === "" ? LAB_SHARE_DEFAULT_HOURS : Number(hours);
  if (!Number.isFinite(h) || h < LAB_SHARE_MIN_HOURS || h > LAB_SHARE_MAX_HOURS)
    return { ok: false, error: `Expiry must be between ${LAB_SHARE_MIN_HOURS} hour and ${LAB_SHARE_MAX_HOURS / 24} days.` };
  return { ok: true, expiresAt: new Date(now.getTime() + Math.round(h * 3_600_000)), hours: h };
}

/**
 * Make a lab page work under the share path: the Lab switch bar (a link to the owner-only current Northline site) is
 * removed, links to the v2 site point at the share path, and any other /lab/sites/ link is sent to the share home.
 */
export function rewriteForShare(text: string, token: string): string {
  const base = `${LAB_SHARE_PATH}/${token}/`;
  return text
    .replace(/<div class="lab-switch"[^>]*>[\s\S]*?<\/div>/g, "")
    .split("/lab/sites/" + LAB_SHARE_VARIANT + "/")
    .join(base)
    .split("/lab/sites/")
    .join(base);
}

export type ShareLinkRow = { id: string; expiresAt: Date | null; revokedAt: Date | null };
export type ShareLinkView = {
  id: string;
  label: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  lastVisitAt: string | null;
  visits: number;
  status: "active" | "expired" | "revoked";
};
export type ShareVisit = {
  linkId: string | null;
  outcome: "ok" | "expired" | "revoked" | "unknown" | "bad_path";
  path: string;
  ip: string;
  userAgent: string;
  at: Date;
};

export type ShareStore = {
  find(tokenHash: string): Promise<ShareLinkRow | null>;
  visit(row: ShareVisit): Promise<void>;
  create(row: { tokenHash: string; label: string; createdBy: string; expiresAt: Date }): Promise<{ id: string; createdAt: Date }>;
  list(): Promise<
    { id: string; label: string; createdAt: Date; expiresAt: Date; revokedAt: Date | null; lastVisitAt: Date | null; visits: number }[]
  >;
  revoke(id: string, at: Date): Promise<boolean>;
};

export type ShareResult = {
  status: number;
  headers: Record<string, string>;
  body: string | Uint8Array<ArrayBuffer> | null;
};

function plain(status: number, body: string, extra: Record<string, string> = {}): ShareResult {
  return {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex, nofollow",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      ...extra,
    },
    body,
  };
}

function oneLine(value: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max);
}

export type ServeShareInput = {
  method: string;
  pathname: string;
  ip: string;
  userAgent: string;
  now: Date;
  files: LabFiles;
  store: ShareStore;
  rate: RateState;
};

/**
 * One request under /share/lab. Null when the path is not a share path at all (the app handles it).
 * Everything under it is answered here, never by the app.
 */
export async function serveShare(input: ServeShareInput): Promise<ShareResult | null> {
  if (!isSharePath(input.pathname)) return null;
  const method = input.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") return plain(405, "Method not allowed", { allow: "GET, HEAD" });
  if (input.rate.size > 5000) input.rate.clear();
  const limit = takeRate(input.rate, input.ip || "unknown", input.now.getTime(), LAB_SHARE_RATE_LIMIT, LAB_SHARE_RATE_WINDOW_MS);
  if (!limit.ok) return plain(429, "Too many requests", { "retry-after": String(limit.retryAfterSec) });

  const parsed = parseSharePath(input.pathname);
  const log = async (linkId: string | null, outcome: ShareVisit["outcome"]) => {
    try {
      await input.store.visit({
        linkId,
        outcome,
        path: oneLine(input.pathname.replace(/\/share\/lab\/[^/]*/, "/share/lab/<token>"), 300),
        ip: oneLine(input.ip, 80),
        userAgent: oneLine(input.userAgent, 300),
        at: input.now,
      });
    } catch {
      console.error("lab share: visit not logged");
    }
  };
  if (!parsed || !isShareToken(parsed.token)) {
    await log(null, "unknown");
    return plain(404, "Not found");
  }
  const link = await input.store.find(hashShareToken(parsed.token));
  if (!link) {
    await log(null, "unknown");
    return plain(404, "Not found");
  }
  if (link.revokedAt) {
    await log(link.id, "revoked");
    return plain(410, "This link is no longer available.");
  }
  if (!link.expiresAt || link.expiresAt.getTime() <= input.now.getTime()) {
    await log(link.id, "expired");
    return plain(410, "This link has expired.");
  }

  const base = `${LAB_SHARE_PATH}/${parsed.token}/`;
  const found = labFileKey(LAB_SHARE_VARIANT + "/" + parsed.rest);
  if (!found) {
    await log(link.id, "bad_path");
    return plain(404, "Not found");
  }
  if (found.redirect) {
    const rel = found.redirect.slice(("/lab/sites/" + LAB_SHARE_VARIANT + "/").length);
    return { status: 302, headers: { location: base + rel, "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" }, body: "" };
  }
  if (!found.key.startsWith(LAB_SHARE_VARIANT + "/")) {
    await log(link.id, "bad_path");
    return plain(404, "Not found");
  }
  const file = await labFileResponse(found.key, input.files);
  if (file.status !== 200) {
    await log(link.id, "bad_path");
    return plain(404, "Not found");
  }
  const type = file.headers["content-type"] ?? "";
  let body = file.body;
  if (typeof body === "string" && /^(text\/html|text\/css|image\/svg|application\/json|application\/manifest)/.test(type)) {
    body = rewriteForShare(body, parsed.token);
    if (/^text\/html/.test(type) && !/<meta\s+name=["']robots["']/i.test(body)) {
      body = body.replace(/<head[^>]*>/i, (m) => m + '<meta name="robots" content="noindex, nofollow">');
    }
  }
  if (/^text\/html/.test(type)) await log(link.id, "ok");
  return {
    status: 200,
    headers: {
      ...LAB_SITE_HEADERS,
      "content-type": type,
      "x-robots-tag": "noindex, nofollow",
      "referrer-policy": "no-referrer",
    },
    body: method === "HEAD" ? null : body,
  };
}

function view(row: Awaited<ReturnType<ShareStore["list"]>>[number], now: Date): ShareLinkView {
  const status = row.revokedAt ? "revoked" : row.expiresAt.getTime() <= now.getTime() ? "expired" : "active";
  return {
    id: row.id,
    label: row.label,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    lastVisitAt: row.lastVisitAt ? row.lastVisitAt.toISOString() : null,
    visits: row.visits,
    status,
  };
}

export type ManageResult<T> = { ok: true; status: 200; data: T } | { ok: false; status: 400 | 403 | 404; error: string };

const FORBIDDEN = { ok: false, status: 403, error: "Forbidden" } as const;

/** List links. The software owner only; anyone else gets 403. */
export async function listShares(store: ShareStore, email: string | null | undefined, now: Date): Promise<ManageResult<ShareLinkView[]>> {
  if (!isLabSitesOwner(email)) return FORBIDDEN;
  return { ok: true, status: 200, data: (await store.list()).map((r) => view(r, now)) };
}

/** Create a link. The token is returned once and never stored. */
export async function createShare(
  store: ShareStore,
  email: string | null | undefined,
  input: { label?: unknown; hours?: unknown },
  now: Date,
): Promise<ManageResult<{ id: string; token: string; path: string; expiresAt: string }>> {
  if (!isLabSitesOwner(email)) return FORBIDDEN;
  const expiry = shareExpiry(input.hours, now);
  if (!expiry.ok) return { ok: false, status: 400, error: expiry.error };
  const label = oneLine(typeof input.label === "string" ? input.label.trim() : "", 80);
  const token = newShareToken();
  const made = await store.create({ tokenHash: hashShareToken(token), label, createdBy: LAB_OWNER_TAG, expiresAt: expiry.expiresAt });
  return { ok: true, status: 200, data: { id: made.id, token, path: `${LAB_SHARE_PATH}/${token}/`, expiresAt: expiry.expiresAt.toISOString() } };
}

const LAB_OWNER_TAG = "software-owner";

/** Revoke a link at any time. The software owner only. */
export async function revokeShare(
  store: ShareStore,
  email: string | null | undefined,
  id: unknown,
  now: Date,
): Promise<ManageResult<{ id: string }>> {
  if (!isLabSitesOwner(email)) return FORBIDDEN;
  const key = typeof id === "string" || typeof id === "number" ? String(id) : "";
  if (!/^\d{1,18}$/.test(key)) return { ok: false, status: 400, error: "Bad link id." };
  return (await store.revoke(key, now)) ? { ok: true, status: 200, data: { id: key } } : { ok: false, status: 404, error: "No such link." };
}
