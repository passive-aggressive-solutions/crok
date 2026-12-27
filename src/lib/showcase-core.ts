/**
 * Per-company read-only showcase links (/showcase/<token>).
 *
 * Pure core helpers (no database import) so tests can exercise token creation,
 * expiry, revocation, single-shop locking, read-only enforcement, and masking
 * directly.
 *
 * Security model (same pattern as /share/lab/<token>):
 *   - 256-bit random token (base64url, 43 chars); only SHA-256 hex is stored.
 *   - Explicit expiry required (default 7 days; configurable 1h to 90d).
 *   - Manual revocation takes effect immediately on both entry and active sessions.
 *   - Visitors receive a throwaway guest account + exactly one employee seat
 *     tied strictly by user_id (never matched by email) with role "showcase".
 *   - Showcase sessions are strictly locked to link.shop_id, cannot switch shops,
 *     and are globally read-only (all mutating HTTP methods blocked with 403).
 */
import { createHash, randomBytes } from "node:crypto";
import { takeRate, type RateState } from "./pipeline-live-core.ts";
import { isOwnerEmail } from "./shop.ts";
import type { CoreHealth } from "./diagnostics-core.ts";

export const SHOWCASE_PATH = "/showcase";
export const SHOWCASE_ROLE = "showcase";
export const SHOWCASE_DEFAULT_HOURS = 168; // 7 days
export const SHOWCASE_MIN_HOURS = 1;
export const SHOWCASE_MAX_HOURS = 24 * 90;
export const SHOWCASE_RATE_LIMIT = 30;
export const SHOWCASE_RATE_WINDOW_MS = 60_000;
export const SHOWCASE_READ_ONLY_MESSAGE = "Showcase mode is read-only";
export const SHOWCASE_IMPORT_BLOCKED_MESSAGE = "Imports are disabled in showcase mode.";

export const SHOWCASE_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const SHOP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

export function newShowcaseToken(): string {
  return randomBytes(32).toString("base64url");
}

export function isShowcaseToken(value: string): boolean {
  return TOKEN_RE.test(value);
}

export function hashShowcaseToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Truncated SHA-256 hash of a visitor IP so logs never store raw addresses. */
export function hashVisitorIp(ip: string): string {
  const clean = ip.trim();
  if (!clean) return "";
  return createHash("sha256").update(clean, "utf8").digest("hex").slice(0, 16);
}

export function isShowcaseRole(role: string | null | undefined): boolean {
  return String(role ?? "").trim().toLowerCase() === SHOWCASE_ROLE;
}

export function parseShowcasePath(pathname: string): { token: string } | null {
  const prefix = SHOWCASE_PATH + "/";
  if (!pathname.startsWith(prefix)) return null;
  const tail = pathname.slice(prefix.length).replace(/\/+$/, "");
  if (!tail || tail.includes("/")) return null;
  return { token: tail };
}

export function isShowcasePath(pathname: string): boolean {
  return pathname === SHOWCASE_PATH || pathname.startsWith(SHOWCASE_PATH + "/");
}

/** Expiry from a number of hours. Always explicit: there is no "never". */
export function showcaseExpiry(
  hours: unknown,
  now: Date,
): { ok: true; expiresAt: Date; hours: number } | { ok: false; error: string } {
  const h = hours === undefined || hours === null || hours === "" ? SHOWCASE_DEFAULT_HOURS : Number(hours);
  if (!Number.isFinite(h) || h < SHOWCASE_MIN_HOURS || h > SHOWCASE_MAX_HOURS) {
    return {
      ok: false,
      error: `Expiry must be between ${SHOWCASE_MIN_HOURS} hour and ${SHOWCASE_MAX_HOURS / 24} days.`,
    };
  }
  return { ok: true, expiresAt: new Date(now.getTime() + Math.round(h * 3_600_000)), hours: h };
}

