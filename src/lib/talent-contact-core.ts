/**
 * Talent contact + relay (resume bank MVP, step 4). Pure helpers, no I/O.
 *
 * Employer with talent search sends a contact request (role + location + pay range required).
 * Seeker accepts / declines / lets it expire (14 days) / blocks the company. On accept a
 * relay thread opens; emails use reply+token@ so neither side's address is exposed until
 * the seeker chooses to share contact. After accept the shop can convert into ATS.
 */
import { createHash, randomBytes } from "node:crypto";

export const CONTACT_EXPIRY_DAYS = 14;
export const CONTACT_LIMITS = {
  requestsPerDay: 20,
  shopRequestsPerDay: 80,
  messagesPerHour: 40,
} as const;

export const PAY_PERIODS = ["year", "hour"] as const;
export type PayPeriod = (typeof PAY_PERIODS)[number];

export const REQUEST_STATUSES = ["pending", "accepted", "declined", "expired", "withdrawn"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const MESSAGE_MAX = 4_000;
export const ROLE_MAX = 120;
export const LOCATION_MAX = 160;

export type ContactDraft = {
  roleTitle: string;
  location: string;
  payMin: number;
  payMax: number;
  payPeriod: PayPeriod;
  message: string;
  jobId: number | null;
};

export type ContactCheck = { ok: true; value: ContactDraft } | { ok: false; error: string };

/** Validate a contact request body. Pay range is required (pay-transparency states). */
export function checkContactDraft(raw: {
  roleTitle?: unknown;
  location?: unknown;
  payMin?: unknown;
  payMax?: unknown;
  payPeriod?: unknown;
  message?: unknown;
  jobId?: unknown;
}): ContactCheck {
  // eslint-disable-next-line no-control-regex
  const clean = (v: unknown, max: number) => (typeof v === "string" ? v : "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
  const roleTitle = clean(raw.roleTitle, ROLE_MAX);
  const location = clean(raw.location, LOCATION_MAX);
  const message = clean(raw.message, MESSAGE_MAX);
  const payPeriod = clean(raw.payPeriod, 8) as PayPeriod;
  const payMin = Number(raw.payMin);
  const payMax = Number(raw.payMax);
  let jobId: number | null = null;
  if (raw.jobId != null && raw.jobId !== "" && raw.jobId !== 0) {
    const j = Math.floor(Number(raw.jobId));
    if (!Number.isInteger(j) || j < 1) return { ok: false, error: "That job link isn't valid." };
    jobId = j;
  }
  if (!roleTitle) return { ok: false, error: "Add the role title." };
  if (!PAY_PERIODS.includes(payPeriod)) return { ok: false, error: "Pick yearly or hourly pay." };
  if (!Number.isFinite(payMin) || !Number.isFinite(payMax)) return { ok: false, error: "Enter a pay range (numbers only)." };
  if (payMin < 0 || payMax < 0) return { ok: false, error: "Pay can't be negative." };
  if (payMax < payMin) return { ok: false, error: "The top of the pay range must be at least the bottom." };
  const hi = payPeriod === "hour" ? 500 : 2_000_000;
  if (payMin > hi || payMax > hi) return { ok: false, error: "That pay range looks too high. Double-check the numbers." };
  if (!message) return { ok: false, error: "Add a short message for the candidate." };
  if (message.length < 20) return { ok: false, error: "Say a little more (at least 20 characters)." };
  return { ok: true, value: { roleTitle, location, payMin, payMax, payPeriod, message, jobId } };
}

export function checkMessage(body: unknown): { ok: true; body: string } | { ok: false; error: string } {
  // eslint-disable-next-line no-control-regex
  const t = (typeof body === "string" ? body : "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, MESSAGE_MAX);
  if (!t) return { ok: false, error: "Add a message." };
  if (t.length < 2) return { ok: false, error: "That message is too short." };
  return { ok: true, body: t };
}

export type ContactCounts = { requestsDay: number; shopRequestsDay: number; messagesHour: number };

/** null when allowed, else a plain-English reason. */
export function contactLimitReason(kind: "request" | "message", c: ContactCounts): string | null {
  if (kind === "request") {
    if (c.requestsDay >= CONTACT_LIMITS.requestsPerDay) {
      return `You can send ${CONTACT_LIMITS.requestsPerDay} contact requests a day. Try again tomorrow.`;
    }
    if (c.shopRequestsDay >= CONTACT_LIMITS.shopRequestsPerDay) {
      return "Your company reached today's contact-request limit. Try again tomorrow.";
    }
    return null;
  }
  if (c.messagesHour >= CONTACT_LIMITS.messagesPerHour) {
    return `You can send ${CONTACT_LIMITS.messagesPerHour} messages an hour. Try again later.`;
  }
  return null;
}

/** Human pay line for emails and cards, e.g. "$80,000–$95,000 / year". */
export function payLabel(min: number, max: number, period: PayPeriod): string {
  const fmt = (n: number) =>
    n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: period === "hour" ? 2 : 0 });
  const unit = period === "hour" ? "hour" : "year";
  if (min === max) return `${fmt(min)} / ${unit}`;
  return `${fmt(min)}–${fmt(max)} / ${unit}`;
}

export function expiresAt(from = new Date(), days = CONTACT_EXPIRY_DAYS): Date {
  return new Date(from.getTime() + days * 86_400_000);
}

/** 32-byte url-safe token for reply+<token>@careers…. */
export function newRelayToken(): string {
  return randomBytes(24).toString("base64url");
}

export function relayAddress(token: string, mailDomain = "careers.crok.us.com"): string {
  const t = token.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
  return `reply+${t}@${mailDomain}`;
}

/** Stable hash of a relay token (for logs / lookups that shouldn't store the raw token twice). */
export function relayTokenHash(token: string): string {
  return createHash("sha256").update(`crok-talent-relay:${token}`).digest("hex");
}

/** Company label shown to seekers — never a raw shop id when a careers name exists. */
export function companyLabel(name: string | null | undefined, fallback = "A hiring team"): string {
  const n = (name ?? "").trim().slice(0, 120);
  return n || fallback;
}

/** Whether a pending request is still open for decide (accept/decline). */
export function canDecide(status: string, expiresAtIso: string | Date, now = new Date()): boolean {
  if (status !== "pending") return false;
  const exp = new Date(expiresAtIso);
  return Number.isFinite(exp.getTime()) && exp.getTime() > now.getTime();
}
