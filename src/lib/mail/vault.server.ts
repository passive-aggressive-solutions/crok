import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM sealing for stored mailbox credentials. The key lives only in
 * the server environment (MAIL_CREDENTIAL_KEY), never in the database, so a
 * database dump alone does not reveal any mailbox password. A context string
 * (company + user, or company settings) is bound in as associated data, so a
 * sealed secret copied onto another company's or user's row will not open.
 *
 * Format: "v1:" + base64(iv[12] | tag[16] | ciphertext)
 */

function keyBytes(keyB64: string): Buffer {
  const k = Buffer.from(keyB64, "base64");
  if (k.length !== 32) throw new Error("MAIL_CREDENTIAL_KEY must be 32 bytes, base64 encoded.");
  return k;
}

export function sealSecret(plain: string, keyB64: string, context: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keyBytes(keyB64), iv);
  c.setAAD(Buffer.from(`crok-mail:${context}`, "utf8"));
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), body]).toString("base64")}`;
}

export function openSecret(sealed: string, keyB64: string, context: string): string {
  if (!sealed.startsWith("v1:")) throw new Error("Unknown credential format.");
  const raw = Buffer.from(sealed.slice(3), "base64");
  const d = createDecipheriv("aes-256-gcm", keyBytes(keyB64), raw.subarray(0, 12));
  d.setAAD(Buffer.from(`crok-mail:${context}`, "utf8"));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}

/** 32-char random mailbox password (CROK holds it; the user never types it). */
export function randomMailboxSecret(): string {
  return randomBytes(24).toString("base64url");
}
