/** Pure helpers for scripts/crok-admin.mjs (testable without a database). */
import { createHash, randomBytes } from "node:crypto";

/** No built-in owner. Empty string; callers drop it because it has no "@". */
export const LEGACY_OWNER = "";
export const OWNER_RECOVERY_TTL_MIN = 60;

/** Must match src/lib/auth/reset-core.ts hashToken/hashEmail. */
export const hashToken = (t) => createHash("sha256").update(`crok-auth-token:${t}`).digest("hex");
export const hashEmail = (e) => createHash("sha256").update(`crok-auth-email:${e.trim().toLowerCase()}`).digest("hex").slice(0, 32);
export const newToken = () => randomBytes(32).toString("base64url");

/** Stored owners, else CROK_OWNER_EMAILS, else the legacy owner (same order as src/lib/shop.ts). */
export function resolveOwners(stored, env) {
  const clean = (l) => [...new Set(l.map((e) => String(e ?? "").trim().toLowerCase()).filter((e) => e.includes("@")))];
  const s = clean(stored);
  if (s.length) return s;
  const e = clean(String(env.CROK_OWNER_EMAILS ?? "").split(","));
  return e.length ? e : clean([LEGACY_OWNER]);
}

export function parseArgs(argv) {
  const out = {
    cmd: argv.slice(0, 2).join(" "),
    email: "",
    name: "",
    emailPrefix: "",
    confirm: "",
    resetMfa: false,
    id: "",
    yes: false,
    json: false,
    window: "",
    ttl: "",
    action: "",
    out: "",
    excludeEmails: [],
  };
  let i = 2;
  if ((out.cmd === "admin patch-notice" || out.cmd === "admin guest-members") && argv[2] && !String(argv[2]).startsWith("--")) {
    out.action = String(argv[2]);
    i = 3;
  }
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--email") out.email = String(argv[++i] ?? "");
    else if (a === "--confirm") out.confirm = String(argv[++i] ?? "");
    else if (a === "--reset-mfa") out.resetMfa = true;
    else if (a === "--name") out.name = String(argv[++i] ?? "");
    else if (a === "--email-prefix") out.emailPrefix = String(argv[++i] ?? "");
    else if (a === "--id") out.id = String(argv[++i] ?? "");
    else if (a === "--yes") out.yes = true;
    else if (a === "--json") out.json = true;
    else if (a === "--window") out.window = String(argv[++i] ?? "");
    else if (a === "--ttl") out.ttl = String(argv[++i] ?? "");
    else if (a === "--out") out.out = String(argv[++i] ?? "");
    else if (a === "--exclude-email") out.excludeEmails.push(String(argv[++i] ?? ""));
    else throw new Error(`Unknown option: ${a}`);
  }
  return out;
}

/**
 * Which unfinished estimating upload to remove. Counts only.
 * One session can be cleared without an id. Several need --id.
 */
export function pickUploadSession(rows, id) {
  const list = (Array.isArray(rows) ? rows : []).map((row) => ({
    id: String(row?.id ?? ""),
    chunks: Number(row?.chunks) || 0,
  })).filter((row) => row.id);
  if (id) {
    const hit = list.find((row) => row.id === id);
    if (!hit) return { ok: false, message: "No upload session with that id.", rows: [] };
    return { ok: true, message: "", rows: [hit] };
  }
  if (list.length === 0) return { ok: true, message: "", rows: [] };
  if (list.length === 1) return { ok: true, message: "", rows: list };
  return { ok: false, message: "More than one upload session. Pass --id and one id from the list.", rows: list };
}

/** True when every stored owner row is the sample company, so create-owner may replace it. */
export function sampleOwnerOnly(rows) {
  return rows.length > 0 && rows.every((r) => {
    const email = String(r?.email ?? "").trim().toLowerCase();
    return r?.source === "sample" || email.endsWith("@sample.invalid");
  });
}

/** Refuse anywhere that isn't the CROK server itself. */
export function serverRefusal(env) {
  if (!/^postgres(ql)?:\/\//i.test(String(env.DATABASE_URL ?? "").trim())) return "DATABASE_URL isn't set. Run this on the CROK server (it reads /etc/crok/env.d/*.env and /etc/crok/crok.env).";
  return null;
}

export const validEmail = (e) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(e ?? ""));