export function cleanShowcaseShopId(raw: unknown): { ok: true; shopId: string } | { ok: false; error: string } {
  const shopId = String(raw ?? "").trim();
  if (!shopId || !SHOP_ID_RE.test(shopId)) {
    return { ok: false, error: "Choose a valid company shop id." };
  }
  return { ok: true, shopId };
}

export type ShowcaseLinkRow = {
  id: string;
  shopId: string;
  label: string;
  expiresAt: Date | null;
  revokedAt: Date | null;
};

export type ShowcaseLinkView = {
  id: string;
  shopId: string;
  shopName: string;
  label: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  lastVisitAt: string | null;
  visits: number;
  status: "active" | "expired" | "revoked";
};

export type ShowcaseVisit = {
  linkId: string | null;
  outcome: "ok" | "expired" | "revoked" | "unknown" | "rate_limited";
  ipHash: string;
  userAgent: string;
  at: Date;
};

export type ShowcaseSessionRecord = {
  id: string;
  linkId: string;
  userId: string;
  shopId: string;
  label: string;
  expiresAt: Date;
  linkExpiresAt: Date | null;
  linkRevokedAt: Date | null;
};

export type ShowcaseSessionState =
  | { kind: "none" }
  | { kind: "invalid" }
  | { kind: "active"; linkId: string; shopId: string; label: string; expiresAt: string };

export type ShowcaseStore = {
  findByHash(tokenHash: string): Promise<ShowcaseLinkRow | null>;
  recordVisit(row: ShowcaseVisit): Promise<void>;
  createLink(row: {
    tokenHash: string;
    shopId: string;
    label: string;
    createdBy: string;
    expiresAt: Date;
  }): Promise<{ id: string; createdAt: Date }>;
  listLinks(): Promise<
    {
      id: string;
      shopId: string;
      shopName: string;
      label: string;
      createdAt: Date;
      expiresAt: Date;
      revokedAt: Date | null;
      lastVisitAt: Date | null;
      visits: number;
    }[]
  >;
  revokeLink(id: string, at: Date): Promise<boolean>;
  companyExists(shopId: string): Promise<boolean>;
};

export function showcaseLinkStatus(
  row: { expiresAt: Date | null; revokedAt: Date | null },
  now: Date,
): "active" | "expired" | "revoked" {
  if (row.revokedAt) return "revoked";
  if (!row.expiresAt || row.expiresAt.getTime() <= now.getTime()) return "expired";
  return "active";
}

export function evaluateShowcaseSession(
  record: ShowcaseSessionRecord | null,
  now: Date = new Date(),
): ShowcaseSessionState {
  if (!record) return { kind: "none" };
  if (record.linkRevokedAt) return { kind: "invalid" };
  if (!record.linkExpiresAt || record.linkExpiresAt.getTime() <= now.getTime()) return { kind: "invalid" };
  if (record.expiresAt.getTime() <= now.getTime()) return { kind: "invalid" };
  return {
    kind: "active",
    linkId: record.linkId,
    shopId: record.shopId,
    label: record.label,
    expiresAt: record.expiresAt.toISOString(),
  };
}

/** Central pure check: is this session state an active read-only showcase session? */
export function isShowcaseReadSession(
  state: ShowcaseSessionState | { isShowcase?: boolean; role?: string | null } | null | undefined,
): boolean {
  if (!state) return false;
  if ("kind" in state) return state.kind === "active";
  if (state.isShowcase === true) return true;
  return isShowcaseRole(state.role);
}

export function isMutatingMethod(method: string | null | undefined): boolean {
  const m = String(method ?? "GET").trim().toUpperCase();
  return m === "POST" || m === "PUT" || m === "PATCH" || m === "DELETE";
}

/**
 * Paths a showcase session may still POST to (sign-out only).
 * Everything else mutating is blocked with 403 "Showcase mode is read-only".
 */
export function isShowcaseAllowedMutationPath(pathname: string): boolean {
  const p = pathname.split("?")[0] ?? "";
  return p === "/api/auth/sign-out";
}

