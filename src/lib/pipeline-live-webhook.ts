/**
 * Forgejo webhook signature. The shared HMAC secret stays on the server.
 * An empty value, a blank value, and CHANGE_ME never match.
 * Server-only: node:crypto must not load in the browser.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

function digestHex(secret: string, body: string): string {
  return createHmac("sha256", secret).update(body, "utf8").digest("hex");
}

function hexEqual(expectedHex: string, presented: string): boolean {
  const value = presented.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(value) || !/^[0-9a-f]{64}$/.test(expectedHex)) return false;
  return timingSafeEqual(Buffer.from(expectedHex, "hex"), Buffer.from(value, "hex"));
}

/**
 * True only when every signature header that is present matches the body.
 * Forgejo sends X-Forgejo-Signature (and often X-Gitea-Signature). GitHub's
 * compatible header is X-Hub-Signature-256 with a sha256= prefix.
 * A missing header, a malformed header, or a mismatch is false.
 */
export function forgejoWebhookOk(
  secret: string | undefined,
  body: string,
  headers: { get(name: string): string | null },
): boolean {
  const key = (secret ?? "").trim();
  if (!key || key.toUpperCase() === "CHANGE_ME") return false;
  const expected = digestHex(key, body);
  const presented: string[] = [];
  const forgejo = headers.get("x-forgejo-signature");
  const gitea = headers.get("x-gitea-signature");
  const hub = headers.get("x-hub-signature-256");
  if (forgejo) presented.push(forgejo);
  if (gitea) presented.push(gitea);
  if (hub) {
    const match = /^sha256=([0-9a-f]{64})$/i.exec(hub.trim());
    if (!match?.[1]) return false;
    presented.push(match[1]);
  }
  if (!presented.length) return false;
  return presented.every((value) => hexEqual(expected, value));
}
