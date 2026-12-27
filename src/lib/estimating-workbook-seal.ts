/**
 * File name sealing for an estimating workbook.
 * AES-256-GCM, shop id bound as associated data. The name is not written in the clear.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { ImportError } from "./shared-import-meta.ts";

function keyFor(secret: string): Buffer {
  return createHash("sha256").update(`crok-estimating-file:${secret}`).digest();
}

export function estimatingSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = (env.BETTER_AUTH_SECRET || env.CROK_SECRET || "").trim();
  if (secret.length < 24) throw new ImportError("File storage isn't set up.");
  return secret;
}

export function sealFileName(name: string, shopId: string, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(secret), iv);
  cipher.setAAD(Buffer.from(`estimating-file:${shopId}`, "utf8"));
  const body = Buffer.concat([cipher.update(name, "utf8"), cipher.final()]);
  return `v1:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64")}`;
}

export function openFileName(sealed: string, shopId: string, secret: string): string {
  if (!sealed.startsWith("v1:")) throw new ImportError("File storage isn't set up.");
  const raw = Buffer.from(sealed.slice(3), "base64");
  const decipher = createDecipheriv("aes-256-gcm", keyFor(secret), raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(`estimating-file:${shopId}`, "utf8"));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

/**
 * Seal the sparse extract. Same key as the file name (`crok-estimating-file:` + secret).
 * The associated data is different so a file-name blob cannot be opened as an extract.
 */
export function sealBuffer(plain: Buffer, shopId: string, secret: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(secret), iv);
  cipher.setAAD(Buffer.from(`estimating-extract:${shopId}`, "utf8"));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), body]);
}

export function openBuffer(sealed: Buffer, shopId: string, secret: string): Buffer {
  if (sealed.length < 1 + 12 + 16 || sealed[0] !== 1) throw new ImportError("File storage isn't set up.");
  const decipher = createDecipheriv("aes-256-gcm", keyFor(secret), sealed.subarray(1, 13));
  decipher.setAAD(Buffer.from(`estimating-extract:${shopId}`, "utf8"));
  decipher.setAuthTag(sealed.subarray(13, 29));
  return Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]);
}