/** Rate limit check for /showcase/<token> lookups. */
export function takeShowcaseRate(ip: string, nowMs: number, state: RateState): boolean {
  return takeRate(state, ip || "unknown", nowMs, SHOWCASE_RATE_LIMIT, SHOWCASE_RATE_WINDOW_MS).ok;
}

function oneLine(value: string, max: number): string {
  let out = "";
  for (let i = 0; i < value.length && out.length < max + 16; i++) {
    const c = value.charCodeAt(i);
    out += c <= 0x1f || c === 0x7f ? " " : value[i];
  }
  return out.trim().slice(0, max);
}

export type ShowcaseOwnerResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string };

export async function createShowcaseLink(
  store: ShowcaseStore,
  callerEmail: string | null | undefined,
  input: { shopId?: unknown; label?: unknown; hours?: unknown },
  now: Date = new Date(),
): Promise<ShowcaseOwnerResult<{ id: string; shopId: string; path: string; expiresAt: string; label: string }>> {
  if (!isOwnerEmail(callerEmail ?? "")) return { ok: false, status: 403, error: "Forbidden." };
  const shop = cleanShowcaseShopId(input.shopId);
  if (!shop.ok) return { ok: false, status: 400, error: shop.error };
  if (!(await store.companyExists(shop.shopId))) {
    return { ok: false, status: 404, error: "That company shop does not exist on this install." };
  }
  const exp = showcaseExpiry(input.hours, now);
  if (!exp.ok) return { ok: false, status: 400, error: exp.error };
  const label = oneLine(String(input.label ?? ""), 120);
  const token = newShowcaseToken();
  const created = await store.createLink({
    tokenHash: hashShowcaseToken(token),
    shopId: shop.shopId,
    label,
    createdBy: String(callerEmail ?? "").trim().toLowerCase(),
    expiresAt: exp.expiresAt,
  });
  return {
    ok: true,
    data: {
      id: created.id,
      shopId: shop.shopId,
      path: `${SHOWCASE_PATH}/${token}`,
      expiresAt: exp.expiresAt.toISOString(),
      label,
    },
  };
}

export async function listShowcaseLinks(
  store: ShowcaseStore,
  callerEmail: string | null | undefined,
  now: Date = new Date(),
): Promise<ShowcaseOwnerResult<ShowcaseLinkView[]>> {
  if (!isOwnerEmail(callerEmail ?? "")) return { ok: false, status: 403, error: "Forbidden." };
  const rows = await store.listLinks();
  return {
    ok: true,
    data: rows.map((r) => ({
      id: r.id,
      shopId: r.shopId,
      shopName: r.shopName,
      label: r.label,
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      revokedAt: r.revokedAt ? r.revokedAt.toISOString() : null,
      lastVisitAt: r.lastVisitAt ? r.lastVisitAt.toISOString() : null,
      visits: r.visits,
      status: showcaseLinkStatus(r, now),
    })),
  };
}

export async function revokeShowcaseLink(
  store: ShowcaseStore,
  callerEmail: string | null | undefined,
  id: string,
  now: Date = new Date(),
): Promise<ShowcaseOwnerResult<{ id: string }>> {
  if (!isOwnerEmail(callerEmail ?? "")) return { ok: false, status: 403, error: "Forbidden." };
  const clean = id.trim();
  if (!/^\d+$/.test(clean)) return { ok: false, status: 400, error: "Unknown showcase link." };
  const ok = await store.revokeLink(clean, now);
  return ok ? { ok: true, data: { id: clean } } : { ok: false, status: 404, error: "Showcase link not found." };
}

export async function validateShowcaseEntry(input: {
  token: string;
  ip: string;
  userAgent: string;
  now: Date;
  store: ShowcaseStore;
  rate: RateState;
}): Promise<
  | { ok: true; link: ShowcaseLinkRow }
  | { ok: false; status: number; message: string }
