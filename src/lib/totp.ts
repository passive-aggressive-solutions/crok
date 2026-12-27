/** RFC 6238 TOTP — SHA-1 / 6 digits / 30s is the Proton / Aegis default. */

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function randomTotpSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return encodeBase32(bytes);
}

export function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function decodeBase32(input: string): Uint8Array {
  const clean = input.toUpperCase().replace(/=+$/g, "").replace(/[\s-]/g, "");
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export function groupSecret(secret: string): string {
  return secret.replace(/(.{4})/g, "$1 ").trim();
}

export function otpauthUrl(opts: { email: string; secret: string; issuer?: string }): string {
  const issuer = opts.issuer || "CROK";
  const secret = opts.secret.replace(/[\s-]/g, "").toUpperCase();
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(opts.email)}`;
  return (
    `otpauth://totp/${label}` +
    `?secret=${secret}` +
    `&issuer=${encodeURIComponent(issuer)}` +
    `&algorithm=SHA1&digits=6&period=30`
  );
}

async function totpAt(
  secret: string,
  atMs: number,
  hash: "SHA-1" | "SHA-256" = "SHA-1",
): Promise<string> {
  const keyBytes = decodeBase32(secret);
  if (keyBytes.length < 10) return "";
  const keyCopy = new Uint8Array(keyBytes.byteLength);
  keyCopy.set(keyBytes);
  const counter = Math.floor(atMs / 30_000);
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setUint32(0, Math.floor(counter / 0x100000000));
  view.setUint32(4, counter >>> 0);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyCopy,
    { name: "HMAC", hash },
    false,
    ["sign"],
  );
  const hmac = new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, buf));
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin =
    ((hmac[offset] & 0x7f) << 24) |
    (hmac[offset + 1] << 16) |
    (hmac[offset + 2] << 8) |
    hmac[offset + 3];
  return String(bin % 1_000_000).padStart(6, "0");
}

/** The current six-digit code. Tests and enrollment checks use the same counter as totpOk. */
export async function totpCode(secret: string, atMs = Date.now()): Promise<string> {
  return totpAt(secret, atMs, "SHA-1");
}

export async function totpOk(secret: string, code: string, atMs = Date.now()): Promise<boolean> {
  const c = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(c)) return false;
  for (const hash of ["SHA-1", "SHA-256"] as const) {
    for (const w of [-2, -1, 0, 1, 2]) {
      if ((await totpAt(secret, atMs + w * 30_000, hash)) === c) return true;
    }
  }
  return false;
}
