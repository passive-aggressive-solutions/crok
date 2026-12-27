/**
 * Resume encryption at rest (AES-256-GCM). Shared by the internal ATS and the public careers
 * site. Key comes from RECRUIT_FILE_KEY; never change it once resumes exist.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

function fileKey(): Buffer {
  const secret = (process.env.RECRUIT_FILE_KEY || process.env.BETTER_AUTH_SECRET || "").trim();
  if (secret.length < 24) throw new Error("Resume storage isn't set up yet (RECRUIT_FILE_KEY is missing).");
  return createHash("sha256").update(`crok-recruit-file:${secret}`).digest();
}

export function resumeStorageReady(): boolean {
  return (process.env.RECRUIT_FILE_KEY || process.env.BETTER_AUTH_SECRET || "").trim().length >= 24;
}

export async function seal(bytes: Buffer): Promise<string> {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", fileKey(), iv);
  const body = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return `v1:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64")}`;
}

export async function unseal(stored: string): Promise<Buffer> {
  if (!stored.startsWith("v1:")) throw new Error("Unknown resume format.");
  const raw = Buffer.from(stored.slice(3), "base64");
  const d = createDecipheriv("aes-256-gcm", fileKey(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
}