> {
  const ipHash = hashVisitorIp(input.ip);
  const ua = oneLine(input.userAgent, 240);
  if (!takeShowcaseRate(input.ip, input.now.getTime(), input.rate)) {
    await input.store.recordVisit({
      linkId: null,
      outcome: "rate_limited",
      ipHash,
      userAgent: ua,
      at: input.now,
    });
    return { ok: false, status: 429, message: "Too many showcase requests. Try again shortly." };
  }
  if (!isShowcaseToken(input.token)) {
    await input.store.recordVisit({
      linkId: null,
      outcome: "unknown",
      ipHash,
      userAgent: ua,
      at: input.now,
    });
    return { ok: false, status: 404, message: "Showcase link not found." };
  }
  const link = await input.store.findByHash(hashShowcaseToken(input.token));
  if (!link) {
    await input.store.recordVisit({
      linkId: null,
      outcome: "unknown",
      ipHash,
      userAgent: ua,
      at: input.now,
    });
    return { ok: false, status: 404, message: "Showcase link not found." };
  }
  const status = showcaseLinkStatus(link, input.now);
  if (status === "revoked") {
    await input.store.recordVisit({
      linkId: link.id,
      outcome: "revoked",
      ipHash,
      userAgent: ua,
      at: input.now,
    });
    return { ok: false, status: 410, message: "This showcase link has been revoked." };
  }
  if (status === "expired") {
    await input.store.recordVisit({
      linkId: link.id,
      outcome: "expired",
      ipHash,
      userAgent: ua,
      at: input.now,
    });
    return { ok: false, status: 410, message: "This showcase link has expired." };
  }
  await input.store.recordVisit({
    linkId: link.id,
    outcome: "ok",
    ipHash,
    userAgent: ua,
    at: input.now,
  });
  return { ok: true, link };
}

/* -------------------------------------------------------------------------- */
/* Masking helpers for showcase sessions                                      */
/* -------------------------------------------------------------------------- */

/**
 * Redacts real email addresses for showcase sessions, hiding both the local
 * part and proprietary domain (e.g. "j***@example.com").
 */
export function maskEmailForShowcase(email: string | null | undefined): string {
  const clean = String(email ?? "").trim();
  if (!clean) return "";
  const at = clean.indexOf("@");
  if (at <= 0) return "[hidden]";
  const first = clean[0] ?? "u";
  return `${first.toLowerCase()}***@example.com`;
}

export function maskPhoneForShowcase(phone: string | null | undefined): string {
  return String(phone ?? "").trim() ? "[hidden]" : "";
}

/**
 * Strips server filesystem paths, URLs, connection strings, IPv4 addresses,
 * hostnames, and email addresses from free-text diagnostic strings.
 */
