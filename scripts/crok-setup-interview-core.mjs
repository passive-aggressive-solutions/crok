/** Pure helpers mirrored from src/lib/setup-interview-core.ts (for node --test without TS strip). */
import { createHash, randomBytes } from "node:crypto";

export const SETUP_TOKEN_TTL_HOURS = 24;
export const hashSetupToken = (t) => createHash("sha256").update(`crok-setup-token:${t}`).digest("hex");
export const newSetupToken = () => randomBytes(32).toString("base64url");
export const looksLikeSetupToken = (t) => typeof t === "string" && /^[A-Za-z0-9_-]{40,64}$/.test(t);

export function nextSetupStep(p) {
  if (p.complete) return "done";
  if (!p.hasOwner) return "owner";
  if (!(p.companyName || "").trim()) return "company";
  if (!p.hasMail && !p.mailSkipped) return "mail";
  return "done";
}

export function setupRefusal(env) {
  if (!/^postgres(ql)?:\/\//i.test(String(env.DATABASE_URL ?? "").trim())) {
    return "DATABASE_URL isn't set. Finish: sudo crok setup db";
  }
  return null;
}

/** A stored owner that is not the sample company. */
export function isRealOwner(row) {
  const email = String(row?.email ?? "").trim().toLowerCase();
  if (!email.includes("@")) return false;
  if (row?.source === "sample") return false;
  if (email.endsWith("@sample.invalid")) return false;
  return true;
}

/**
 * crok status is complete when the wizard finished, or a real owner is already
 * stored (create-owner / adopt-sample). A sample-only owner still needs setup.
 * The wizard itself stays open until completed_at is set.
 */
export function setupIsComplete({ completedAt, owners } = {}) {
  if (completedAt) return true;
  return Array.isArray(owners) && owners.some(isRealOwner);
}

export function ownerLabel(owners) {
  const real = (owners || []).find(isRealOwner);
  return String(real?.email || owners?.[0]?.email || "");
}
