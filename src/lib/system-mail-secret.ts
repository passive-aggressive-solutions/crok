/**
 * AES-256-GCM sealing for stored SMTP passwords.
 *
 * Seal key: CROK_SECRET_KEY when it is at least 24 characters, otherwise
 * BETTER_AUTH_SECRET. A short CROK_SECRET_KEY is ignored.
 *
 * Open tries CROK_SECRET_KEY first, then BETTER_AUTH_SECRET. Setting
 * CROK_SECRET_KEY later still opens passwords that were sealed with
 * BETTER_AUTH_SECRET. The next save re-seals them with CROK_SECRET_KEY
 * (see resealIfNeeded). Reads and sends do not rewrite the stored blob.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const MIN = 24;

function material(secret: string): Buffer {
  return createHash("sha256").update(`crok-system-mail:${secret}`).digest();
}

function longEnough(value: string | undefined): string {
  const s = (value ?? "").trim();
  return s.length >= MIN ? s : "";
}

function secrets(env: Record<string, string | undefined>): { primary: string; fallback: string } {
  const primary = longEnough(env.CROK_SECRET_KEY);
  const fallback = longEnough(env.BETTER_AUTH_SECRET);
  return { primary, fallback: fallback && fallback !== primary ? fallback : "" };
}

function sealKey(env: Record<string, string | undefined>): Buffer {
  const { primary, fallback } = secrets(env);
  const s = primary || fallback;
  if (!s) throw new Error("Secret storage isn't set up (set CROK_SECRET_KEY or BETTER_AUTH_SECRET, at least 24 characters).");
  return material(s);
}

/** Same 32-byte key as system-mail seals. Local AI message bodies use it with their own context. */
export function atRestKey(env: Record<string, string | undefined> = process.env): Buffer {
  return sealKey(env);
}

/**
 * Primary key, then BETTER_AUTH_SECRET when it is long enough and different.
 * Local AI open tries both. A short CROK_SECRET_KEY is ignored, same as sealKey.
 */
export function atRestKeys(env: Record<string, string | undefined> = process.env): { primary: Buffer | null; fallback: Buffer | null } {
  const { primary, fallback } = secrets(env);
  return {
    primary: primary ? material(primary) : null,
    fallback: fallback ? material(fallback) : null,
  };
}

function openWith(sealed: string, secret: string): string {
  const [ver, iv, tag, body] = sealed.split(".");
  if (ver !== "v1" || !iv || !tag || body === undefined) throw new Error("Stored secret is unreadable.");
  const d = createDecipheriv("aes-256-gcm", material(secret), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8");
}

export function sealSecret(plain: string, env: Record<string, string | undefined> = process.env): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", sealKey(env), iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1.${iv.toString("base64")}.${c.getAuthTag().toString("base64")}.${body.toString("base64")}`;
}

export function openSecret(sealed: string, env: Record<string, string | undefined> = process.env): string {
  if (!sealed) return "";
  const { primary, fallback } = secrets(env);
  const list = [primary, fallback].filter(Boolean);
  if (!list.length) throw new Error("Secret storage isn't set up (set CROK_SECRET_KEY or BETTER_AUTH_SECRET, at least 24 characters).");
  let last: unknown;
  for (const s of list) {
    try {
      return openWith(sealed, s);
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

/** True when the blob opens only with BETTER_AUTH_SECRET and CROK_SECRET_KEY is now set. */
export function needsReseal(sealed: string, env: Record<string, string | undefined> = process.env): boolean {
  if (!sealed) return false;
  const { primary, fallback } = secrets(env);
  if (!primary || !fallback) return false;
  try {
    openWith(sealed, primary);
    return false;
  } catch {
    /* primary does not open it */
  }
  try {
    openWith(sealed, fallback);
    return true;
  } catch {
    return false;
  }
}

export function resealSecret(sealed: string, env: Record<string, string | undefined> = process.env): string {
  return sealSecret(openSecret(sealed, env), env);
}

/** New blob when a save should rewrite a fallback seal. Null leaves the stored value alone. */
export function resealIfNeeded(sealed: string, env: Record<string, string | undefined> = process.env): string | null {
  try {
    if (!needsReseal(sealed, env)) return null;
    return resealSecret(sealed, env);
  } catch {
    return null;
  }
}