export function redactServerDetails(text: string): string {
  return text
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "[hidden]")
    .replace(/https?:\/\/\S+/gi, "[hidden]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[hidden]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, "[hidden]")
    .replace(/(?:^|[\s("'])(\/(?:var|etc|home|opt|srv|mnt|root|tmp|usr|workspace|proc|sys)(?:\/[A-Za-z0-9._-]+)*)/g, (m, p1: string) =>
      m.replace(p1, "[hidden]"),
    )
    .replace(/\b[A-Z][A-Z0-9_]*_(?:DIR|PATH|URL|SECRET|TOKEN|KEY|PASSWORD|HOST|DSN)\b/g, "[hidden]");
}

/** Masks server paths, backup locations, IPs, and real emails in CoreHealth. */
export function maskDiagnosticsHealthForShowcase(health: CoreHealth): CoreHealth {
  return {
    at: health.at,
    disk: {
      ...health.disk,
      dir: "[hidden]",
    },
    backups: {
      ...health.backups,
      dir: "[hidden]",
      detail: redactServerDetails(health.backups.detail),
    },
    services: health.services.map((s) => ({
      ...s,
      detail: redactServerDetails(s.detail),
    })),
    ai: { ...health.ai },
    jobs: {
      ...health.jobs,
      recentErrors: health.jobs.recentErrors.map((e) => ({
        ...e,
        error: redactServerDetails(e.error),
      })),
    },
    legacyDeveloperGrants: { ...health.legacyDeveloperGrants },
    remoteGate: {
      place: health.remoteGate.place,
      ingress: health.remoteGate.ingress,
      mode: health.remoteGate.mode,
      wouldRefuse24h: health.remoteGate.wouldRefuse24h,
      recent: [],
    },
  };
}

/** Masks database host/name, probe host details, and error strings in DbDiagnostics. */
export function maskDbDiagnosticsForShowcase<
  T extends {
    target: { host: string | null; database: string | null };
    probe: { where: string; detail: string };
    errors: string[];
  },
>(diag: T): T {
  return {
    ...diag,
    target: {
      ...diag.target,
      host: "[hidden]",
      database: "[hidden]",
    },
    probe: {
      where: "managed",
      detail: "[hidden]",
    },
    errors: diag.errors.map((e) => redactServerDetails(e)),
  };
}

const SENSITIVE_CONFIG_RE = /(?:SECRET|TOKEN|KEY|PASSWORD|PASS|DSN|DATABASE_URL|DIR|PATH|HOST|EMAIL)/i;

/** Masks file paths and sensitive env names in ConfigCheck for showcase sessions. */
export function maskConfigCheckForShowcase<
  T extends {
    rows: {
      name: string;
      group: string;
      groupLabel: string;
      file: string;
      required: boolean;
      set: boolean;
      degraded: string;
      legacy?: boolean;
    }[];
  },
>(check: T): T {
  return {
    ...check,
    rows: check.rows.map((row) => ({
      ...row,
      name: SENSITIVE_CONFIG_RE.test(row.name) ? `${row.group.toUpperCase()}_CONFIG` : row.name,
      file: "[hidden]",
      degraded: redactServerDetails(row.degraded),
    })),
  };
}

/** Masks employee contact details for CROKPIT People lists. */
export function maskEmployeeForShowcase<T extends { email: string }>(emp: T): T {
  return {
    ...emp,
    email: maskEmailForShowcase(emp.email),
  };
}

const SENSITIVE_RECORD_FIELDS = new Set([
  "phone",
  "emergency_phone",
  "emergency_name",
  "address",
  "city",
  "state",
  "postal",
  "country",
]);

/** Masks contact and address fields on an EmployeeRecordView for showcase sessions. */
export function maskEmployeeRecordForShowcase<
  T extends {
    person: { id: number; name: string; email: string } | null;
    record: Record<string, string | number | boolean | null> | null;
  },
>(view: T): T {
  let maskedRecord: Record<string, string | number | boolean | null> | null = view.record;
  if (view.record) {
    maskedRecord = {};
    for (const [k, v] of Object.entries(view.record)) {
      if (SENSITIVE_RECORD_FIELDS.has(k) && v != null && String(v).trim() !== "") {
        maskedRecord[k] = "[hidden]";
      } else {
        maskedRecord[k] = v;
      }
    }
  }
  return {
    ...view,
    person: view.person ? { ...view.person, email: maskEmailForShowcase(view.person.email) } : null,
    record: maskedRecord,
  };
}

/** Masks emails and hides MFA/passkey/TOTP enrollment details in CROKPIT Security. */
export function maskMfaPersonForShowcase<
  T extends {
    email: string;
    enabled?: boolean | null;
    enrolled_at?: string | null;
    updated_at?: string | null;
    enrolledAt?: string | null;
    updatedAt?: string | null;
    passkeys?: number;
    methods?: unknown[];
  },
>(row: T): T {
  return {
    ...row,
    email: maskEmailForShowcase(row.email),
    enabled: false,
    ...("enrolled_at" in row ? { enrolled_at: null } : {}),
    ...("updated_at" in row ? { updated_at: null } : {}),
    ...("enrolledAt" in row ? { enrolledAt: null } : {}),
    ...("updatedAt" in row ? { updatedAt: null } : {}),
    ...("passkeys" in row ? { passkeys: 0 } : {}),
    ...("methods" in row ? { methods: [] } : {}),
  };
}
