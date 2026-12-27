/**
 * crok admin guest-members keygen --out DIR | check
 *
 * keygen writes a new Ed25519 pair for CROK guest membership: DIR/signing-key.pem (mode 0600,
 * never printed) and DIR/public-key.txt. It prints only the public key and the env lines.
 * It refuses to overwrite an existing key.
 *
 * check reads the install's env (already loaded by crok-admin) and says whether the public
 * key, the signing key file, and the Proxmox notes token are set and agree. No value is printed.
 *
 * Sign and revoke are not here: they need the owner's step-up (Diagnostics > Cluster).
 */
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { keysMatch, parsePrivateKey, parsePublicKey } from "../src/lib/guest-membership-core.ts";

function set(env, name) {
  const v = String(env[name] ?? "").trim();
  return Boolean(v) && v.toUpperCase() !== "CHANGE_ME";
}

export function guestMemberKeygen(outDir) {
  if (!outDir) throw new Error("Usage: crok admin guest-members keygen --out DIR");
  const dir = resolve(outDir);
  const keyPath = join(dir, "signing-key.pem");
  const pubPath = join(dir, "public-key.txt");
  if (existsSync(keyPath) || existsSync(pubPath)) throw new Error(`${dir} already has a membership key. Nothing was written.`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const pair = generateKeyPairSync("ed25519");
  const der = pair.publicKey.export({ type: "spki", format: "der" });
  const pub = der.subarray(der.length - 32).toString("base64");
  writeFileSync(keyPath, pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
  writeFileSync(pubPath, `${pub}\n`, { mode: 0o644, flag: "wx" });
  return { keyPath, pubPath, pub };
}

export function guestMemberCheck(env) {
  const lines = [];
  let ok = true;
  const pubSet = set(env, "CROK_GUEST_MEMBER_PUBLIC_KEY");
  const pub = pubSet ? parsePublicKey(String(env.CROK_GUEST_MEMBER_PUBLIC_KEY)) : null;
  if (!pubSet) {
    ok = false;
    lines.push("public key: not set (only the software owner sees guests)");
  } else if (!pub) {
    ok = false;
    lines.push("public key: set, but not an Ed25519 public key");
  } else lines.push("public key: ok");
  if (!set(env, "CROK_GUEST_MEMBER_SIGNING_KEY_FILE")) {
    ok = false;
    lines.push("signing key file: not set (sign is off)");
  } else {
    let text = "";
    try {
      text = readFileSync(String(env.CROK_GUEST_MEMBER_SIGNING_KEY_FILE).trim(), "utf8");
    } catch {
      text = "";
    }
    const key = text ? parsePrivateKey(text) : null;
    text = "";
    if (!key) {
      ok = false;
      lines.push("signing key file: unreadable or not an Ed25519 private key");
    } else if (pub && !keysMatch(key, pub)) {
      ok = false;
      lines.push("signing key file: does not match the public key");
    } else lines.push("signing key file: ok");
  }
  const tokenOk = set(env, "CROK_PVE_MEMBER_TOKEN_ID") && set(env, "CROK_PVE_MEMBER_TOKEN_SECRET");
  if (!tokenOk) ok = false;
  lines.push(`proxmox notes token: ${tokenOk ? "set" : "not set (sign and revoke cannot write notes)"}`);
  return { ok, lines };
}
