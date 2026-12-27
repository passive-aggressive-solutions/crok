"use strict";
/**
 * One-time permit for My Files delete-forever.
 * CROK mints it inside the step-up transaction. The office host checks it
 * before it removes the file. A client-supplied ticket is not this permit.
 */
const crypto = require("crypto");

const UID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ID_RE = /^[a-f0-9]{16}$/;
const NONCE_RE = /^[a-f0-9]{32}$/;

function mintCubbyPurgePermit(secret, uid, id, now = Date.now()) {
  if (!secret || String(secret).length < 32) throw new Error("My Files is not configured.");
  if (!UID_RE.test(String(uid || ""))) throw new Error("This account cannot use My Files.");
  if (!ID_RE.test(String(id || ""))) throw new Error("That file is not in Trash.");
  const nonce = crypto.randomBytes(16).toString("hex");
  const exp = Math.floor(now / 1000) + 120;
  const body = Buffer.from(JSON.stringify({ uid, id, exp, nonce })).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(`crok-cubby-purge.v1.${body}`).digest("base64url");
  return `${body}.${sig}`;
}

function purgePermitOk(permit, uid, id, secret, now = Date.now()) {
  if (!secret || String(secret).length < 32) return { ok: false };
  const parts = String(permit || "").split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false };
  const expected = crypto.createHmac("sha256", secret).update(`crok-cubby-purge.v1.${parts[0]}`).digest("base64url");
  const got = Buffer.from(parts[1]);
  const want = Buffer.from(expected);
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return { ok: false };
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  } catch {
    return { ok: false };
  }
  if (!payload || payload.uid !== uid || payload.id !== id) return { ok: false };
  if (!NONCE_RE.test(String(payload.nonce || ""))) return { ok: false };
  const exp = Number(payload.exp);
  const sec = Math.floor(now / 1000);
  if (!Number.isFinite(exp) || exp < sec - 5 || exp > sec + 180) return { ok: false };
  return { ok: true, nonce: String(payload.nonce) };
}

module.exports = { mintCubbyPurgePermit, purgePermitOk, NONCE_RE };
