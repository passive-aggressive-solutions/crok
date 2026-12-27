import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { atRestKey, atRestKeys } from "./system-mail-secret.ts";

/**
 * AES-256-GCM for Local AI message bodies. New seals use the same at-rest key
 * as system mail (CROK_SECRET_KEY when it is at least 24 characters, otherwise
 * BETTER_AUTH_SECRET). A short CROK_SECRET_KEY is ignored.
 *
 * Open tries CROK_SECRET_KEY first, then BETTER_AUTH_SECRET when that secret
 * is at least 24 characters and not the same string. Bodies sealed before
 * CROK_SECRET_KEY existed still open. Opening a chat re-seals those bodies
 * with the primary key (see needsAiReseal). There is no separate reseal command.
 *
 * The context (shop, user, thread) is bound as associated data, so a sealed
 * body copied onto another person's row will not open.
 *
 * Format: "a1." + base64(iv) + "." + base64(tag) + "." + base64(ciphertext)
 *
 * Resume files are a different key (RECRUIT_FILE_KEY, else BETTER_AUTH_SECRET)
 * and do not use this fallback.
 */

const SETUP = "Secret storage isn't set up (set CROK_SECRET_KEY or BETTER_AUTH_SECRET, at least 24 characters).";

function aad(context: string): Buffer {
  return Buffer.from(`crok-ai:${context}`, "utf8");
}

function openWith(sealed: string, context: string, key: Buffer): string {
  const [ver, iv, tag, body] = sealed.split(".");
  if (ver !== "a1" || !iv || !tag || body === undefined) throw new Error("Stored message is unreadable.");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  d.setAAD(aad(context));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8");
}

export function sealAiBody(plain: string, context: string, env: Record<string, string | undefined> = process.env): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", atRestKey(env), iv);
  c.setAAD(aad(context));
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `a1.${iv.toString("base64")}.${c.getAuthTag().toString("base64")}.${body.toString("base64")}`;
}

export function openAiBody(sealed: string, context: string, env: Record<string, string | undefined> = process.env): string {
  const { primary, fallback } = atRestKeys(env);
  const list = [primary, fallback].filter((key): key is Buffer => key != null);
  if (!list.length) throw new Error(SETUP);
  let last: unknown;
  for (const key of list) {
    try {
      return openWith(sealed, context, key);
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

/** True when the body opens only with BETTER_AUTH_SECRET and CROK_SECRET_KEY is now set. */
export function needsAiReseal(sealed: string, context: string, env: Record<string, string | undefined> = process.env): boolean {
  if (!sealed) return false;
  const { primary, fallback } = atRestKeys(env);
  if (!primary || !fallback) return false;
  try {
    openWith(sealed, context, primary);
    return false;
  } catch {
    /* primary does not open it */
  }
  try {
    openWith(sealed, context, fallback);
    return true;
  } catch {
    return false;
  }
}

export function resealAiBody(sealed: string, context: string, env: Record<string, string | undefined> = process.env): string {
  return sealAiBody(openAiBody(sealed, context, env), context, env);
}

/** New blob when a read should rewrite a fallback seal. Null leaves the stored value alone. */
export function resealAiIfNeeded(sealed: string, context: string, env: Record<string, string | undefined> = process.env): string | null {
  try {
    if (!needsAiReseal(sealed, context, env)) return null;
    return resealAiBody(sealed, context, env);
  } catch {
    return null;
  }
}

export function aiBodyContext(shopId: string, userId: string, threadId: string): string {
  return `${shopId}:${userId}:${threadId}`;
}
